import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("P-283 a1/a3: Chromium + real device stacks addColumn, renameColumn, and dropColumn through PR review and merge", async ({
  browser,
}, info) => {
  const shotsDir = process.env.P283_EVIDENCE_SCREENSHOTS_DIR;
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const shotPath = (name: string) =>
    shotsDir ? join(shotsDir, name) : info.outputPath(name);
  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      await db.$client`update public.web_input set note='Saved legacy note'`;
      const writer = await browser.newContext({
        viewport: { width: 1424, height: 860 },
      });
      const reviewer = await browser.newContext({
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
        const tableUrl = `${origin}/data/workspace/schemas/public/tables/web_input`;

        // 1. Author A opens Structure tab on Issue branch FLOW-001 and adds column `segment`.
        await A.goto(`${tableUrl}?branch=FLOW-001`);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const addDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addDialog.getByLabel("Name", { exact: true }).fill("segment");
        await addDialog.getByLabel(/Default/).fill("'smb'");
        const addCalc = posted(A, "table.alter");
        const addRec = posted(A, "local.data.record");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        expect((await addCalc).ok()).toBe(true);
        expect((await addRec).ok()).toBe(true);
        await expect(addDialog).toHaveCount(0);
        await expect(A.getByText("segment", { exact: true })).toBeVisible();

        // 2. Author A renames existing column `label` -> `display_name` (a1).
        await A.getByRole("button", { name: "label actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const editDialog = A.getByRole("dialog", {
          name: "Edit column label",
          exact: true,
        });
        await editDialog
          .getByLabel("Name", { exact: true })
          .fill("display_name");
        const renameCalc = posted(A, "table.alter");
        const renameRec = posted(A, "local.data.record");
        await editDialog
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await renameCalc).ok()).toBe(true);
        expect((await renameRec).ok()).toBe(true);
        await expect(editDialog).toHaveCount(0);
        await expect(
          A.getByText("display_name", { exact: true }),
        ).toBeVisible();

        // 3. Author A deletes existing column `note` (a3).
        await A.getByRole("button", { name: "note actions" }).click();
        await A.getByRole("menuitem", { name: "Delete column…" }).click();
        const dropDialog = A.getByRole("dialog", {
          name: "Delete column note?",
          exact: true,
        });
        const dropCalc = posted(A, "table.alter");
        const dropRec = posted(A, "local.data.record");
        await dropDialog
          .getByRole("button", { name: "Delete column", exact: true })
          .click();
        expect((await dropCalc).ok()).toBe(true);
        expect((await dropRec).ok()).toBe(true);
        await expect(dropDialog).toHaveCount(0);

        // Verify all 3 stacked structure edits persisted on the real device across restart.
        await author.restart();
        const persisted = (await author.list()).changes;
        expect(persisted).toHaveLength(3);
        expect(new Set(persisted.map((c) => c.targetId)).size).toBe(1);

        // 4. Author A checks Data tab preview on Issue branch.
        await A.goto(`${tableUrl}?branch=FLOW-001`);
        await expect(
          A.getByRole("columnheader", { name: "display_name" }),
        ).toBeVisible();
        await expect(
          A.getByRole("columnheader", { name: "segment" }),
        ).toBeVisible();
        await expect(A.getByRole("columnheader", { name: "note" })).toHaveCount(
          0,
        );
        await expect(
          A.getByRole("cell", { name: "smb" }).first(),
        ).toBeVisible();
        await A.screenshot({
          path: shotPath("a-issue-data-preview.png"),
        });

        // 5. Author A uploads all 3 stacked edits in one PR.
        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", { name: "Include web_input" }),
        ).toBeChecked();
        await reply.fill("Add segment, rename label, drop note");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );

        // 6. Reviewer B views the Issue branch Data tab before merge, then inspects PR Diff, approves, and merges.
        await B.goto(`${tableUrl}?branch=FLOW-001`);
        await expect(
          B.getByRole("columnheader", { name: "display_name" }),
        ).toBeVisible();
        await expect(
          B.getByRole("columnheader", { name: "segment" }),
        ).toBeVisible();
        await expect(B.getByRole("columnheader", { name: "note" })).toHaveCount(
          0,
        );
        await expect(
          B.getByRole("cell", { name: "smb" }).first(),
        ).toBeVisible();

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffResp = posted(B, "dataDiff.get");
        await B.getByRole("region", { name: "Data changes" })
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        expect((await diffResp).ok()).toBe(true);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expect(diff.getByText("segment", { exact: true })).toBeVisible();
        await expect(
          diff.getByText("display_name", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByRole("region", { name: "Deleted values" }).getByText(
            "Saved legacy note",
            { exact: true },
          ),
        ).toBeVisible();
        await B.screenshot({
          path: shotPath("b-pr-diff.png"),
        });

        const approve = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approve).ok()).toBe(true);

        const merge = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        const merged = await merge;
        expect(merged.ok()).toBe(true);

        // 7. Reviewer B verifies Original table rows after merge.
        await B.goto(tableUrl);
        await expect(
          B.getByRole("columnheader", { name: "display_name" }),
        ).toBeVisible();
        await expect(
          B.getByRole("columnheader", { name: "segment" }),
        ).toBeVisible();
        await expect(B.getByRole("columnheader", { name: "note" })).toHaveCount(
          0,
        );
        await expect(
          B.getByRole("cell", { name: "smb" }).first(),
        ).toBeVisible();
        await B.screenshot({
          path: shotPath("b-original-after-merge.png"),
        });

        const originalRows = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
          sort: { column: "id", direction: "asc" },
        });
        expect(originalRows.rows[0].values).toHaveProperty("display_name");
        expect(originalRows.rows[0].values).toHaveProperty("segment", "smb");
        expect(originalRows.rows[0].values).not.toHaveProperty("note");
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
