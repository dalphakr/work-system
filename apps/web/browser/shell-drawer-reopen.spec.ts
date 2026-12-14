import { expect, test } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { openSession } from "./device-data-session";
import { chooseOpenPlacement } from "./open-placement-menu";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("reopen the explicitly closed PR review Drawer with its Back history", async ({
  browser,
}, info) => {
  test.setTimeout(210_000);
  await withInsertFixture(
    async ({ a, b, author, origin, invoke }) => {
      const title = "Drawer reopen pull request";
      const review = "Review reply to reopen";
      await author.insert("web_input", { label: "Drawer row", note: null });
      const { requestId: pullId } = await author.uploadNewPull(title);
      await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: pullId,
        body: review,
        visibility: "public",
        review: { data_version: 1, verdict: "comment" },
      });
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const page = await openSession(context, origin, a.state.headers);
        await page.goto(`${origin}/#/later`);
        await expect(page).toHaveURL(/#\/later$/);
        await expect(page.locator(".ws-pane:visible")).toBeVisible();
        await page.keyboard.press("Control+Alt+t");
        await expect(page.getByPlaceholder("Search or jump to…")).toBeVisible();
        await page.keyboard.press("Control+Alt+w");
        await page.goto(`${origin}/#/reviews`);

        const home = page.locator('[data-slot="reviews-screen"]:visible');
        const drawer = page.locator('[data-slot="drawer-tab"]:visible');
        const row = home.locator('[data-slot="pull-request-row"]');
        const root = page.locator('[data-slot="root-post"]:visible').filter({
          hasText: review,
        });
        const openReview = async () => {
          await home.getByRole("tab", { name: /Created/ }).click();
          await expect(row).toHaveCount(1);
          await row.getByRole("link").first().click({ button: "right" });
          await chooseOpenPlacement(page, "Drawer");
          await drawer
            .locator("[data-reply-id]")
            .filter({ hasText: review })
            .getByRole("button", { name: "Open thread", exact: true })
            .click();
          await expect(drawer).toHaveCount(1);
          await expect(drawer.locator('[data-slot="root-post"]')).toContainText(
            review,
          );
        };
        for (const [width, dismiss] of [
          [1424, "shortcut"],
          [710, "button"],
          [480, "escape"],
        ] as const) {
          await page.setViewportSize({ width, height: 900 });
          await openReview();
          await page.screenshot({
            path: info.outputPath(`drawer-${width}.png`),
            animations: "disabled",
          });
          const close = drawer.getByRole("button", {
            name: "Close",
            exact: true,
          });
          if (dismiss === "button") await close.click();
          else {
            await close.focus();
            await page.keyboard.press(
              dismiss === "escape" ? "Escape" : "Control+Alt+w",
            );
          }
          await expect(drawer).toHaveCount(0);
          await page.keyboard.press("Control+Alt+Shift+t");
          await expect(root).toBeVisible();
          await expect(drawer).toHaveCount(0);
          await page
            .getByRole("button", {
              name: "Back",
              exact: true,
            })
            .click();
          await expect(page).toHaveURL(new RegExp(`${pullId}$`));
          await page
            .getByRole("button", {
              name: "Forward",
              exact: true,
            })
            .click();
          await expect(root).toBeVisible();
          if (dismiss === "shortcut")
            await page.screenshot({ path: info.outputPath("reopened.png") });
          await page.keyboard.press("Control+Alt+w");
          await expect(home).toBeVisible();
        }
      } finally {
        await context.close();
      }
    },
    { gitAccess: false, readerIsMember: true, liveEvents: true },
  );
});
