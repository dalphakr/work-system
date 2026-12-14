import { expect, type Locator, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

function layout(screen: Locator) {
  return screen.evaluate((frame) => {
    function box(el: Element | null) {
      if (!el) return null;
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }
    const body = frame.querySelector('[data-slot="thread-screen-body"]');
    return {
      body: box(body),
      comment: box(body?.querySelector('[data-slot="data-diff"]') ?? null),
      scrollTop: body?.scrollTop,
      composer: box(frame.querySelector('[data-slot="composer"]')),
    };
  });
}

test("mixed PR review actions receive pointer and keyboard input above pending Diff comments", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, b, author, reader, branch, origin, excludedPath }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext({
        viewport: { width: 1728, height: 1084 },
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
        await author.updateLabel("Ready for review");
        await A.goto(`${origin}/#/thread/${branch}`);
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await A.getByRole("checkbox", {
          name: `Include ${excludedPath}`,
          exact: true,
        }).uncheck();
        await A.getByRole("checkbox", {
          name: "Include people",
          exact: true,
        }).uncheck();
        await A.getByRole("textbox", { name: "Reply..." }).fill(
          "Review the order",
        );
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const creating = A.waitForResponse(
          (response) =>
            response.url().endsWith("/local.data.upload") &&
            response.request().method() === "POST",
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const { pullId } = await (await creating).json();
        expect(pullId).toBeTruthy();

        await B.goto(`${origin}/#/pull-request/${pullId}`);
        await B.locator('[data-slot="data-changes"]')
          .getByRole("button", { name: "web_input", exact: true })
          .click();
        const row = B.getByRole("row").filter({ hasText: "Ready for review" });
        await row
          .getByRole("button", { name: "Comment on label", exact: true })
          .click();
        await B.getByRole("textbox", {
          name: "Cell review comment on label",
        }).fill("Check the label");
        await B.getByRole("button", {
          name: "Add to review",
          exact: true,
        }).click();

        const screen = B.locator('[data-slot="thread-screen"]:visible');
        const editor = screen.getByRole("textbox", {
          name: "Review",
          exact: true,
        });
        const context = screen.locator('[data-slot="composer-context-area"]');
        const approve = context.getByRole("tab", {
          name: "Approve",
          exact: true,
        });
        const changes = context.getByRole("tab", {
          name: "Request changes",
          exact: true,
        });
        await expect(
          screen
            .locator('[data-slot="data-diff"]')
            .getByText("Pending", { exact: true }),
        ).toBeVisible();
        await expect(context).toBeHidden();
        const before = await layout(screen);
        expect(before.comment).not.toBeNull();

        await editor.click();
        await expect(context).toBeVisible();
        const focused = await layout(screen);
        expect(focused).toEqual(before);
        await B.screenshot({ path: info.outputPath("focused-review.png") });
        const hit = await changes.evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          const target = document.elementFromPoint(
            left + width / 2,
            top + height / 2,
          );
          return {
            matches: button.contains(target),
            element: target?.outerHTML.slice(0, 350),
          };
        });
        expect(hit.matches, hit.element).toBe(true);

        await changes.click();
        await expect(changes).toHaveAttribute("aria-selected", "true");
        await changes.press("ArrowLeft");
        await expect(approve).toBeFocused();
        await approve.press("Enter");
        await expect(approve).toHaveAttribute("aria-selected", "true");
        await approve.press("ArrowRight");
        await expect(changes).toBeFocused();
        await changes.press("Enter");
        await expect(changes).toHaveAttribute("aria-selected", "true");
        await expect(
          screen.getByRole("button", { name: "Submit review", exact: true }),
        ).toBeVisible();

        await changes.evaluate((button) => button.blur());
        await expect(context).toBeHidden();
        const blurred = await layout(screen);
        expect(blurred).toEqual(before);
        await info.attach("review-layout", {
          body: JSON.stringify({ before, focused, blurred, hit }, null, 2),
          contentType: "application/json",
        });
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { liveEvents: true },
  );
});
