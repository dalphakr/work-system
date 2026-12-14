import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

test("P-283 stacked comments + Edit column/description Dialog read fix across 1424/710/480, dark, PR review, and merge", async ({
  browser,
}, info) => {
  const shotsDir = process.env.P283_EVIDENCE_SCREENSHOTS_DIR;
  if (shotsDir) await mkdir(shotsDir, { recursive: true });
  const shotPath = (name: string) =>
    shotsDir ? join(shotsDir, name) : info.outputPath(name);

  await withInsertFixture(
    async ({ a, b, db, rdb, origin, author, reader, invoke }) => {
      await db.$client.begin(async (c) => {
        await c`set local role ws_sql_writer`;
        await c`comment on table public.web_input is 'Existing table description'`;
        await c`comment on column public.web_input.label is 'Existing label description'`;
      });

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

        let commentSetCalls = 0;
        A.on("request", (req) => {
          if (req.url().endsWith("/comment.set") && req.method() === "POST")
            commentSetCalls += 1;
        });

        // 1. Author A opens Structure tab on FLOW-001 and adds column `segment`.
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

        // 2. Open Edit column... on existing column `label` AFTER addColumn:
        //    ZERO comment.set calls on open, description immediately visible & editable.
        const callsBeforeColOpen = commentSetCalls;
        await A.getByRole("button", { name: "label actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const editLabel = A.getByRole("dialog", {
          name: "Edit column label",
          exact: true,
        });
        await expect(editLabel).toBeVisible();
        await expect(
          editLabel.getByText("Couldn't load the description."),
        ).toHaveCount(0);
        const descBox = editLabel.getByLabel(/^Description/);
        await expect(descBox).toBeEnabled();
        await expect(descBox).toHaveValue("Existing label description");
        expect(commentSetCalls).toBe(callsBeforeColOpen);

        // Capture after-fix Edit column Dialog across 1424 / 710 / 480 & dark.
        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: shotPath(`after-edit-column-dialog-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await previewDarkTokens(A, true);
        await A.screenshot({
          path: shotPath("after-edit-column-dialog-dark.png"),
        });
        await previewDarkTokens(A, false);

        // Save column description on `label`.
        await descBox.fill("Updated label description");
        const colDescCalc = posted(A, "comment.set");
        const colDescRec = posted(A, "local.data.record");
        await editLabel
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await colDescCalc).ok()).toBe(true);
        expect((await colDescRec).ok()).toBe(true);
        await expect(editLabel).toHaveCount(0);
        await expect(
          A.getByText("Updated label description", { exact: true }),
        ).toBeVisible();

        // Reopen Edit column... on `label` -> shows updated description without calling comment.set,
        // and Save name works independently.
        const callsBeforeReopen = commentSetCalls;
        await A.getByRole("button", { name: "label actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        await expect(editLabel).toBeVisible();
        await expect(editLabel.getByLabel(/^Description/)).toHaveValue(
          "Updated label description",
        );
        expect(commentSetCalls).toBe(callsBeforeReopen);
        await editLabel
          .getByLabel("Name", { exact: true })
          .fill("display_name");
        const renameCalc = posted(A, "table.alter");
        const renameRec = posted(A, "local.data.record");
        await editLabel
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await renameCalc).ok()).toBe(true);
        expect((await renameRec).ok()).toBe(true);
        await expect(editLabel).toHaveCount(0);
        await expect(
          A.getByText("display_name", { exact: true }),
        ).toBeVisible();
        await expect(
          A.getByText("Updated label description", { exact: true }),
        ).toBeVisible();

        // 3. Open Edit column... on newly added column `segment` and save its description!
        const callsBeforeAddedOpen = commentSetCalls;
        await A.getByRole("button", { name: "segment actions" }).click();
        await A.getByRole("menuitem", { name: "Edit column…" }).click();
        const editSegment = A.getByRole("dialog", {
          name: "Edit column segment",
          exact: true,
        });
        await expect(editSegment).toBeVisible();
        await expect(
          editSegment.getByLabel("Name", { exact: true }),
        ).toHaveValue("segment");
        await expect(
          editSegment.getByText("Couldn't load the description."),
        ).toHaveCount(0);
        expect(commentSetCalls).toBe(callsBeforeAddedOpen);
        await editSegment
          .getByLabel(/^Description/)
          .fill("Customer segment tier");
        const segDescCalc = posted(A, "comment.set");
        const segDescRec = posted(A, "local.data.record");
        await editSegment
          .getByRole("button", { name: "Save", exact: true })
          .click();
        const segDescResp = await segDescCalc;
        expect(segDescResp.ok()).toBe(true);
        const segDescJson = await segDescResp.json();
        expect(segDescJson.changes[0].before.column.number).toBeNull();
        expect(segDescJson.changes[0].after.column.number).toBeNull();
        expect((await segDescRec).ok()).toBe(true);
        await expect(editSegment).toHaveCount(0);
        await expect(
          A.getByText("Customer segment tier", { exact: true }),
        ).toBeVisible();

        // 4. Open More -> Edit description... (table description) AFTER stacked changes:
        //    ZERO comment.set calls on open, existing table description shown immediately.
        const callsBeforeTableDesc = commentSetCalls;
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Edit description…" }).click();
        const editTableDesc = A.getByRole("dialog", {
          name: "Edit description",
          exact: true,
        });
        await expect(editTableDesc).toBeVisible();
        await expect(
          editTableDesc.getByText("Couldn't load the description."),
        ).toHaveCount(0);
        const tableDescBox = editTableDesc.getByLabel("Description", {
          exact: true,
        });
        await expect(tableDescBox).toBeEnabled();
        await expect(tableDescBox).toHaveValue("Existing table description");
        expect(commentSetCalls).toBe(callsBeforeTableDesc);

        for (const width of [1424, 710, 480]) {
          await A.setViewportSize({ width, height: 860 });
          await A.screenshot({
            path: shotPath(`after-edit-table-description-dialog-${width}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 860 });
        await previewDarkTokens(A, true);
        await A.screenshot({
          path: shotPath("after-edit-table-description-dialog-dark.png"),
        });
        await previewDarkTokens(A, false);

        await tableDescBox.fill("Updated table description");
        const tableDescCalc = posted(A, "comment.set");
        const tableDescRec = posted(A, "local.data.record");
        await editTableDesc
          .getByRole("button", { name: "Save changes", exact: true })
          .click();
        expect((await tableDescCalc).ok()).toBe(true);
        expect((await tableDescRec).ok()).toBe(true);
        await expect(editTableDesc).toHaveCount(0);

        // 5. Device restart verifies all 5 stacked changes persisted under 1 targetId.
        await author.restart();
        const persisted = (await author.list()).changes;
        expect(persisted).toHaveLength(5);
        expect(new Set(persisted.map((c) => c.targetId)).size).toBe(1);

        // 6. Author A uploads PR -> Reviewer B reviews Diff, approves, and merges.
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
        await reply.fill("Add segment and update column/table descriptions");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffResp = posted(B, "dataDiff.get");
        await B.getByRole("region", { name: "Data changes" })
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        expect((await diffResp).ok()).toBe(true);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expect(
          diff.getByText("Updated label description", { exact: true }),
        ).toBeVisible();
        await expect(
          diff.getByText("Customer segment tier", { exact: true }),
        ).toBeVisible();
        await expect(
          diff.getByText("Updated table description", { exact: true }),
        ).toBeVisible();
        await B.screenshot({ path: shotPath("b-pr-diff-comments.png") });

        const approve = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approve).ok()).toBe(true);

        const merge = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merge).ok()).toBe(true);

        // 7. Reviewer B verifies Original table descriptions and columns after merge.
        const described = await invoke(b, "table.describe", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(described.description).toBe("Updated table description");
        expect(
          described.columns.find((c) => c.name === "display_name")?.description,
        ).toBe("Updated label description");
        expect(
          described.columns.find((c) => c.name === "segment")?.description,
        ).toBe("Customer segment tier");
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
