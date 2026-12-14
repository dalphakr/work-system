import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/${command}`),
  );
}

test("rename and delete a schema on an issue, review the schema diff and merge it into Original", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, branch, origin, author, reader, invoke }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema sales`;
        await tx`create table sales.orders (n int)`;
        await tx`insert into sales.orders values (1)`;
        await tx`create schema archive_old`;
        await tx`create table archive_old.notes (n int)`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const writer = await browser.newContext(),
        reviewer = await browser.newContext(),
        originalViewer = await browser.newContext(),
        branchViewer = await browser.newContext();
      const receipt: Record<string, unknown> = { branch };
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
        const database = `${origin}/data/workspace`;
        const original = B.locator('[data-slot="database-screen"]');
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });

        async function recordOnIssue(
          schema: string,
          item: string,
          fill: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>,
          action: string,
        ) {
          await A.goto(`${database}/schemas/${schema}?branch=FLOW-001`);
          const screen = A.locator('[data-slot="schema-screen"]');
          await screen
            .getByRole("button", { name: "More", exact: true })
            .click();
          await A.getByRole("menuitem", { name: item, exact: true }).click();
          const dialog = A.getByRole("dialog");
          await fill(dialog);
          const recorded = response(A, "local.data.record");
          await dialog
            .getByRole("button", { name: action, exact: true })
            .click();
          expect((await recorded).ok()).toBe(true);
          await expect(dialog).toHaveCount(0);
        }

        async function sendPull(body: string, names: string[]) {
          await A.goto(`${database}/local-changes/FLOW-001`);
          await A.getByRole("button", {
            name: "Open issue",
            exact: true,
          }).click();
          const reply = A.getByRole("textbox", { name: "Reply..." });
          await reply.click();
          await A.getByRole("tab", { name: "PR", exact: true }).click();
          for (const name of names)
            await expect(
              A.getByRole("checkbox", { name: `Include ${name}`, exact: true }),
            ).toBeChecked();
          await reply.fill(body);
          await A.getByRole("tab", {
            name: "Ready for review",
            exact: true,
          }).click();
          const upload = response(A, "local.data.upload");
          await A.getByRole("button", { name: "Send", exact: true }).click();
          const uploaded = await upload;
          expect(uploaded.ok()).toBe(true);
          return dataUploadReceipt.parse(await uploaded.json()).requestId;
        }

        async function reviewSchema(
          pullId: string,
          schema: string,
          expected: RegExp,
        ) {
          await B.goto(`${origin}/#/pull-request/${pullId}`);
          const targets = B.locator('[data-slot="data-changes"]');
          const loaded = B.waitForResponse((result) => {
            const request = result.request();
            if (
              request.method() !== "POST" ||
              !result.url().endsWith("/dataDiff.get")
            )
              return false;
            const input = request.postDataJSON();
            return input.schema === schema && input.includeSchemaEdits === true;
          });
          await targets
            .getByRole("button", { name: schema, exact: true })
            .click();
          const result = await loaded;
          expect(result.ok()).toBe(true);
          const input = result.request().postDataJSON();
          expect(input).toMatchObject({ schema, includeSchemaEdits: true });
          expect(input.table).toBeUndefined();
          const diff = B.locator('[data-slot="data-structure-diff"]');
          await expect(diff).toContainText(expected);
          for (const width of [1424, 710, 480]) {
            await B.setViewportSize({ width, height: 860 });
            await B.screenshot({
              path: info.outputPath(`${schema}-diff-${width}.png`),
            });
          }
          await B.setViewportSize({ width: 1424, height: 860 });
          const approval = response(B, "thread.create");
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          expect((await approval).ok()).toBe(true);
          const merge = response(B, "pullRequest.merge");
          await B.getByRole("button", {
            name: "Merge pull request",
            exact: true,
          }).click();
          expect((await merge).ok()).toBe(true);
        }

        // Rename
        await recordOnIssue(
          "sales",
          "Rename…",
          (dialog) => dialog.getByLabel("Schema name").fill("sales_v2"),
          "Rename schema",
        );
        const renamed = (await author.list()).changes;
        expect(renamed).toHaveLength(1);
        expect(renamed[0]).toMatchObject({
          targetKind: "schema",
          schemaName: "sales",
          before: { name: "sales" },
          after: { name: "sales_v2" },
        });
        await A.goto(`${database}/local-changes/FLOW-001`);
        await expect(
          A.locator('[data-slot="data-structure-diff"]').first(),
        ).toContainText("sales_v2");
        await expect(
          A.getByRole("region", { name: "Structure change" }),
        ).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("local-changes-rename.png"),
        });
        const watchingOriginal = await openSession(
          originalViewer,
          origin,
          b.state.headers,
        );
        const watchingIssue = await openSession(
          branchViewer,
          origin,
          b.state.headers,
        );
        await watchingOriginal.goto(`${database}/schemas/sales`);
        await watchingIssue.goto(`${database}/schemas/sales?branch=FLOW-001`);
        for (const watching of [watchingOriginal, watchingIssue])
          await expect(
            watching.locator('[data-slot="schema-screen"]'),
          ).toContainText("orders");
        const renamePull = await sendPull("Rename sales", ["sales"]);
        await expect(watchingIssue).toHaveURL(
          `${database}/schemas/sales_v2?branch=FLOW-001`,
        );
        await expect(watchingOriginal).toHaveURL(`${database}/schemas/sales`);
        await reviewSchema(renamePull, "sales", /sales_v2/);
        await expect(watchingOriginal).toHaveURL(
          `${database}/schemas/sales_v2`,
        );
        await B.goto(database);
        await expect(
          original.getByRole("button", { name: /sales_v2/ }),
        ).toBeVisible();
        await expect(
          original.getByRole("button", { name: /^sales$/ }),
        ).toHaveCount(0);
        const moved = (
          await invoke(b, "table.list", { rdb, schema: "sales_v2" })
        ).tables;
        expect(moved.map((t: { name: string }) => t.name)).toContain("orders");
        receipt.rename = {
          pullId: renamePull,
          change: renamed[0],
          tables: moved,
        };

        // The merge completes the issue; reopen it for the next PR.
        await db.$client`update work_system_internal.project_issues set status='todo' where thread_id=${branch}`;

        // Delete
        await recordOnIssue(
          "archive_old",
          "Delete schema…",
          async () => {},
          "Delete schema",
        );
        const dropped = (await author.list()).changes;
        expect(
          dropped.map((c: { targetKind: string }) => c.targetKind),
        ).toEqual(["table", "schema"]);
        expect(dropped[1]).toMatchObject({
          schemaName: "archive_old",
          after: null,
        });
        const { changes: newSchema } = await invoke(a, "schema.create", {
          rdb,
          branch,
          schema: "replacement",
          local_changes: dropped,
        });
        await author.recordCalculated(newSchema);
        await A.goto(`${database}/local-changes/FLOW-001`);
        await expect(
          A.getByRole("region", { name: "Structure change" }),
        ).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("local-changes-delete.png"),
        });
        const dropPull = await sendPull("Delete archive_old", [
          "archive_old",
          "notes",
          "replacement",
        ]);

        // B reads both addresses from the published Issue branch, without
        // A's device and without first merging the pull request.
        expect((await reader.list()).changes).toHaveLength(0);
        await B.goto(`${database}/schemas/archive_old?branch=FLOW-001`);
        const schemaScreen = B.locator('[data-slot="schema-screen"]');
        await expect(
          schemaScreen.getByText("notes", { exact: true }),
        ).toBeVisible();
        await expect(
          schemaScreen.getByText("Deleted", { exact: true }),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("published-deleted-table.png"),
        });
        await B.goto(`${database}/schemas/replacement?branch=FLOW-001`);
        await expect(schemaScreen).toBeVisible();
        await expect(
          B.getByText("replacement", { exact: true }).first(),
        ).toBeVisible();
        await B.screenshot({
          path: info.outputPath("published-new-schema.png"),
        });

        await reviewSchema(dropPull, "archive_old", /Deleted/);
        await B.goto(database);
        await expect(
          original.getByRole("button", { name: /archive_old/ }),
        ).toHaveCount(0);
        receipt.drop = { pullId: dropPull, changes: dropped };
      } finally {
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(receipt, null, 2),
        );
        await Promise.all([
          writer.close(),
          reviewer.close(),
          originalViewer.close(),
          branchViewer.close(),
        ]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
