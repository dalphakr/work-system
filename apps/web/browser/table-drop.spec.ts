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

test("DE-07 records a table deletion and preserves its discussion after review", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, origin, author, reader, invoke, db }) => {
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
        const address = { rdb, schema: "public", table: "web_input" };
        const post = await invoke(a, "thread.create", {
          data_channel: address,
          body: "Discussion before table deletion",
        });
        const more = () =>
          A.locator('[data-frame-menu-header] [data-slot="tab-header"]')
            .getByRole("button", { name: "More", exact: true })
            .click();
        const openDelete = async () => {
          await more();
          await A.getByRole("menuitem", {
            name: "Delete table…",
            exact: true,
          }).click();
        };
        await A.goto(original);
        await openDelete();
        const dialog = A.getByRole("dialog", {
          name: "Delete table web_input?",
        });
        await dialog.getByRole("button", { name: "Cancel" }).click();
        expect((await author.list()).changes).toEqual([]);
        await A.getByRole("tab", { name: "Structure", exact: true }).click();
        await openDelete();
        await db.$client.begin(async (tx) => {
          await tx`set local work_system.release='table-drop-fixture'`;
          await tx`set local role ws_sql_writer`;
          await tx`create index protect_web_input on public.web_input(label)`;
        });
        await dialog
          .getByRole("button", { name: "Delete table", exact: true })
          .click();
        await expect(dialog.getByRole("alert")).toHaveText(
          "The complete table definition cannot be retained.",
        );
        expect((await author.list()).changes).toEqual([]);
        await db.$client.begin(async (tx) => {
          await tx`set local work_system.release='table-drop-fixture'`;
          await tx`set local role ws_sql_writer`;
          await tx`drop index public.protect_web_input`;
        });
        const record = posted(A, "local.data.record");
        await dialog
          .getByRole("button", { name: "Delete table", exact: true })
          .click();
        expect((await record).ok()).toBe(true);
        await expect(
          A.getByRole("region", { name: "Deleted values" }).getByText(
            "Existing",
          ),
        ).toBeVisible();
        await author.restart();
        const [{ targetId }] = (await author.list()).changes;
        const originalRows = () =>
          invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          });
        expect((await originalRows()).rows[0].values.label).toBe("Existing");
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
        await reply.fill("Delete web_input");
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
          includeTableDrops: true,
        });
        expect((await page.json()).changes[0]).toMatchObject({
          targetId,
          after: null,
        });
        await expect(
          B.getByRole("region", { name: "Deleted values" }).getByText(
            "Existing",
          ),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await B.screenshot({ path: info.outputPath(`drop-${width}.png`) });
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
        expect(
          (
            await invoke(b, "table.list", { rdb, schema: "public" })
          ).tables.some((t: { name: string }) => t.name === "web_input"),
        ).toBe(false);
        await B.goto(origin + "/#/thread/" + post.id);
        await expect(
          B.getByText("Discussion before table deletion", {
            exact: true,
          }).first(),
        ).toBeVisible();
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ pullId, targetId, threadId: post.id }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
