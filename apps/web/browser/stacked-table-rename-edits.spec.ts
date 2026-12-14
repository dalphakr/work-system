import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { trackOriginalTables } from "../../../packages/db/src/original-row-edits.ts";
import { expectColumnValues } from "./column-definitions";
import { openSession } from "./device-data-session";
import {
  captureSchemaWidths,
  captureTableIndexPlacements,
} from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("P-283 browser flow: rename table then edit column default/nullable and create index under new name, restart, PR Diff, approve, merge, and verify original", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      const ctxA = await browser.newContext();
      const ctxB = await browser.newContext();
      try {
        await db.$client`update public.web_input set note='filled'`;
        expect((await trackOriginalTables(db.$client)).skipped.failed).toBe(0);
        const A = await openSession(
          ctxA,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          ctxB,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await A.setViewportSize({ width: 1424, height: 860 });
        await B.setViewportSize({ width: 1424, height: 860 });

        const base = `${origin}/data/workspace/schemas/public/tables`;
        await A.goto(`${base}/web_input?branch=FLOW-001`);
        await expect(A.getByText("Existing", { exact: true })).toBeVisible();

        // 1. Author renames web_input -> renamed_input
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Rename table…" }).click();
        const renameDialog = A.getByRole("dialog", {
          name: "Rename table",
          exact: true,
        });
        await renameDialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("renamed_input");
        const recRename = posted(A, "local.data.record");
        await renameDialog
          .getByRole("button", { name: "Rename", exact: true })
          .click();
        expect((await recRename).ok()).toBe(true);
        await expect(renameDialog).toHaveCount(0);

        // 2. Author switches to Structure tab on renamed table and edits column `note` default & nullable
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        const colDialog = A.getByRole("dialog", { name: "Edit column note" });
        const openNote = async () => {
          await A.getByRole("button", { name: "note actions" }).click();
          await A.getByRole("menuitem", { name: "Edit column…" }).click();
          await expect(colDialog).toBeVisible();
        };

        await openNote();
        await colDialog.getByLabel(/^Default/).fill("'draft'");
        const calcDef = posted(A, "table.alter");
        const recDef = posted(A, "local.data.record");
        await colDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        const defRes = await calcDef;
        expect(defRes.ok()).toBe(true);
        expect(defRes.request().postDataJSON()).toMatchObject({
          table: "renamed_input",
          column: "note",
          alterColumn: { defaultValue: "'draft'" },
        });
        expect((await recDef).ok()).toBe(true);
        await expect(colDialog).toHaveCount(0);

        await openNote();
        await colDialog.getByRole("button", { name: "Nullable" }).click();
        const calcNull = posted(A, "table.alter");
        const recNull = posted(A, "local.data.record");
        await colDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        const nullRes = await calcNull;
        expect(nullRes.ok()).toBe(true);
        expect(nullRes.request().postDataJSON()).toMatchObject({
          table: "renamed_input",
          column: "note",
          alterColumn: { nullable: false },
        });
        expect((await recNull).ok()).toBe(true);
        await expect(colDialog).toHaveCount(0);

        // 3. Author creates an index on `note` under the renamed table
        const indexSection = A.getByRole("heading", {
          name: "Indexes",
          exact: true,
        }).locator("xpath=ancestor::section[1]");
        await indexSection
          .getByRole("button", { name: "Create index" })
          .click();
        const idxDialog = A.getByRole("dialog", {
          name: "Create index",
          exact: true,
        });
        await idxDialog
          .getByLabel("Index name", { exact: true })
          .fill("renamed_input_note_idx");
        await idxDialog
          .getByRole("checkbox", { name: "note", exact: true })
          .check();
        const calcIdx = posted(A, "index.create");
        const recIdx = posted(A, "local.data.record");
        await idxDialog
          .getByRole("button", { name: "Create index", exact: true })
          .click();
        const idxRes = await calcIdx;
        expect(idxRes.ok()).toBe(true);
        expect(idxRes.request().postDataJSON()).toMatchObject({
          table: "renamed_input",
          index: "renamed_input_note_idx",
          columns: ["note"],
        });
        expect((await recIdx).ok()).toBe(true);

        // Capture light screenshots at 1424, 710, 480 on Structure tab of renamed table
        await A.goto(`${base}/renamed_input?branch=FLOW-001`);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          A.getByText("renamed_input_note_idx", { exact: true }),
        ).toBeVisible();
        await captureSchemaWidths(
          A,
          (name) => info.outputPath(name),
          "structure-renamed",
        );
        await A.setViewportSize({ width: 1424, height: 860 });

        // 4. Restart author's local runtime, verify 4 changes persisted, and upload PR
        await author.restart();
        expect((await author.list()).changes).toHaveLength(4);

        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await reply.fill(
          "Rename table, alter column settings, and create index",
        );
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );

        // 5. Reviewer opens PR Diff, inspects all stacked edits, captures 1424/710/480, approves, merges
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffRes = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        expect((await diffRes).ok()).toBe(true);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        const rename = diff
          .locator("dl")
          .filter({ has: B.getByText("Table name", { exact: true }) });
        await expect(rename).toBeVisible();
        await expect(rename.getByRole("definition")).toHaveText([
          "Before: web_input",
          "After: renamed_input",
        ]);
        await expectColumnValues(diff, "note", "after", "'draft'", "No");
        await expect(
          diff
            .getByText("Index · renamed_input_note_idx", { exact: true })
            .first(),
        ).toBeVisible();
        await captureSchemaWidths(
          B,
          (name) => info.outputPath(name),
          "pr-diff-renamed",
        );
        await B.setViewportSize({ width: 1424, height: 860 });

        const approving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approving).ok()).toBe(true);
        const merging = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merging).ok()).toBe(true);

        // 6. Verify final Original table via table.describe and browser Structure tab
        const desc = await invoke(b, "table.describe", {
          rdb,
          schema: "public",
          table: "renamed_input",
        });
        const noteCol = desc.columns.find(
          (c: { name: string }) => c.name === "note",
        );
        expect(noteCol).toMatchObject({
          nullable: false,
          default_value: "'draft'::text",
        });
        expect(
          desc.indexes.some(
            (idx: { name: string }) => idx.name === "renamed_input_note_idx",
          ),
        ).toBe(true);

        await B.goto(`${base}/renamed_input`);
        await B.getByRole("tab", { name: "Structure", exact: true }).click();
        await expect(
          B.getByText("renamed_input_note_idx", { exact: true }),
        ).toBeVisible();
        await captureTableIndexPlacements(
          B,
          "renamed_input",
          "renamed_input_note_idx",
          (name) => info.outputPath(name),
          "b-renamed-table",
        );
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
