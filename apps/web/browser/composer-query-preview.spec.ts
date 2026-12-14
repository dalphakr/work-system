import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const draft = [
  "Draft labels",
  "",
  "```sql draft_labels",
  "select label from public.web_input order by id",
  "```",
].join("\n");

test("01 I-19, 08 EV-09 the composer previews a named query before it is sent", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, origin, invoke }) => {
      const lounge = await invoke(a, "channel.create", { name: "lounge" });
      await invoke(b, "channel.join", { channelId: lounge.id });
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const page = await openSession(context, origin, b.state.headers);
        await page.goto(`${origin}/#/channel/${lounge.id}`);
        const composer = page.locator('[data-slot="composer"]').first();
        const editor = composer.locator('[contenteditable="true"]').first();
        await editor.click();
        const answered = page.waitForResponse((response) => {
          if (!response.url().endsWith("/api/commands/docQuery.run"))
            return false;
          const input = runDocQuery.input.parse(
            response.request().postDataJSON(),
          );
          return input.source.kind === "draft";
        });
        await editor.evaluate((element, text) => {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          element.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: data,
              bubbles: true,
              cancelable: true,
            }),
          );
        }, draft);
        const response = await answered;
        expect(response.status()).toBe(200);
        const input = runDocQuery.input.parse(
          response.request().postDataJSON(),
        );
        expect(input.source).toMatchObject({
          kind: "draft",
          channelId: lounge.id,
        });
        const result = runDocQuery.output.parse(await response.json());
        expect(result.branch).toBe("original");
        expect(result.rows).toEqual([["Existing"]]);

        const header = composer.getByRole("button", { name: /draft_labels/ });
        await expect(header).toContainText("1 row");
        const preview = composer.locator('[data-slot="query-block"]');
        await expect(header).toHaveAttribute("aria-expanded", "true");
        await expect(preview.getByRole("cell")).toHaveText(["Existing"]);
        await expect(preview).not.toContainText("select label from");
        const code = composer.locator('[contenteditable="true"] pre code');
        await expect(code).toHaveCount(1);
        await expect(code).toHaveCSS("font-size", "14px");
        await expect(code).toHaveCSS("line-height", "20px");
        await header.click();
        await expect(preview.getByRole("cell")).toHaveCount(0);
        await header.click();
        await expect(preview.getByRole("cell")).toHaveText(["Existing"]);
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await page.screenshot({
            path: info.outputPath(`composer-query-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1424, height: 900 });

        // ⌘Enter in the SQL block sends the post as written (01 I-11, I-19).
        // Only the editor holds the SQL source.
        await composer
          .locator('[contenteditable="true"] pre code')
          .first()
          .click();
        await page.keyboard.press("ControlOrMeta+Enter");
        await expect
          .poll(async () =>
            (
              await invoke(b, "thread.listInChannel", { channelId: lounge.id })
            ).threads.map((thread) => thread.body),
          )
          .toEqual([draft]);
        const [post] = (
          await invoke(b, "thread.listInChannel", { channelId: lounge.id })
        ).threads;

        // The row being edited previews the query where its thread is, and
        // ⌘Enter in the SQL block saves the edit (01 I-16).
        const row = page
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "Draft labels" });
        const edited = page.waitForResponse((response) => {
          if (!response.url().endsWith("/api/commands/docQuery.run"))
            return false;
          const input = runDocQuery.input.parse(
            response.request().postDataJSON(),
          );
          return input.source.kind === "draft" && !!input.source.threadId;
        });
        await row.click({ button: "right" });
        await page.getByRole("menuitem", { name: /^Edit\b/ }).click();
        const editRow = row.locator('[data-slot="thread-edit"]');
        expect((await edited).status()).toBe(200);
        await expect(
          editRow.getByRole("button", { name: /draft_labels/ }),
        ).toContainText("1 row");
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await page.screenshot({
            path: info.outputPath(`edit-query-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1424, height: 900 });
        const saved = page.waitForResponse((response) =>
          response.url().endsWith("/api/commands/thread.update"),
        );
        await editRow
          .locator('[contenteditable="true"] pre code')
          .first()
          .click();
        await page.keyboard.press("ControlOrMeta+Enter");
        expect((await saved).status()).toBe(200);
        await expect(editRow).toBeHidden();
        expect(post?.body).toBe(draft);
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true },
  );
});
