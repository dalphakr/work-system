import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { listEntities } from "@work-system/protocol/entities";
import { stageManualDealRows } from "../../../tests/e2e/manual-entity-links.fixture.mjs";
import { postId } from "../../local/src/post-id";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (result) =>
      result.request().method() === "POST" &&
      result.url().endsWith("/" + command),
  );
}

async function chooseBranch(page: Page, database: string, issue: string) {
  await page.goto(database);
  const picker = page.locator('[data-slot="data-branch-selector"]').first();
  if (!(await picker.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .first()
      .click();
  await picker.getByRole("button").first().click();
  await page.getByPlaceholder("Search issues").fill(issue);
  await page.getByRole("option", { name: new RegExp(issue) }).click();
}

/** Sends the Issue's local changes as a ready data PR from its composer. */
async function sendPull(page: Page, database: string, issue: string) {
  await page.goto(database + "/local-changes/" + issue);
  await page.getByRole("button", { name: "Open issue", exact: true }).click();
  const reply = page.getByRole("textbox", { name: "Reply..." });
  await reply.click();
  await page.getByRole("tab", { name: "PR", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Include customer", exact: true }),
  ).toBeChecked();
  await reply.fill("Change Customer links");
  await page
    .getByRole("tab", { name: "Ready for review", exact: true })
    .click();
  const upload = response(page, "local.data.upload");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const uploaded = await upload;
  expect(uploaded.ok()).toBe(true);
  const receipt = await uploaded.json();
  return {
    pullId: receipt.requestId as string,
    dataVersion: receipt.dataVersion as number,
  };
}

test("08 EN-04 links deals.buyer_id to Customer on an Issue, merges it, then removes it", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      branch,
      origin,
      author,
      reader,
      invoke,
      channelId,
      db,
    }) => {
      await author.stageCustomerDeals();
      const [definition] = (
        await invoke(a, "entity.save", {
          rdb,
          branch,
          local_changes: (await author.list()).changes,
          name: "customer",
          definition: {
            display_name: "Customer",
            description: "Customer directory",
            synonyms: [],
            key_schema: "public",
            key_table: "customers",
            key_columns: ["id"],
            label_column: "name",
          },
        })
      ).changes;
      await author.recordCalculated([definition]);
      const first = await author.uploadNewPull("Customer and deals");
      async function approveAndMerge(pullId: string, dataVersion: number) {
        await invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: pullId,
          body: "Reviewed",
          review: { data_version: dataVersion, verdict: "approve" },
        });
        await invoke(b, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: dataVersion,
        });
      }
      await approveAndMerge(first.requestId, first.dataVersion);
      await stageManualDealRows({ db });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const entityId = definition.after.id as string;
      const linkedDeals = async () => {
        const detail = await invoke(b, "entity.get", {
          rdb,
          entity: "customer",
          entityId,
          key: ["7"],
          branch: "original",
          local_changes: [],
          includeManualLinks: true,
        });
        return detail.linked
          .find((rows: { table_name: string }) => rows.table_name === "deals")
          .rows.map((row: { values: { id: string } }) => row.values.id)
          .sort();
      };
      const links = async () =>
        listEntities.output
          .parse(
            await invoke(b, "entity.list", { rdb, includeManualLinks: true }),
          )
          .entities.find((entity) => entity.id === entityId)?.links;
      expect(await linkedDeals()).toEqual(["1"]);

      const linking = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Link buyers",
        body: "Show deals bought for a customer",
      });
      const unlinking = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Unlink buyers",
        body: "Buyers are not customers",
      });
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const database = origin + "/data/workspace";
        const definitionPath = database + "/entities/customer";
        const screen = A.locator('[data-slot="entity-definition-screen"]');
        const linkButton = screen.getByRole("button", {
          name: "Link a column…",
        });

        // DE-13: Original with Require review on keeps Link a column… disabled.
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(definitionPath);
        await expect(linkButton).toBeDisabled();
        await linkButton.hover({ force: true });
        await expect(
          A.getByText("Choose an issue to edit", { exact: true }),
        ).toBeVisible();
        await A.screenshot({ path: info.outputPath("original-disabled.png") });

        await chooseBranch(A, database, linking.identifier);
        await A.goto(definitionPath);
        await expect(linkButton).toBeEnabled();
        await linkButton.click();
        const dialog = A.getByRole("dialog", { name: "Link a column" });
        await dialog
          .getByRole("combobox", { name: "Table" })
          .fill("public.deals");
        await A.getByRole("option", {
          name: "public.deals",
          exact: true,
        }).click();
        await dialog.getByRole("combobox", { name: "Column" }).click();
        // EN-04: only columns with the key's type (integer) are offered.
        await expect(
          A.getByRole("option", { name: "buyer_id", exact: true }),
        ).toBeVisible();
        const offered = await A.locator('[data-slot="select-content"]')
          .getByRole("option")
          .allTextContents();
        expect(offered.sort()).toEqual(["buyer_id", "customer_id", "id"]);
        await A.getByRole("option", { name: "buyer_id", exact: true }).click();
        for (const width of [1424, 710, 480])
          for (const dark of [false, true]) {
            await A.setViewportSize({ width, height: 860 });
            await previewDarkTokens(A, dark);
            await A.screenshot({
              path: info.outputPath(
                `link-dialog-${width}-${dark ? "dark" : "light"}.png`,
              ),
            });
          }
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });
        const calculation = response(A, "entity.link");
        const recording = response(A, "local.data.record");
        await dialog.getByRole("button", { name: "Link", exact: true }).click();
        const calculated = await calculation;
        expect(calculated.ok()).toBe(true);
        expect(calculated.request().postDataJSON()).toMatchObject({
          rdb,
          branch: linking.threadId,
          name: "customer",
          entityId,
          schema_name: "public",
          table_name: "deals",
          columns: ["buyer_id"],
        });
        expect((await recording).ok()).toBe(true);
        await expect(A).toHaveURL(
          database + "/local-changes/" + linking.identifier,
        );
        // The original keeps its links until the PR merges.
        expect(await links()).toEqual([
          {
            kind: "foreign_key",
            schema_name: "public",
            table_name: "deals",
            columns: ["customer_id"],
          },
        ]);

        // DV-01/DV-05: the Issue's definition screen shows the recorded link before the merge.
        await A.goto(definitionPath);
        await expect(screen.getByText("Manual", { exact: true })).toBeVisible();
        await A.screenshot({
          path: info.outputPath("issue-branch-manual.png"),
        });

        // A second Link with the same column records nothing and says why.
        await linkButton.click();
        await dialog
          .getByRole("combobox", { name: "Table" })
          .fill("public.deals");
        await A.getByRole("option", {
          name: "public.deals",
          exact: true,
        }).click();
        await dialog.getByRole("combobox", { name: "Column" }).click();
        await A.getByRole("option", { name: "buyer_id", exact: true }).click();
        let records = 0;
        A.on("request", (request) => {
          if (request.url().endsWith("/local.data.record")) records++;
        });
        const repeated = response(A, "entity.link");
        await dialog.getByRole("button", { name: "Link", exact: true }).click();
        expect((await (await repeated).json()).changes).toEqual([]);
        await expect(
          dialog.getByText("This column is already linked to Customer.", {
            exact: true,
          }),
        ).toBeVisible();
        await A.screenshot({
          path: info.outputPath("link-dialog-already-linked.png"),
        });
        expect(records).toBe(0);
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();

        const linkPull = await sendPull(A, database, linking.identifier);
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: linkPull.pullId,
          rdb,
          schema: "public",
          entity: "customer",
        });
        expect(JSON.stringify(diff.changes)).toContain("buyer_id");
        await approveAndMerge(linkPull.pullId, linkPull.dataVersion);
        expect(await links()).toEqual(
          expect.arrayContaining([
            {
              kind: "foreign_key",
              schema_name: "public",
              table_name: "deals",
              columns: ["customer_id"],
            },
            {
              kind: "manual",
              schema_name: "public",
              table_name: "deals",
              columns: ["buyer_id"],
            },
          ]),
        );
        expect(await linkedDeals()).toEqual(["1", "2"]);

        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(definitionPath);
        const manual = B.locator('[data-slot="entity-definition-screen"]')
          .getByText("public.deals.buyer_id", { exact: true })
          .locator("..");
        await expect(manual.getByText("Manual", { exact: true })).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({
            path: info.outputPath(`manual-link-${width}.png`),
          });
        }

        await chooseBranch(A, database, unlinking.identifier);
        await A.goto(definitionPath);
        const remove = screen.getByRole("button", {
          name: "Remove link to deals.buyer_id",
        });
        const unlink = response(A, "entity.unlink");
        await remove.click();
        const removed = await unlink;
        expect(removed.ok()).toBe(true);
        expect(removed.request().postDataJSON()).toMatchObject({
          branch: unlinking.threadId,
          table_name: "deals",
          columns: ["buyer_id"],
        });
        await expect(A).toHaveURL(
          database + "/local-changes/" + unlinking.identifier,
        );
        const unlinkPull = await sendPull(A, database, unlinking.identifier);
        await approveAndMerge(unlinkPull.pullId, unlinkPull.dataVersion);
        expect(await links()).toEqual([
          {
            kind: "foreign_key",
            schema_name: "public",
            table_name: "deals",
            columns: ["customer_id"],
          },
        ]);
        expect(await linkedDeals()).toEqual(["1"]);
        await B.setViewportSize({ width: 1424, height: 860 });
        await B.goto(definitionPath);
        await expect(
          B.locator('[data-slot="entity-definition-screen"]').getByText(
            "public.deals.customer_id",
            { exact: true },
          ),
        ).toBeVisible();
        await expect(B.getByText("Manual", { exact: true })).toHaveCount(0);
        const deleting = await invoke(a, "projects.issue.create", {
          channelId,
          title: "Remove the Customer Entity",
          body: "Remove the definition without changing the linked tables.",
        });
        const deleteButton = screen.getByRole("button", {
          name: "Delete entity…",
        });
        await expect(
          B.getByRole("button", { name: "Delete entity…" }),
        ).toBeDisabled();
        await chooseBranch(A, database, deleting.identifier);
        await A.goto(definitionPath);
        await deleteButton.click();
        const deletion = A.getByRole("dialog", { name: "Delete Customer?" });
        await expect(deletion).toBeVisible();
        for (const width of [1424, 710, 480])
          for (const dark of [false, true]) {
            await A.setViewportSize({ width, height: 860 });
            await previewDarkTokens(A, dark);
            await expect(deletion).toBeVisible();
            await A.screenshot({
              path: info.outputPath(
                `delete-entity-${width}-${dark ? "dark" : "light"}.png`,
              ),
            });
          }
        await previewDarkTokens(A, false);
        await A.setViewportSize({ width: 1424, height: 860 });
        const removal = response(A, "entity.delete");
        const savedRemoval = response(A, "local.data.record");
        await deletion
          .getByRole("button", { name: "Delete entity", exact: true })
          .click();
        const calculatedRemoval = await removal;
        expect(calculatedRemoval.ok()).toBe(true);
        expect(calculatedRemoval.request().postDataJSON()).toMatchObject({
          branch: deleting.threadId,
          name: "customer",
          entityId,
        });
        expect((await savedRemoval).ok()).toBe(true);
        await expect(A).toHaveURL(
          database + "/local-changes/" + deleting.identifier,
        );
        expect(await linkedDeals()).toEqual(["1"]);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ rdb, entityId, linkPull, unlinkPull }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
