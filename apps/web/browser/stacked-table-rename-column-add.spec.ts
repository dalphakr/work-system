import { mkdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { renameColumn, renameTable } from "@work-system/protocol/table-rename";
import { postId } from "../../local/src/post-id.ts";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const EVIDENCE_DIR = process.env.P283_EVIDENCE_SCREENSHOTS_DIR;

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith(`/${command}`) &&
      response.request().method() === "POST",
  );
}

async function saveShot(
  page: Page,
  info: { outputPath: (name: string) => string },
  name: string,
) {
  await page.screenshot({ path: info.outputPath(name) });
  if (EVIDENCE_DIR) {
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: `${EVIDENCE_DIR}/${name}` });
  }
}

test("P-283 a6 browser flow: author renames table and adds constrained column under new name; reviewer inspects Diff, approves, merges, and sees final values", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({ a, b, origin, author, reader }) => {
      const ctxA = await browser.newContext();
      const ctxB = await browser.newContext();
      try {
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

        // 1. Author renames web_input -> reviewed_input in UI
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
          .fill("reviewed_input");
        const recRename = posted(A, "local.data.record");
        await renameDialog
          .getByRole("button", { name: "Rename", exact: true })
          .click();
        expect((await recRename).ok()).toBe(true);
        await expect(renameDialog).toHaveCount(0);

        // 2. Author switches to Structure tab on renamed table and adds constrained column `status`
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await A.getByRole("button", {
          name: "Add column",
          exact: true,
        }).click();
        const addDialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await addDialog.getByLabel("Name", { exact: true }).fill("status");
        await addDialog.getByLabel(/Default/).fill("'ready'");
        await addDialog
          .getByRole("button", { name: "Nullable", exact: true })
          .click();
        const calcAdd = posted(A, "table.alter");
        const recAdd = posted(A, "local.data.record");
        await addDialog
          .getByRole("button", { name: "Add", exact: true })
          .click();
        const calcRes = await calcAdd;
        expect(calcRes.ok()).toBe(true);
        expect(calcRes.request().postDataJSON()).toMatchObject({
          table: "reviewed_input",
          includeTargetId: true,
          addColumn: {
            name: "status",
            nullable: false,
            defaultValue: "'ready'",
          },
        });
        expect((await recAdd).ok()).toBe(true);
        await expect(addDialog).toHaveCount(0);
        await expect(A.getByText("status", { exact: true })).toBeVisible();

        // Verify Data tab shows the new column & backfilled default under the renamed table
        await A.getByRole("tab", { name: "Data", exact: true }).click();
        await expect(
          A.locator('[data-slot="data-grid"]').getByText("status", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          A.locator('[data-slot="data-grid"]').getByText("ready", {
            exact: true,
          }),
        ).toBeVisible();
        await saveShot(A, info, "b1-author-renamed-added-A.png");

        // 3. Author uploads PR via Local changes -> Open issue -> PR tab -> Send
        await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await reply.fill("Rename table and add status column under new name");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = posted(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { requestId: pullId } = dataUploadReceipt.parse(
          await (await upload).json(),
        );

        // 4. Reviewer opens PR, views Diff, approves, and merges
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffRes = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        expect((await diffRes).ok()).toBe(true);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expect(
          diff.getByText("reviewed_input", { exact: true }).first(),
        ).toBeVisible();
        await expect(
          diff.getByText("status", { exact: true }).first(),
        ).toBeVisible();
        await saveShot(B, info, "b1-reviewer-pr-diff-B.png");

        const approving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approving).ok()).toBe(true);

        const mergeBtn = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(mergeBtn).toBeEnabled();
        const merging = posted(B, "pullRequest.merge");
        await mergeBtn.click();
        const mergedRes = await merging;
        expect(mergedRes.ok()).toBe(true);
        expect(
          dataPullCommands.merge.output.parse(await mergedRes.json()).state,
        ).toBe("merged");

        // 5. Reviewer opens the renamed table on Original branch and sees final column & values
        await B.goto(`${base}/reviewed_input`);
        const grid = B.locator('[data-slot="data-grid"]');
        await expect(grid.getByText("status", { exact: true })).toBeVisible();
        await expect(grid.getByText("Existing", { exact: true })).toBeVisible();
        await expect(grid.getByText("ready", { exact: true })).toBeVisible();
        await saveShot(B, info, "b1-reviewer-final-original-B.png");
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
    },
    { readerIsMember: true },
  );
});

