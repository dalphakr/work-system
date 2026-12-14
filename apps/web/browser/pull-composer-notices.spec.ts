import { expect, type Locator, type Page, test } from "@playwright/test";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

// Window widths whose Tab Area is 1124, 710 and 480 (02 S-01 keeps the window at 800 or wider).
const widths = [
  [1424, 1124],
  [1014, 710],
  [784, 480],
] as const;

test("03 PR-05 pull composer loading, load error and description failure sit in the composer frame", async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  await withMixedFixture(
    async ({ origin, a, author, branch }) => {
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        let pulls: "hang" | "fail" | "pass" = "pass";
        await page.route("**/api/commands/projects.pull.list", (route) => {
          if (pulls === "pass") return route.fallback();
          if (pulls === "hang") return;
          return route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                code: "forbidden",
                message: "You no longer have access to this project.",
              },
            }),
          });
        });
        await page.route(
          "**/api/commands/pullRequest.generateDescription",
          (route) =>
            route.fulfill({
              status: 409,
              contentType: "application/json",
              body: JSON.stringify({
                error: {
                  code: "model_needs_attention",
                  message: "The workspace model needs attention.",
                },
              }),
            }),
        );
        const openFloating = async () => {
          await page
            .getByRole("toolbar", { name: "Floating tabs" })
            .getByRole("button", { name: "New floating tab" })
            .click();
          await page.evaluate((h) => location.assign(h), "#/thread/" + branch);
          const dialog = page.locator(
            '[data-slot="floating-tab-dialog"]:visible',
          );
          await expect(dialog).toHaveCount(1);
          return dialog;
        };
        const openPrTab = async (scope: Page | Locator) => {
          await scope.getByRole("textbox", { name: "Reply..." }).click();
          await scope.getByRole("tab", { name: "PR", exact: true }).click();
        };
        const expectState = async (
          scope: Page | Locator,
          state: "loading" | "load-error" | "generation-error",
        ) => {
          if (state === "loading")
            await expect(
              scope
                .getByRole("status")
                .filter({ hasText: "Loading pull requests…" }),
            ).toBeVisible();
          else if (state === "load-error")
            await expect(
              scope.locator('[data-slot="load-error"]').filter({
                hasText: "Couldn't load pull requests.",
              }),
            ).toBeVisible({ timeout: 30_000 });
          else {
            const notice = scope.locator('[data-slot="composer-notice"]');
            // The first load fails with the server's reason. A reload resumes
            // that request and reads its status, which the server never saw.
            await expect(notice).toContainText(
              /^Couldn't generate a description\. \S/,
            );
            await expect(
              notice.getByRole("button", { name: "Try again" }),
            ).toBeVisible();
          }
        };
        for (const state of [
          "loading",
          "load-error",
          "generation-error",
        ] as const) {
          pulls =
            state === "loading"
              ? "hang"
              : state === "load-error"
                ? "fail"
                : "pass";
          for (const dark of [false, true])
            for (const [window, tab] of widths) {
              await page.setViewportSize({ width: window, height: 900 });
              await page.goto(origin + "/#/thread/" + branch);
              await page.reload();
              await previewDarkTokens(page, dark);
              await openPrTab(page);
              await expectState(page, state);
              await page.waitForTimeout(300);
              await page.screenshot({
                path: info.outputPath(
                  `${state}-${tab}-${dark ? "dark" : "light"}.png`,
                ),
                animations: "disabled",
              });
            }
          await page.setViewportSize({ width: 1424, height: 900 });
          await page.goto(origin + "/#/");
          await page.reload();
          const dialog = await openFloating();
          await openPrTab(dialog);
          await expectState(dialog, state);
          await page.waitForTimeout(300);
          await page.screenshot({
            path: info.outputPath(`${state}-floating-light.png`),
            animations: "disabled",
          });
          await dialog.press("Escape").catch(() => undefined);
        }
      } finally {
        await context.close();
      }
    },
    { seedDeviceRows: false },
  );
});
