import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { postId } from "../../local/src/post-id.ts";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

type NetworkRecord = {
  actor: "A" | "B";
  command: string;
  schema?: unknown;
  table?: unknown;
  branch?: unknown;
  status: number;
};

async function postCommand(
  origin: string,
  headers: Headers,
  command: string,
  input: Record<string, unknown>,
) {
  const reqHeaders = new Headers(headers);
  reqHeaders.set("Content-Type", "application/json");
  const res = await fetch(`${origin}/api/commands/${command}`, {
    method: "POST",
    headers: reqHeaders,
    body: JSON.stringify(input),
  });
  const text = await res.text();
  if (res.status !== 200) {
    throw new Error(`${command} failed (${res.status}): ${text}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function postLocal(
  origin: string,
  discovery: { baseUrl: string; token: string },
  command: string,
  payload: Record<string, unknown>,
) {
  const res = await fetch(`${discovery.baseUrl}/api/commands/${command}`, {
    method: "POST",
    headers: {
      Origin: origin,
      Authorization: `Bearer ${discovery.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (res.status !== 200) {
    throw new Error(`${command} failed (${res.status}): ${text}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

function posted(page: Page, name: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/api/commands/${name}`),
  );
}

function cellByPk(page: Page, pkCol: string, pkVal: string, column: string) {
  return page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator(`[data-slot="data-cell"][data-column="${pkCol}"]`)
        .getByText(pkVal, { exact: true }),
    })
    .locator(`[data-slot="data-cell"][data-column="${column}"]`);
}

test("final local integration: table+PK rename + commented row edit + non-joined B direct URL + unuploaded isolation + refetch + late old-address isolation + merge + History", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  const qaDir = process.env.QA_EVIDENCE_DIR;
  const shotsDir = qaDir
    ? join(qaDir, "screenshots")
    : info.outputPath("shots");
  await mkdir(shotsDir, { recursive: true });
  const shot = async (page: Page, filename: string) => {
    await page.screenshot({ path: join(shotsDir, filename) });
  };

  const receipt: Record<string, unknown> = {};
  const observed: NetworkRecord[] = [];

  await withInsertFixture(
    async ({ a, b, db, rdb, branch, origin, author, reader, invoke }) => {
      // 1. Install global DDL tracking fence via real product path
      const { trackOriginalTables } = await import(
        "../../../packages/db/src/original-row-edits.ts"
      );
      const pass = await trackOriginalTables(db.$client);
      expect(pass.fence).not.toBe("unavailable");

      const recordOnBranch = async (
        targetBranch: string,
        changes: unknown[],
      ) => {
        const snap = await author.list(targetBranch);
        await postLocal(origin, author.discovery, "local.data.record", {
          rdb,
          branch: targetBranch,
          expectedMemberId: a.id,
          expectedWorkspaceId: rdb,
          requestId: postId(),
          baseHash: snap.hash,
          changes,
        });
      };

      // Create rev_items via real product path (table.create + row.insert + data.apply)
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
      const tc = await invoke(a, "table.create", {
        rdb,
        branch: "original",
        schema: "public",
        table: "rev_items",
        columns: [
          { name: "id", type: "integer", primaryKey: true, nullable: false },
          { name: "label", type: "text", nullable: false },
          { name: "note", type: "text", nullable: true },
        ],
        local_changes: [],
      });
      await recordOnBranch("original", tc.changes);
      const origSnap = await author.list("original");
      const tblChange = origSnap.changes.find(
        (c) =>
          c.op === "structure" &&
          "tableName" in c &&
          c.tableName === "rev_items",
      );
      expect(tblChange).toBeTruthy();
      if (!tblChange) throw new Error("Missing created table change");
      const createdTable = {
        id: tblChange.id,
        version: tblChange.version,
        targetId: tblChange.targetId,
      };
      for (const values of [
        { id: "1", label: "Alpha", note: "n1" },
        { id: "2", label: "Beta", note: "n2" },
      ]) {
        const ins = await postCommand(origin, a.state.headers, "row.insert", {
          rdb,
          branch: "original",
          schema: "public",
          table: "rev_items",
          createdTable,
          values,
          local_changes: (await author.list("original")).changes,
        });
        await recordOnBranch("original", ins.changes as unknown[]);
      }
      const seedBatch = (await author.list("original")).changes.filter(
        (c) => c.targetId === tblChange.targetId,
      );
      const applied = await postCommand(origin, a.state.headers, "data.apply", {
        rdb,
        requestId: postId(),
        dataChanges: seedBatch,
      });
      expect(applied.state).toBe("applied");
      await invoke(a, "rdb.update", { rdbId: rdb, require_review: true });

      const desc = await postCommand(
        origin,
        a.state.headers,
        "table.describe",
        {
          rdb,
          schema: "public",
          table: "rev_items",
        },
      );
      expect(desc.row_editing).toBe("supported");

      // Seed 1 existing row comment on row #1 (row #2 has 0 comments)
      const origRows = await invoke(a, "table.rows", {
        rdb,
        schema: "public",
        table: "rev_items",
        sort: { column: "id", direction: "asc" },
      });
      const seedCommentText = "Existing row comment on rev_items #1";
      const seedComment = await invoke(a, "thread.create", {
        id: postId(),
        data_channel: { rdb, schema: "public", table: "rev_items" },
        row_anchor: origRows.rows[0].row_anchor,
        body: seedCommentText,
      });

      // 2. Member A stages table rename (rev_items -> rev_items_v2) + PK rename (id -> item_id)
      const tRen = await postCommand(origin, a.state.headers, "table.rename", {
        rdb,
        branch,
        schema: "public",
        table: "rev_items",
        newName: "rev_items_v2",
        local_changes: [],
        includeTargetId: true,
      });
      await recordOnBranch(branch, tRen.changes as unknown[]);

      const pkRen = await postCommand(origin, a.state.headers, "table.alter", {
        rdb,
        branch,
        schema: "public",
        table: "rev_items_v2",
        column: "id",
        newName: "item_id",
        local_changes: (await author.list(branch)).changes,
        includeTargetId: true,
      });
      await recordOnBranch(branch, pkRen.changes as unknown[]);

      const track = (page: Page, actor: "A" | "B") => {
        page.on("response", (response) => {
          const req = response.request();
          if (req.method() !== "POST") return;
          const match = response
            .url()
            .match(
              /\/api\/commands\/(table\.rows|table\.describe|dataDiff\.get|projects\.pull\.list)$/,
            );
          if (!match) return;
          const body = req.postDataJSON() as Record<string, unknown> | null;
          observed.push({
            actor,
            command: match[1],
            schema: body?.schema,
            table: body?.table,
            branch: body?.branch,
            status: response.status(),
          });
        });
      };

      const openDrawerAndJump = async (page: Page) => {
        const rowButtons = page
          .locator('[data-slot="data-grid"]')
          .getByRole("button", { name: /^1 threads? on this row$/i });
        await expect(rowButtons.first()).toBeVisible();
        const rowButtonCount = await rowButtons.count();
        expect(rowButtonCount).toBe(1);
        await rowButtons.first().click();
        await expect(page.getByText(seedCommentText)).toBeVisible();
        expect(await page.getByText(/Row deleted/i).isVisible()).toBe(false);
        const rowLabelBtn = page
          .locator('[data-slot="row-thread-label"]')
          .getByRole("button")
          .first();
        await expect(rowLabelBtn).toBeVisible();
        const rowLabelText = (await rowLabelBtn.textContent())?.trim() ?? "";
        await rowLabelBtn.click();
        return { rowButtonCount, rowLabelText };
      };

      const tableUrl = (table: string, issueBranch?: string) =>
        `${origin}/data/workspace/schemas/public/tables/${table}${
          issueBranch ? `?branch=${issueBranch}` : ""
        }`;

      const ctxA = await browser.newContext();
      const ctxB = await browser.newContext();
      try {
        const pageA = await openSession(
          ctxA,
          origin,
          a.state.headers,
          author.discovery,
        );
        const pageB = await openSession(
          ctxB,
          origin,
          b.state.headers,
          reader.discovery,
        );
        track(pageA, "A");
        track(pageB, "B");
        await pageA.setViewportSize({ width: 1424, height: 860 });
        await pageB.setViewportSize({ width: 1424, height: 860 });

        // ---- Check 1: Member A local device -> real browser inline edit on renamed table + PK ----
        await pageA.goto(tableUrl("rev_items_v2", "FLOW-001"));
        await expect(
          pageA.getByText("item_id", { exact: true }).first(),
        ).toBeVisible();
        await expect(pageA.getByText("Alpha", { exact: true })).toBeVisible();

        const labelCell = cellByPk(pageA, "item_id", "1", "label");
        const beginReq = posted(pageA, "row.beginEdit");
        await labelCell.dblclick();
        expect((await beginReq).status()).toBe(200);
        const editor = labelCell.getByRole("textbox");
        await expect(editor).toBeVisible();
        await editor.fill("Alpha-edited");
        const updReq = posted(pageA, "row.update");
        const recReq = posted(pageA, "local.data.record");
        await editor.press("Enter");
        expect((await updReq).status()).toBe(200);
        expect((await recReq).status()).toBe(200);
        await expect(cellByPk(pageA, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );

        const localADrawer = await openDrawerAndJump(pageA);
        await shot(pageA, "01-A-local-1424-light.png");
        await previewDarkTokens(pageA, true);
        await pageA.waitForTimeout(150);
        await shot(pageA, "02-A-local-1424-dark.png");
        await previewDarkTokens(pageA, false);
        receipt.localA = {
          inlineEditSucceeded: true,
          ...localADrawer,
        };

        // ---- Upload PR v1 (table rename + PK rename + row #1 edit) ----
        const staged = await author.list(branch);
        const uploadedRaw = await postLocal(
          origin,
          author.discovery,
          "local.data.upload",
          {
            rdb,
            branch,
            expectedMemberId: a.id,
            expectedWorkspaceId: rdb,
            baseHash: staged.hash,
            targetIds: [...new Set(staged.changes.map((c) => c.targetId))],
            destination: "create_pull_request",
            body: "Table rename + PK rename + commented row #1 edit",
            draft: false,
          },
        );
        const prV1 = dataUploadReceipt.parse(uploadedRaw);
        expect(prV1.dataVersion).toBe(1);

        // Stage an UNUPLOADED local row on A's device -> visible to A, invisible to B!
        const localOnly = await postCommand(
          origin,
          a.state.headers,
          "row.insert",
          {
            rdb,
            branch,
            schema: "public",
            table: "rev_items_v2",
            values: { item_id: "3", label: "A-local-only", note: "secret" },
            local_changes: [],
          },
        );
        await recordOnBranch(branch, localOnly.changes as unknown[]);
        await pageA.goto(tableUrl("rev_items_v2", "FLOW-001"));
        await expect(cellByPk(pageA, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await expect(cellByPk(pageA, "item_id", "3", "label")).toHaveText(
          "A-local-only",
        );

        // ---- Check 2: Non-joined B opens NEW URL directly ----
        const obsStartBDirect = observed.length;
        await pageB.goto(tableUrl("rev_items_v2", "FLOW-001"));
        await expect(
          pageB.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await expect(
          pageB.getByText("item_id", { exact: true }).first(),
        ).toBeVisible();
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await expect(cellByPk(pageB, "item_id", "2", "label")).toHaveText(
          "Beta",
        );
        // Non-joined public PR reader sees Join database bar and NEVER sees A's unuploaded value
        await expect(
          pageB.getByRole("button", { name: "Join database" }),
        ).toBeVisible();
        await expect(pageB.getByText("A-local-only")).toHaveCount(0);

        const directBCalls = observed
          .slice(obsStartBDirect)
          .filter((r) => r.actor === "B" && r.command === "table.rows");
        expect(directBCalls.length).toBeGreaterThan(0);
        expect(directBCalls.every((r) => r.table === "rev_items_v2")).toBe(
          true,
        );
        expect(directBCalls.every((r) => r.status === 200)).toBe(true);

        const prBDrawer = await openDrawerAndJump(pageB);
        await shot(pageB, "03-B-pr-direct-1424-light.png");
        await pageB.setViewportSize({ width: 710, height: 860 });
        await previewDarkTokens(pageB, true);
        await pageB.waitForTimeout(150);
        await shot(pageB, "04-B-pr-direct-710-dark.png");
        await previewDarkTokens(pageB, false);
        await pageB.setViewportSize({ width: 1424, height: 860 });

        // Close drawer before refetch & late-response tests
        const closeDrawerB1 = pageB
          .getByRole("button", { name: /close/i })
          .last();
        if (await closeDrawerB1.isVisible().catch(() => false)) {
          await closeDrawerB1.click();
          await pageB.waitForTimeout(150);
        }

        receipt.directB = {
          nonJoinedBarVisible: true,
          aUnuploadedHidden: true,
          tableRowsCalls: directBCalls,
          ...prBDrawer,
        };

        // ---- Check 3: Late old-address response isolation on B ----
        // Navigate B to old original URL while holding its table.rows response in flight,
        // then immediately navigate to new PR URL rev_items_v2?branch=FLOW-001.
        // Release the late old-address response AFTER rev_items_v2 renders real data.
        let releaseLateOldRows: (() => void) | undefined;
        let oldRowsHeld = false;
        const lateOldRowsStarted = new Promise<void>((resolve) => {
          void pageB.route("**/api/commands/table.rows", async (route) => {
            const req = route.request();
            const body = req.postDataJSON() as Record<string, unknown> | null;
            if (body?.table === "rev_items" && !oldRowsHeld) {
              oldRowsHeld = true;
              resolve();
              await new Promise<void>((done) => {
                releaseLateOldRows = done;
              });
              await route.fulfill({
                status: 404,
                contentType: "application/json",
                body: JSON.stringify({
                  error: { code: "not_found", message: "Table not found." },
                }),
              });
              return;
            }
            await route.continue();
          });
        });

        await pageB.goto(tableUrl("rev_items"));
        await lateOldRowsStarted;
        await pageB.goto(tableUrl("rev_items_v2", "FLOW-001"));
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );

        // Release late 404 response for old address rev_items now!
        releaseLateOldRows?.();
        await pageB.waitForTimeout(400);
        await pageB.unroute("**/api/commands/table.rows");

        // Fresh real data on rev_items_v2 MUST remain intact (not clobbered by late old-address 404)
        await expect(
          pageB.getByText("This page doesn't exist or you don't have access."),
        ).toHaveCount(0);
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await expect(pageB.getByText("A-local-only")).toHaveCount(0);

        // ---- Check 4: B real-time refetch on PR v2 (A's unuploaded row stays hidden) ----
        const v2Insert = await postCommand(
          origin,
          a.state.headers,
          "row.insert",
          {
            rdb,
            branch,
            schema: "public",
            table: "rev_items_v2",
            values: { item_id: "4", label: "PR-v2-row", note: "v2" },
            local_changes: [],
          },
        );
        const rawV2 = (v2Insert.changes as Record<string, unknown>[])[0];
        const { branch: _b, primaryKey, ...v2Rest } = rawV2;
        const v2After = v2Rest.after as Record<string, unknown>;
        const addedPr = await postCommand(
          origin,
          a.state.headers,
          "pullRequest.addDataChanges",
          {
            requestId: postId(),
            pullRequestId: prV1.requestId,
            expectedDataVersion: prV1.dataVersion,
            dataChanges: [
              {
                ...v2Rest,
                ...(Array.isArray(primaryKey) && {
                  primaryKey: Object.fromEntries(
                    primaryKey.map((n: string) => [n, v2After[n]]),
                  ),
                }),
                targetKind: "table",
                id: postId(),
                targetId: staged.changes[0].targetId,
                seq: 100,
                version: 1,
                recordedBy: a.id,
                recordedAgent: null,
                recordedAt: new Date().toISOString(),
              },
            ],
          },
        );
        expect(addedPr.dataVersion).toBe(2);

        // B's open tab automatically refetches PR v2!
        await expect(cellByPk(pageB, "item_id", "4", "label")).toHaveText(
          "PR-v2-row",
          { timeout: 15_000 },
        );
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await expect(pageB.getByText("A-local-only")).toHaveCount(0);
        await shot(pageB, "05-B-pr-refetch-v2-1424-light.png");

        receipt.refetchAndLateIsolation = {
          lateOldAddressHeldAndReleased: oldRowsHeld,
          revItemsV2PreservedAfterLate404: true,
          prV2RowRefetched: true,
          aUnuploadedStillHidden: true,
        };

        // ---- Check 5: PR Diff, checkData, B joins/approves/merges, History, Post-merge Original ----
        const diff = await invoke(b, "dataDiff.get", {
          pullRequestId: prV1.requestId,
          rdb,
          schema: "public",
          table: "rev_items_v2",
          includeRenames: true,
          includeConflicts: true,
        });
        expect(diff.conflicts).toHaveLength(0);

        await invoke(b, "rdb.join", { rdbId: rdb });
        const checkData = await postCommand(
          origin,
          b.state.headers,
          "pullRequest.checkData",
          { pullRequestId: prV1.requestId },
        );
        expect(
          (checkData.mergeBlock as { code?: string } | null)?.code,
        ).not.toBe("conflicts");

        await invoke(b, "thread.create", {
          id: postId(),
          parentThreadId: prV1.requestId,
          body: "Approved v2",
          review: { data_version: 2, verdict: "approve" },
        });
        let mergeRes: { applyId: string; state: string } | undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            mergeRes = await invoke(b, "pullRequest.merge", {
              pullRequestId: prV1.requestId,
              expectedDataVersion: 2,
            });
            break;
          } catch (error) {
            if (attempt === 4) throw error;
            await pageB.waitForTimeout(400);
          }
        }
        expect(mergeRes?.state).toBe("merged");

        const hist = await postCommand(
          origin,
          b.state.headers,
          "dataHistory.get",
          { rdb, id: mergeRes?.applyId },
        );
        const histChanges = hist.changes as Record<string, unknown>[];
        expect(
          histChanges.some(
            (c) =>
              c.op === "update" &&
              c.tableName === "rev_items_v2" &&
              (c.after as Record<string, { text?: string }>)?.label?.text ===
                "Alpha-edited",
          ),
        ).toBe(true);

        // Post-merge Original on B at /tables/rev_items_v2
        await pageB.goto(tableUrl("rev_items_v2"));
        await expect(
          pageB.getByText("item_id", { exact: true }).first(),
        ).toBeVisible();
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await expect(cellByPk(pageB, "item_id", "4", "label")).toHaveText(
          "PR-v2-row",
        );
        await expect(pageB.getByText("A-local-only")).toHaveCount(0);

        const mergedBDrawer = await openDrawerAndJump(pageB);
        await shot(pageB, "06-B-merged-1424-light.png");
        await previewDarkTokens(pageB, true);
        await pageB.waitForTimeout(150);
        await shot(pageB, "07-B-merged-1424-dark.png");
        await previewDarkTokens(pageB, false);

        // 710 & 480 responsive captures on merged Original
        await pageB.setViewportSize({ width: 710, height: 860 });
        await pageB.waitForTimeout(200);
        await expect(pageB.getByText(seedCommentText)).toBeVisible();
        await shot(pageB, "08b-B-merged-710-light-drawer.png");
        const closeDrawerB2 = pageB
          .getByRole("button", { name: /close/i })
          .last();
        if (await closeDrawerB2.isVisible().catch(() => false)) {
          await closeDrawerB2.click();
          await pageB.waitForTimeout(150);
        }
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await shot(pageB, "08-B-merged-710-light-table.png");

        await pageB.setViewportSize({ width: 480, height: 860 });
        await previewDarkTokens(pageB, true);
        await pageB.waitForTimeout(200);
        await expect(cellByPk(pageB, "item_id", "1", "label")).toHaveText(
          "Alpha-edited",
        );
        await shot(pageB, "09-B-merged-480-dark-table.png");
        await openDrawerAndJump(pageB);
        await shot(pageB, "09b-B-merged-480-dark-drawer.png");
        await previewDarkTokens(pageB, false);

        // Verify original threadId and migrated channel via API
        const chan = await postCommand(
          origin,
          b.state.headers,
          "dataChannel.get",
          { rdb, schema: "public", table: "rev_items_v2" },
        );
        expect(chan.channelId).toBe(seedComment.channelId);
        const threadsAfter = await postCommand(
          origin,
          b.state.headers,
          "thread.listInChannel",
          { channelId: seedComment.channelId },
        );
        const list = threadsAfter.threads as {
          id: string;
          row_deleted?: boolean;
          row_anchor?: unknown;
        }[];
        expect(list.map((t) => t.id)).toEqual([seedComment.id]);
        expect(list[0].row_deleted).toBe(false);
        expect(list[0].row_anchor).toEqual({
          columns: [{ name: "item_id", type: "int4" }],
          values: ["1"],
        });

        receipt.mergedB = {
          seedThreadId: seedComment.id,
          channelId: chan.channelId,
          applyId: mergeRes?.applyId,
          rowAnchorAfterMerge: list[0].row_anchor,
          ...mergedBDrawer,
        };
      } finally {
        await ctxA.close();
        await ctxB.close();
      }
    },
    { readerIsMember: false, liveEvents: true },
  );

  receipt.totalObservedCalls = observed.length;
  receipt.observedErrors = observed.filter((r) => r.status >= 400);
  const receiptPath = qaDir
    ? join(qaDir, "browser-receipt.json")
    : info.outputPath("browser-receipt.json");
  await writeFile(receiptPath, JSON.stringify(receipt, null, 2));
});
