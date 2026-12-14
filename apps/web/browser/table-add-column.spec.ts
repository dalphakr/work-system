import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

import { dataUploadReceipt } from "@work-system/protocol/data-pulls";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, command: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/" + command) &&
      response.request().method() === "POST",
  );
}

test("DE-07 adds a column and applies its reviewed default to an existing row", async ({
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
        await A.goto(original);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        const add = A.getByRole("button", { name: "Add column", exact: true });
        await add.click();
        const dialog = A.getByRole("dialog", {
          name: "Add column",
          exact: true,
        });
        await expect(dialog.getByLabel(/Description/)).toHaveCount(0);
        await dialog.getByLabel("Name", { exact: true }).fill("segment");
        await dialog.getByLabel(/Default/).fill("'smb'");
        await dialog
          .getByRole("button", { name: "Nullable", exact: true })
          .click();
        const calc = posted(A, "table.alter"),
          record = posted(A, "local.data.record");
        await dialog.getByRole("button", { name: "Add", exact: true }).click();
        const preview = await calc;
        expect(preview.ok()).toBe(true);
        expect(preview.request().postDataJSON()).toMatchObject({
          includeTargetId: true,
          addColumn: {
            name: "segment",
            nullable: false,
            defaultValue: "'smb'",
          },
        });
        expect((await record).ok()).toBe(true);
        await expect(dialog).toHaveCount(0);
        await expect(A.getByText("segment", { exact: true })).toBeVisible();
        await add.click();
        await dialog.getByLabel("Name", { exact: true }).fill("optional_note");
        const recordNullable = posted(A, "local.data.record");
        await dialog.getByRole("button", { name: "Add", exact: true }).click();
        expect((await recordNullable).ok()).toBe(true);
        await expect(dialog).toHaveCount(0);
        await author.restart();
        const [{ targetId }] = (await author.list()).changes;
        const originalRows = () =>
          invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          });
        expect((await originalRows()).rows[0].values).not.toHaveProperty(
          "segment",
        );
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
        await reply.fill("Add a customer segment");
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
        const fetching = posted(B, "dataDiff.get");
        await B.getByRole("button", { name: "web_input", exact: true }).click();
        const page = await fetching;
        expect(page.request().postDataJSON()).toMatchObject({
          includeColumnAdds: true,
        });
        expect((await page.json()).changes[0]).toMatchObject({
          targetId,
          before: { column: null },
          after: { column: { name: "segment", nullable: false } },
        });
        const diff = B.locator('[data-slot="data-structure-diff"]');
        await expect(diff.getByText("segment", { exact: true })).toBeVisible();
        await expect(diff.getByText("optional_note", { exact: true })).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({ path: info.outputPath(`column-${width}.png`) });
        }
        const approving = posted(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approving).ok()).toBe(true);
        const merging = posted(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        const merged = await merging;
        expect(merged.ok()).toBe(true);
        const described = await invoke(b, "table.describe", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(described.columns).toContainEqual(
          expect.objectContaining({ name: "segment", nullable: false }),
        );
        const originalAfter = await originalRows();
        expect(originalAfter.rows[0].values).toMatchObject({
          label: "Existing",
          segment: "smb",
          optional_note: null,
        });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ pullId, targetId, originalAfter }, null, 2),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
