import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataApply } from "@work-system/protocol/data-apply";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { createReviewedCustomers } from "../../../tests/e2e/reviewed-customers.fixture.mjs";
import { openSession } from "./device-data-session";
import {
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, name: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/api/commands/${name}`),
  );
}

function tableRow(page: Page, id: string) {
  return page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="id"]')
        .getByText(id, { exact: true }),
    });
}

function cell(page: Page, id: string, column: string) {
  return tableRow(page, id).locator(
    `[data-slot="data-cell"][data-column="${column}"]`,
  );
}

test("08 3.1 and 4.3 edit an existing row on Issue and Original with one device", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      author,
      reader,
      branch: reviewBranch,
      rdb,
      channelId,
      origin,
      invoke,
      prepareRowTracking,
    }) => {
      const { rows, relationOid, original } = await createReviewedCustomers({
        a,
        b,
        invoke,
        base: { rdb, branch: reviewBranch },
        scope: {
          rdb,
          branch: reviewBranch,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
        },
        snapshot: () => author.list(),
        async command(name: string, input: unknown) {
          const response = await fetch(
            `${author.discovery.baseUrl}/api/commands/${name}`,
            {
              method: "POST",
              headers: {
                Origin: origin,
                Authorization: `Bearer ${author.discovery.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(input),
            },
          );
          expect(response.ok, await response.clone().text()).toBe(true);
          return response.json();
        },
      });
      await prepareRowTracking("customers", relationOid);
      const issue = await invoke(a, "projects.issue.create", {
        channelId,
        title: "Update existing customer status",
        body: "Change only customer 2.",
      });
      await invoke(b, "rdb.leave", { rdbId: rdb });
      const url = `${origin}/data/workspace/schemas/public/tables/customers`;
      const contexts = await Promise.all([
        browser.newContext({ viewport: { width: 1424, height: 900 } }),
        browser.newContext({ viewport: { width: 1424, height: 900 } }),
      ]);
      try {
        const [A, B] = await Promise.all([
          openSession(contexts[0], origin, a.state.headers, author.discovery),
          openSession(contexts[1], origin, b.state.headers, reader.discovery),
        ]);
        const displayedStamps = new Map<string, string>();
        A.on("response", async (response) => {
          const request = response.request();
          if (
            !response.ok() ||
            request.method() !== "POST" ||
            !request.url().endsWith("/api/commands/table.rows")
          )
            return;
          const input = request.postDataJSON();
          if (!input.includeEditSource || input.table !== "customers") return;
          const page = tableCommands.rows.output.safeParse(
            await response.json().catch(() => undefined),
          );
          if (!page.success) return;
          for (const row of page.data.rows) {
            if (row.editStamp)
              displayedStamps.set(
                `${input.branch}/${row.values.id}`,
                row.editStamp,
              );
          }
        });
        const editStamp = (branch: string, row: string) =>
          displayedStamps.get(`${branch}/${row}`);
        await B.goto(url);
        await expect(cell(B, "2", "status")).toHaveText("active");
        const readerNavigations: string[] = [];
        B.on("framenavigated", (frame) => {
          if (frame === B.mainFrame()) readerNavigations.push(frame.url());
        });
        const edits: {
          branch: string;
          id: string;
          originalRowId: string;
          version: number;
        }[] = [];
        async function edit(
          branch: string,
          id: string,
          column: string,
          value: string,
        ) {
          const before = await author.list(branch);
          const target = cell(A, id, column);
          await expect.poll(() => editStamp(branch, id)).toBeTruthy();
          const stamp = editStamp(branch, id);
          const checkFeedback = branch === issue.threadId;
          const allowPrepare = gate();
          const prepareStarted = gate();
          const allowSave = gate();
          const allowFailure = gate();
          const firstPrepare = gate();
          let prepares = 0;
          let saves = 0;
          const status = target.getByRole("status", {
            name: "Preparing cell edit",
          });
          const saving = target.getByRole("status", { name: "Saving cell" });
          if (checkFeedback) {
            await A.route("**/api/commands/row.beginEdit", async (route) => {
              if (++prepares === 1) {
                prepareStarted.release();
                await firstPrepare.wait;
                await route.abort().catch(() => undefined);
                return;
              }
              await allowPrepare.wait;
              await route.continue();
            });
            await A.route("**/api/commands/row.update", async (route) => {
              if (++saves === 1) {
                await allowFailure.wait;
                await route.fulfill(failRead);
                return;
              }
              await allowSave.wait;
              await route.continue();
            });
            await target.dblclick();
            await prepareStarted.wait;
            await expect(status).toBeVisible();
            await A.locator('[data-slot="data-grid"] table').press("Escape");
            await expect(status).toHaveCount(0);
            firstPrepare.release();
            await expect(target.getByRole("textbox")).toHaveCount(0);
          }
          const observing = posted(A, "row.beginEdit");
          if (checkFeedback)
            await target.evaluate((element) =>
              element.addEventListener(
                "dblclick",
                () => performance.mark("qa-interaction"),
                { capture: true, once: true },
              ),
            );
          await target.dblclick();
          if (checkFeedback) {
            const first = await expectVisibleAt(status);
            await expect(target.getByRole("textbox")).toHaveCount(0);
            allowPrepare.release();
            const prepared = await expectVisibleAt(target.getByRole("textbox"));
            console.log(
              JSON.stringify({ flow: "row-edit-prepare", first, prepared }),
            );
          }
          const observed = await observing;
          expect(observed.ok(), await observed.text()).toBe(true);
          expect(observed.request().postDataJSON()).toMatchObject({
            rdb,
            branch,
            relationOid,
            schema: "public",
            table: "customers",
            row_key: rows.find((row) => row.values.id === id)?.rowKey,
            local_changes: before.changes,
            editStamp: stamp,
          });
          const observation = await observed.json();
          expect(observation.originalRowId).toBeTruthy();
          const editor = target.getByRole("textbox");
          await editor.fill(value);
          if (checkFeedback) {
            await editor.evaluate((element) =>
              element.addEventListener(
                "keydown",
                () => performance.mark("qa-interaction"),
                { capture: true, once: true },
              ),
            );
            await editor.press("Enter");
            const first = await expectVisibleAt(saving);
            await expect
              .poll(async () => (await author.list(branch)).changes)
              .toEqual([]);
            for (const width of [1424, 710, 480]) {
              await A.setViewportSize({ width, height: 900 });
              await target.evaluate((element) => {
                element.scrollIntoView({ block: "nearest", inline: "center" });
              });
              await expect(saving).toBeInViewport();
              await A.screenshot({
                path: info.outputPath(`row-edit-saving-${width}.png`),
                animations: "disabled",
              });
            }
            await A.setViewportSize({ width: 1424, height: 900 });
            allowFailure.release();
            const failure = await expectVisibleAt(
              A.getByText(`Couldn't change ${column}.`, { exact: true }),
            );
            await expect(editor).toHaveValue(value);
            console.log(
              JSON.stringify({ flow: "row-edit-save-failure", first, failure }),
            );
            await editor.evaluate((element) =>
              element.addEventListener(
                "keydown",
                () => performance.mark("qa-interaction"),
                { capture: true, once: true },
              ),
            );
          }
          const updating = posted(A, "row.update");
          const recording = posted(A, "local.data.record");
          await editor.press("Enter");
          const retryFirst = checkFeedback
            ? await expectVisibleAt(saving)
            : undefined;
          allowSave.release();
          const update = await updating;
          expect(update.ok(), await update.text()).toBe(true);
          expect(update.request().postDataJSON()).toMatchObject({
            branch,
            relationOid,
            originalRowId: observation.originalRowId,
            before: observation.before,
            values: { [column]: value },
          });
          expect(update.request().postDataJSON()).not.toHaveProperty(
            "editStamp",
          );
          const recorded = await recording;
          expect(recorded.ok(), await recorded.text()).toBe(true);
          expect(recorded.request().postDataJSON()).toMatchObject({
            branch,
            rdb,
            expectedMemberId: a.id,
            expectedWorkspaceId: rdb,
            baseHash: before.hash,
          });
          await expect(target).toHaveText(value);
          if (checkFeedback) {
            const complete = await expectVisibleAt(target);
            console.log(
              JSON.stringify({
                flow: "row-edit-save-retry",
                first: retryFirst,
                complete,
              }),
            );
            expect(prepares).toBe(2);
            expect(saves).toBe(2);
            await A.unroute("**/api/commands/row.beginEdit");
            await A.unroute("**/api/commands/row.update");
          }
          const { changes } = await author.list(branch);
          expect(changes).toHaveLength(1);
          expect(changes[0]).toMatchObject({
            originalRowId: observation.originalRowId,
            after: { [column]: { text: value } },
          });
          edits.push({
            branch,
            id: changes[0].id,
            originalRowId: changes[0].originalRowId,
            version: changes[0].version,
          });
          return changes[0];
        }
        // Require review starts enabled. The existing Issue is still editable.
        await A.goto(`${url}?branch=${issue.identifier}`);
        await expect(cell(A, "2", "status")).toHaveText("active");
        await edit(issue.threadId, "2", "status", "inactive");
        await expect(cell(B, "2", "status")).toHaveText("active");
        expect(await original()).toEqual(rows);
        await A.screenshot({ path: info.outputPath("issue-customer-2.png") });

        await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
        await A.goto(url);
        await expect(cell(A, "1", "name")).toHaveText("Customer 1");
        await expect.poll(() => editStamp("original", "1")).toBeTruthy();
        const canceled = posted(A, "row.beginEdit");
        await cell(A, "1", "name").dblclick();
        expect((await canceled).ok()).toBe(true);
        const input = cell(A, "1", "name").getByRole("textbox");
        await input.fill("Discarded edit");
        await input.press("Escape");
        await expect(cell(A, "1", "name")).toHaveText("Customer 1");
        expect((await author.list("original")).changes).toEqual([]);

        await edit("original", "1", "name", "Renamed customer");
        await expect(cell(A, "2", "status")).toHaveText("active");
        await expect(cell(B, "1", "name")).toHaveText("Customer 1");
        expect(await original()).toEqual(rows);
        await A.screenshot({
          path: info.outputPath("original-author-before-apply.png"),
        });
        await B.screenshot({
          path: info.outputPath("original-reader-before-apply.png"),
        });

        await A.getByRole("button", {
          name: "Apply changes",
          exact: true,
        }).click();
        const dialog = A.getByRole("dialog", {
          name: "Apply 1 change to Workspace?",
        });
        await expect(
          dialog.getByText("public.customers", { exact: true }),
        ).toBeVisible();
        const applying = posted(A, "local.data.apply");
        await dialog
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        const result = dataApply.output.parse(await (await applying).json());
        if (result.state !== "applied") throw new Error(JSON.stringify(result));
        const [, first] = edits;
        expect(result.accepted).toEqual([
          { id: first.id, version: first.version },
        ]);
        expect(result.history.changes).toMatchObject([
          {
            id: first.id,
            version: first.version,
            originalRowId: first.originalRowId,
          },
        ]);
        await expect(cell(B, "1", "name")).toHaveText("Renamed customer");
        await expect(cell(B, "2", "status")).toHaveText("active");
        expect(readerNavigations).toEqual([]);
        expect((await author.list("original")).changes).toEqual([]);
        expect((await author.list(issue.threadId)).changes).toHaveLength(1);
        await B.screenshot({ path: info.outputPath("reader-after-apply.png") });

        await A.goto(`${url}?branch=${issue.identifier}`);
        const deleteTarget = cell(A, "3", "name");
        const deleteRow = tableRow(A, "3");
        await expect(deleteTarget).toHaveText("Customer 3");
        await expect.poll(() => editStamp(issue.threadId, "3")).toBeTruthy();
        await deleteRow.getByRole("checkbox").check();
        const allowDelete = gate();
        await A.route(
          "**/api/commands/row.delete",
          async (route) => {
            await allowDelete.wait;
            await route.continue();
          },
          { times: 1 },
        );
        try {
          await clickClock(
            A.getByRole("button", { name: "Delete rows", exact: true }),
          );
          const deleting = A.getByRole("button", { name: "Deleting rows…" });
          const first = await expectVisibleAt(deleting);
          await expect(deleting).toBeDisabled();
          await expect(
            deleteRow.getByRole("status", { name: "Deleting row" }),
          ).toBeVisible();
          await expect(deleteRow).not.toHaveAttribute(
            "data-branch-status",
            "deleted",
          );
          const response = posted(A, "row.delete");
          allowDelete.release();
          expect((await response).ok()).toBe(true);
          const complete = await expectVisibleAt(
            deleteRow.and(A.locator('[data-branch-status="deleted"]')),
          );
          console.log(JSON.stringify({ flow: "row-delete", first, complete }));
        } finally {
          allowDelete.release();
        }
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              relationOid,
              edits,
              historyId: result.history.id,
              readerNavigations,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
