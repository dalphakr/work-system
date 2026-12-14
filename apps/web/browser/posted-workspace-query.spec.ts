import { expect, test } from "@playwright/test";
import { runDocQuery } from "@work-system/protocol/doc-query";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const sql = "select label from public.web_input order by id";
const body = [
  "Workspace channel query",
  "",
  "```sql lounge_labels",
  sql,
  "```",
  "",
  "```sql lounge_shared",
  'select * from {{ "/queries/active" }} as active',
  "```",
].join("\n");

test("EV-04/05 a post outside a project queries Original and rejects shared queries", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, origin, invoke }) => {
      const lounge = await invoke(a, "channel.create", { name: "lounge" });
      await invoke(b, "channel.join", { channelId: lounge.id });
      const post = await invoke(a, "thread.create", {
        channelId: lounge.id,
        body,
      });
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const page = await openSession(context, origin, b.state.headers);
        const answered = page.waitForResponse((response) => {
          if (!response.url().endsWith("/api/commands/docQuery.run"))
            return false;
          const input = runDocQuery.input.parse(
            response.request().postDataJSON(),
          );
          return input.block === "lounge_labels";
        });
        await page.goto(`${origin}/#/thread/${post.id}`);
        const response = await answered;
        expect(response.status()).toBe(200);
        const result = runDocQuery.output.parse(await response.json());
        expect(result.branch).toBe("original");
        expect(result.rows).toEqual([["Existing"]]);

        const root = page.locator(`[data-conversation-thread="${post.id}"]`);
        const header = root.getByRole("button", { name: /lounge_labels/ });
        await expect(header).toContainText("1 row");
        await header.click();
        await expect(
          root.locator('[data-slot="query-block"]').getByRole("cell"),
        ).toHaveText(["Existing"]);
        await expect(
          root.getByText("Shared queries are available in project channels."),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 900 });
          await page.screenshot({
            path: info.outputPath(`workspace-query-${width}.png`),
          });
        }
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true },
  );
});