test("S4-1 browser flow: concurrent original cell edit on renamed table + renamed column shows conflict under new column name, resolves via Keep pull request -> re-approve -> merge", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({
      a,
      b,
      db,
      rdb,
      branch,
      origin,
      author,
      reader,
      invoke,
      prepareRowTracking,
    }) => {
      await prepareRowTracking("web_input");
      const tables = (await invoke(a, "table.list", { rdb, schema: "public" }))
        .tables;
      const oid = tables.find((t) => t.name === "web_input").oid;

      // Author records table.rename(web_input -> reviewed_input), column.rename(label -> full_label), and row.update(full_label = 'Author-PR')
      await author.recordCalculated(
        (
          await invoke(a, renameTable.name, {
            rdb,
            branch,
            schema: "public",
            table: "web_input",
            newName: "reviewed_input",
            includeTargetId: true,
            local_changes: [],
          })
        ).changes,
      );
      await author.recordCalculated(
        (
          await invoke(a, renameColumn.name, {
            rdb,
            branch,
            schema: "public",
            table: "reviewed_input",
            column: "label",
            newName: "full_label",
            includeTargetId: true,
            local_changes: (await author.list()).changes,
          })
        ).changes,
      );
      const pageRows = await invoke(a, "table.rows", {
        rdb,
        branch,
        schema: "public",
        table: "reviewed_input",
        local_changes: (await author.list()).changes,
        includeEditSource: true,
      });
      const begin = await invoke(a, "row.beginEdit", {
        rdb,
        branch,
        schema: "public",
        table: "reviewed_input",
        relationOid: oid,
        row_key: pageRows.rows[0].rowKey,
        editStamp: pageRows.rows[0].editStamp,
        local_changes: (await author.list()).changes,
      });
      await author.recordCalculated(
        (
          await invoke(a, "row.update", {
            rdb,
            branch,
            schema: "public",
            table: "reviewed_input",
            relationOid: oid,
            row_key: pageRows.rows[0].rowKey,
            originalRowId: begin.originalRowId,
            before: begin.before,
            values: { full_label: "Author-PR" },
            local_changes: (await author.list()).changes,
          })
        ).changes,
      );

      const prV1 = await author.uploadNewPull(
        "S4-1 renamed table & column conflict",
      );
      const pullId = prV1.requestId;
      // Reviewer approves v1
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: "Initial approval",
        review: { data_version: prV1.dataVersion, verdict: "approve" },
      });

      // Concurrently mutate the same cell in original PG!
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`update public.web_input set label='Original-Concurrent' where id=1`;
      });

      const ctxB = await browser.newContext();
      try {
        const B = await openSession(
          ctxB,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await B.setViewportSize({ width: 1424, height: 860 });

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const diffRes = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        expect((await diffRes).ok()).toBe(true);

        // Expand Conflict row and verify conflict displays under NEW column name `full_label` with both values!
        const conflictToggle = B.getByRole("button", {
          name: "Conflict",
          exact: true,
        }).first();
        await expect(conflictToggle).toBeVisible();
        await conflictToggle.click();
        await expect(
          B.getByText("full_label", { exact: true }).first(),
        ).toBeVisible();
        await expect(
          B.getByText("Original-Concurrent", { exact: true }).first(),
        ).toBeVisible();
        await expect(
          B.getByText("Author-PR", { exact: true }).first(),
        ).toBeVisible();
        await saveShot(B, info, "b2-s4-1-conflict-B.png");

        // User chooses Keep pull request -> conflict resolves (v2)
        const resolving = posted(B, "pullRequest.resolveDataConflict");
        await B.getByRole("button", {
          name: "Keep pull request",
          exact: true,
        }).click();
        expect((await resolving).ok()).toBe(true);
        await expect(
          B.getByRole("button", { name: "Keep pull request", exact: true }),
        ).toHaveCount(0);

        // Re-approve v2 and merge!
        const reapproving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await reapproving).ok()).toBe(true);

        const mergeBtn = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(mergeBtn).toBeEnabled();
        const merging = posted(B, "pullRequest.merge");
        await mergeBtn.click();
        const mergedRes = await merging;
        expect(mergedRes.ok()).toBe(true);
        expect(
          dataPullCommands.merge.output.parse(await mergedRes.json()).state,
        ).toBe("merged");

        // Verify final merged value under renamed table & new column name on Original branch
        await B.goto(
          `${origin}/data/workspace/schemas/public/tables/reviewed_input`,
        );
        const grid = B.locator('[data-slot="data-grid"]');
        await expect(
          grid.getByText("full_label", { exact: true }),
        ).toBeVisible();
        await expect(
          grid.getByText("Author-PR", { exact: true }),
        ).toBeVisible();
        await saveShot(B, info, "b2-s4-1-merged-B.png");
      } finally {
        await ctxB.close();
      }
    },
    { readerIsMember: true },
  );
});
