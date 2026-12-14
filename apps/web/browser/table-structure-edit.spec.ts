import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

test("DE-07 reviews a table rename and a later column rename under the same target", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke }) => {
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
        const base = `${origin}/data/workspace/schemas/public/tables`;
        const original = `${base}/web_input?branch=FLOW-001`;
        const title = "Review names and column description";
        const description = "Reviewed input description";
        const openColumn = async (column: string) => {
          await A.getByRole("tab", { name: "Structure", exact: true }).click();
          await A.getByRole("button", { name: `${column} actions` }).click();
          await A.getByRole("menuitem", { name: "Edit column…" }).click();
          return A.getByRole("dialog", { name: `Edit column ${column}` });
        };
        await A.goto(original);
        const comment = await openColumn("label");
        await comment
          .getByRole("textbox", { name: /^Description/ })
          .fill(description);
        const recordingComment = posted(A, "local.data.record");
        await comment
          .getByRole("button", { name: "Save", exact: true })
          .click();
        expect((await recordingComment).status()).toBe(200);
        await expect(comment).toHaveCount(0);
        await A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
          .getByRole("button", { name: "More", exact: true })
          .click();
        await A.getByRole("menuitem", { name: "Rename table…" }).click();
        const rename = A.getByRole("dialog", {
          name: "Rename table",
          exact: true,
        });
        await rename
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("reviewed_input");
        const calculatingTable = posted(A, "table.rename");
        const recordingTable = posted(A, "local.data.record");
        await rename
          .getByRole("button", { name: "Rename", exact: true })
          .click();
        const tableCalculation = await calculatingTable;
        expect(tableCalculation.ok()).toBe(true);
        expect(tableCalculation.request().postDataJSON()).toMatchObject({
          table: "web_input",
          newName: "reviewed_input",
          includeTargetId: true,
        });
        expect((await recordingTable).ok()).toBe(true);
        const { changes } = await author.list();
        const targetId = changes[0].targetId;
        expect(changes.map((change) => change.targetId)).toEqual([
          targetId,
          targetId,
        ]);

        const upload = async (table: string, first: boolean) => {
          await A.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
          await A.getByRole("button", {
            name: "Open issue",
            exact: true,
          }).click();
          const reply = A.getByRole("textbox", { name: "Reply..." });
          await reply.click();
          await A.getByRole("tab", { name: "PR", exact: true }).click();
          await expect(
            A.getByRole("checkbox", { name: `Include ${table}`, exact: true }),
          ).toBeChecked();
          if (first) {
            await reply.fill(title);
            await A.getByRole("tab", {
              name: "Ready for review",
              exact: true,
            }).click();
          }
          const uploading = posted(A, "local.data.upload");
          await A.getByRole("button", { name: "Send", exact: true }).click();
          const response = await uploading;
          expect(response.ok()).toBe(true);
          expect(response.request().postDataJSON()).toMatchObject({
            targetIds: [targetId],
          });
          return dataUploadReceipt.parse(await response.json());
        };
        const v1 = await upload("web_input", true);
        expect(v1.dataVersion).toBe(1);
        const pullId = v1.requestId;
        const openPull = async (table: string) => {
          await B.goto(`${origin}/#/pull-request/${pullId}`);
          const loading = posted(B, "dataDiff.get");
          await B.getByRole("button", { name: table, exact: true }).click();
          const response = await loading;
          expect(response.request().postDataJSON()).toMatchObject({
            includeRenames: true,
            includeColumnEdits: true,
          });
          return dataPullCommands.diff.output.parse(await response.json());
        };
        const approve = async (version: number) => {
          const approving = posted(B, "thread.create");
          await B.getByRole("button", { name: "Approve", exact: true }).click();
          const response = await approving;
          expect(response.ok()).toBe(true);
          expect(response.request().postDataJSON()).toMatchObject({
            review: { verdict: "approve", data_version: version },
          });
        };
        const first = await openPull("web_input");
        expect(first.changes).toHaveLength(2);
        await expect(
          B.locator('[data-slot="data-structure-diff"]').getByText(
            description,
            { exact: true },
          ),
        ).toBeVisible();
        await approve(1);
        await author.restart();
        await A.goto(original);
        const column = await openColumn("label");
        await column
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("reviewed_label");
        const calculatingColumn = posted(A, "table.alter");
        const recordingColumn = posted(A, "local.data.record");
        await column.getByRole("button", { name: "Save", exact: true }).click();
        const columnCalculation = await calculatingColumn;
        expect(columnCalculation.ok()).toBe(true);
        expect(columnCalculation.request().postDataJSON()).toMatchObject({
          table: "reviewed_input",
          column: "label",
          newName: "reviewed_label",
          includeTargetId: true,
        });
        const recorded = await recordingColumn;
        expect(recorded.ok()).toBe(true);
        expect(recorded.request().postDataJSON()).toMatchObject({
          changes: [{ targetId }],
        });
        const v2 = await upload("reviewed_input", false);
        expect(v2.dataVersion).toBe(2);
        // Force the real main frame to remount its version-specific review controls.
        await B.goto(origin);
        const second = await openPull("web_input");
        expect(second.changes.map((change) => change.targetId)).toEqual([
          targetId,
          targetId,
          targetId,
        ]);
        const diff = B.locator('[data-slot="data-structure-diff"]');
        const merge = B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        });
        await expect(merge).toBeDisabled();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          for (const value of [
            "web_input",
            "reviewed_input",
            "label",
            "reviewed_label",
            description,
          ])
            await expect(diff.getByText(value, { exact: true })).toBeVisible();
          await B.screenshot({
            path: info.outputPath(`renames-v2-${width}.png`),
          });
        }
        const describe = (table: string) =>
          invoke(b, "table.describe", { rdb, schema: "public", table });
        expect((await describe("web_input")).columns).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "label", description: null }),
          ]),
        );
        await approve(2);
        await expect(merge).toBeEnabled();
        const merging = posted(B, "pullRequest.merge");
        await merge.click();
        const merged = await merging;
        expect(merged.ok()).toBe(true);
        expect(merged.request().postDataJSON()).toMatchObject({
          expectedDataVersion: 2,
        });
        const { applyId } = dataPullCommands.merge.output.parse(
          await merged.json(),
        );
        expect((await describe("reviewed_input")).columns).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "reviewed_label", description }),
          ]),
        );
        const reading = posted(B, "dataHistory.list");
        await B.goto(`${base}/reviewed_input/history`);
        const { items } = dataHistoryCommands.list.output.parse(
          await (await reading).json(),
        );
        const entry = items.find((item) => item.id === applyId);
        expect(entry?.changes.map((change) => change.targetId)).toEqual([
          targetId,
          targetId,
        ]);
        const originalHistory = dataHistoryCommands.list.output.parse(
          await invoke(b, "dataHistory.list", {
            rdb,
            schema: "public",
            table: "web_input",
          }),
        );
        expect(
          originalHistory.items.find((item) => item.id === applyId)?.changes,
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              targetId,
              after: expect.objectContaining({ description }),
            }),
          ]),
        );
        const history = B.locator('[data-slot="data-history-item"]');
        await history
          .getByRole("button", { name: "Toggle diff", exact: true })
          .first()
          .click();
        await expect(
          history
            .locator('[data-slot="data-structure-diff"]')
            .getByText("reviewed_label", { exact: true }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("renames-history.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              pullId,
              targetId,
              applyId,
              versions: [v1.dataVersion, v2.dataVersion],
              entry,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
