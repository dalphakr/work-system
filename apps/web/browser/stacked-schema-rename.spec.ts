import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { trackOriginalTables } from "../../../packages/db/src/original-row-edits";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("P-283 a7·a8: Chromium + real device stacks schema.rename before/after structure edits, follows renamed schema in sidebar/tabs, keeps c4 row edit block, and merges PR", async ({
  browser,
}, info) => {
  const shotsDir = process.env.P283_EVIDENCE_SCREENSHOTS_DIR;
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const shotPath = (name: string) =>
    shotsDir ? join(shotsDir, name) : info.outputPath(name);

  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create schema s_a7`;
        await tx`create table s_a7.orders (id int primary key, title text not null, legacy text)`;
        await tx`insert into s_a7.orders values (1, 'Alpha', 'old')`;
      });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const tracking = await trackOriginalTables(db.$client);
      expect(tracking.skipped.failed).toBe(0);

      const writer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const reviewer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const originalViewer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const branchViewer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const branchTableViewer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });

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
        const watchingIssueTable = await openSession(
          branchTableViewer,
          origin,
          b.state.headers,
        );
        const database = `${origin}/data/workspace`;

        // 1. Author A records a7 step 1: addColumn `note` on `s_a7.orders` on Issue branch FLOW-001.
        await A.goto(`${database}/schemas/s_a7/tables/orders?branch=FLOW-001`);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const addBeforeDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addBeforeDialog.getByLabel("Name", { exact: true }).fill("note");
        await addBeforeDialog.getByLabel(/Default/).fill("'hi'");
        const addBeforeCalc = posted(A, "table.alter");
        const addBeforeRec = posted(A, "local.data.record");
        await addBeforeDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await addBeforeCalc).ok()).toBe(true);
        expect((await addBeforeRec).ok()).toBe(true);
        await expect(addBeforeDialog).toHaveCount(0);
        await expect(A.getByText("note", { exact: true })).toBeVisible();

        // 2. Author A opens Structured Data sidebar on FLOW-001 + schema `s_a7`,
        //    then records a7 step 2: rename schema `s_a7` -> `s_a7_new`.
        await A.goto(`${database}/schemas/s_a7?branch=FLOW-001`);
        await A.getByRole("button", {
          name: "Structured Data",
          exact: true,
        }).click();
        const sidebarNav = A.getByRole("navigation", {
          name: "Structured Data",
        });
        await sidebarNav.getByRole("button", { name: "Original" }).click();
        await A.getByRole("option", { name: /FLOW-001/ }).click();
        await expect(
          sidebarNav.getByRole("button", { name: "Schema: s_a7" }),
        ).toBeVisible();
        await expect(
          sidebarNav.getByRole("button", { name: "orders", exact: true }),
        ).toBeVisible();

        const schemaScreen = A.locator('[data-slot="schema-screen"]');
        await expect(schemaScreen).toContainText("orders");
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", {
          name: "Rename…",
          exact: true,
        }).click();
        const renameSchemaDialog = A.getByRole("dialog");
        await renameSchemaDialog.getByLabel("Schema name").fill("s_a7_new");
        const renameSchemaCalc = posted(A, "schema.rename");
        const renameSchemaRec = posted(A, "local.data.record");
        await renameSchemaDialog
          .getByRole("button", { name: "Rename schema", exact: true })
          .click();
        expect((await renameSchemaCalc).ok()).toBe(true);
        expect((await renameSchemaRec).ok()).toBe(true);
        await expect(renameSchemaDialog).toHaveCount(0);

        // Open schema tab & Structured Data sidebar follow `s_a7_new` (08 화면 절 대상의 이름이 바뀜, P-282).
        await expect(A).toHaveURL(
          `${database}/schemas/s_a7_new?branch=FLOW-001`,
        );
        await expect(
          sidebarNav.getByRole("button", { name: "Schema: s_a7_new" }),
        ).toBeVisible();
        await expect(
          sidebarNav.getByRole("button", { name: "orders", exact: true }),
        ).toBeVisible();
        await A.screenshot({
          path: shotPath("a-issue-schema-renamed-1424.png"),
        });

        // Verify Rename, New table, and Delete schema stay enabled on renamed schema.
        await schemaScreen
          .getByRole("button", { name: "More", exact: true })
          .click();
        await expect(
          A.getByRole("menuitem", { name: "Rename…", exact: true }),
        ).toBeEnabled();
        await expect(
          A.getByRole("menuitem", { name: "New table", exact: true }),
        ).toBeEnabled();
        await expect(
          A.getByRole("menuitem", { name: "Delete schema…", exact: true }),
        ).toBeEnabled();
        await A.keyboard.press("Escape");

        // 3. Author A opens `s_a7_new.orders` from the renamed schema screen.
        await schemaScreen.getByRole("button", { name: "orders" }).click();
        await expect(A).toHaveURL(
          `${database}/schemas/s_a7_new/tables/orders?branch=FLOW-001`,
        );

        // Data tab shows stacked `note` column + c4 EditBlockedBar.
        await expect(
          A.getByRole("columnheader", { name: "note" }),
        ).toBeVisible();
        await expect(A.getByRole("cell", { name: "hi" }).first()).toBeVisible();
        await expect(
          A.getByText(
            "Rows can't be added, edited, or deleted while the schema rename is pending.",
          ),
        ).toBeVisible();
        await captureSchemaWidths(A, shotPath, "a-issue-table-data-blocked");

        // 4. Author A stacks a8 edits AFTER schema.rename on Structure tab:
        //    renameColumn `title` -> `label`, then addColumn `tag` default `'v2'`.
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", { name: "title actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const editColDialog = A.getByRole("dialog", {
          name: "Edit column title",
          exact: true,
        });
        await editColDialog.getByLabel("Name", { exact: true }).fill("label");
        const renameColCalc = posted(A, "table.alter");
        const renameColRec = posted(A, "local.data.record");
        await editColDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await renameColCalc).ok()).toBe(true);
        expect((await renameColRec).ok()).toBe(true);
        await expect(editColDialog).toHaveCount(0);
        await expect(A.getByText("label", { exact: true })).toBeVisible();

        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const addAfterDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addAfterDialog.getByLabel("Name", { exact: true }).fill("tag");
        await addAfterDialog.getByLabel(/Default/).fill("'v2'");
        const addAfterCalc = posted(A, "table.alter");
        const addAfterRec = posted(A, "local.data.record");
        await addAfterDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await addAfterCalc).ok()).toBe(true);
        expect((await addAfterRec).ok()).toBe(true);
        await expect(addAfterDialog).toHaveCount(0);
        await expect(A.getByText("tag", { exact: true })).toBeVisible();
        await captureSchemaWidths(
          A,
          shotPath,
          "a-issue-table-structure-stacked",
        );

        // Verify all 4 stacked changes persisted on real device across restart.
        await author.restart();
        const persisted = (await author.list()).changes;
        expect(persisted).toHaveLength(4);
        expect(new Set(persisted.map((c) => c.targetId)).size).toBe(2);

        // 5. Reviewer B opens watching tabs on original & issue `s_a7` BEFORE upload.
        await watchingOriginal.goto(`${database}/schemas/s_a7`);
        await watchingIssue.goto(`${database}/schemas/s_a7?branch=FLOW-001`);
        await watchingIssueTable.goto(
          `${database}/schemas/s_a7/tables/orders?branch=FLOW-001`,
        );
        await expect(
          watchingOriginal.locator('[data-slot="schema-screen"]'),
        ).toContainText("orders");
        await expect(
          watchingIssue.locator('[data-slot="schema-screen"]'),
        ).toContainText("orders");
        await expect(
          watchingIssueTable.getByRole("columnheader", { name: "title" }),
        ).toBeVisible();

        // 6. Author A opens Local changes and uploads PR (both schema & table targets).
        await A.goto(`${database}/local-changes/FLOW-001`);
        await expect(
          A.locator('[data-slot="data-structure-diff"]').first(),
        ).toBeVisible();
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include s_a7", exact: true }),
        ).toBeChecked();
        await expect(
          A.getByRole("checkbox", { name: "Include orders", exact: true }),
        ).toBeChecked();
        await reply.fill("Stack schema.rename with before/after table edits");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await upload;
        expect(uploaded.ok()).toBe(true);
        const { requestId: pullId } = dataUploadReceipt.parse(
          await uploaded.json(),
        );

        // Open Issue tabs follow `s_a7_new`, while Original tab stays at `s_a7` until merge.
        await expect(watchingIssue).toHaveURL(
          `${database}/schemas/s_a7_new?branch=FLOW-001`,
        );
        await expect(watchingIssueTable).toHaveURL(
          `${database}/schemas/s_a7_new/tables/orders?branch=FLOW-001`,
        );
        await expect(watchingOriginal).toHaveURL(`${database}/schemas/s_a7`);

        // 7. Reviewer B inspects PR Diff (schema rename + table edits), approves, and merges.
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const dataChanges = B.getByRole("region", { name: "Data changes" });
        const schemaDiffResp = posted(B, "dataDiff.get");
        await dataChanges
          .getByRole("button", { name: "s_a7", exact: true })
          .click();
        expect((await schemaDiffResp).ok()).toBe(true);
        await expect(
          B.locator('[data-slot="data-structure-diff"]'),
        ).toContainText("s_a7_new");

        const tableDiffResp = posted(B, "dataDiff.get");
        await dataChanges
          .getByRole("button", { name: "orders", exact: true })
          .click();
        expect((await tableDiffResp).ok()).toBe(true);
        const tableDiff = B.locator('[data-slot="data-structure-diff"]');
        await expect(
          tableDiff.getByText("note", { exact: true }),
        ).toBeVisible();
        await expect(
          tableDiff.getByText("label", { exact: true }),
        ).toBeVisible();
        await expect(tableDiff.getByText("tag", { exact: true })).toBeVisible();
        await captureSchemaWidths(B, shotPath, "b-pr-diff-stacked");

        const approve = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approve).ok()).toBe(true);

        const merge = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merge).ok()).toBe(true);

        // Open Original tab follows `s_a7_new` after merge (P-282).
        await expect(watchingOriginal).toHaveURL(
          `${database}/schemas/s_a7_new`,
        );

        // 8. Reviewer B checks Original `s_a7_new.orders` rows & sidebar after merge.
        await B.goto(`${database}/schemas/s_a7_new/tables/orders`);
        await expect(
          B.getByRole("columnheader", { name: "label" }),
        ).toBeVisible();
        await expect(
          B.getByRole("columnheader", { name: "note" }),
        ).toBeVisible();
        await expect(
          B.getByRole("columnheader", { name: "tag" }),
        ).toBeVisible();
        await expect(B.getByRole("cell", { name: "hi" }).first()).toBeVisible();
        await expect(B.getByRole("cell", { name: "v2" }).first()).toBeVisible();
        await B.screenshot({
          path: shotPath("b-original-after-merge-1424.png"),
        });

        const originalRows = await invoke(b, "table.rows", {
          rdb,
          schema: "s_a7_new",
          table: "orders",
          sort: { column: "id", direction: "asc" },
        });
        expect(originalRows.rows[0].values).toEqual({
          id: "1",
          label: "Alpha",
          legacy: "old",
          note: "hi",
          tag: "v2",
        });

        await B.getByRole("button", {
          name: "Collapse sidebar",
          exact: true,
        }).click();
        await B.locator(".ws-top .ws-tab")
          .filter({ hasText: "orders" })
          .getByRole("button")
          .first()
          .click({ button: "right" });
        await B.getByRole("menuitem", { name: "Move to floating tab" }).click();
        const floating = B.locator('[data-slot="floating-tab-dialog"]:visible');
        await expect(
          floating.getByRole("cell", { name: "v2", exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(B, shotPath, "b-renamed-table-floating");

        const floatingTab = B.getByRole("toolbar", { name: "Floating tabs" })
          .locator(".ws-tab")
          .filter({ hasText: "orders" })
          .getByRole("button")
          .first();
        await floatingTab.click();
        await expect(floating).toBeHidden();
        const source = await floatingTab.boundingBox();
        const pane = await B.locator(".ws-pane:visible").first().boundingBox();
        if (!source || !pane)
          throw Error("Expected a floating tab and a main pane");
        await B.mouse.move(
          source.x + source.width / 2,
          source.y + source.height / 2,
        );
        await B.mouse.down();
        await B.mouse.move(
          pane.x + pane.width * 0.995,
          pane.y + pane.height / 2,
          { steps: 18 },
        );
        await B.mouse.up();
        const drawer = B.locator('[data-slot="drawer-tab"]:visible');
        await expect(
          drawer.getByRole("cell", { name: "v2", exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(B, shotPath, "b-renamed-table-drawer");
      } finally {
        await Promise.all([
          writer.close(),
          reviewer.close(),
          originalViewer.close(),
          branchViewer.close(),
          branchTableViewer.close(),
        ]);
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
