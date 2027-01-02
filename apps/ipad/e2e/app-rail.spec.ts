import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the Swift iPad host.");

test("the iPad material tracks the app column and disappears for compact windows and reduced transparency", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  try {
    await connect(page, scenario);
    await page.evaluate(() => {
      const bridge = (
        window as unknown as {
          webkit: {
            messageHandlers: {
              tablet: {
                postMessage: (
                  args: Record<string, unknown>,
                ) => Promise<unknown>;
              };
            };
          };
        }
      ).webkit.messageHandlers.tablet;
      const original = bridge.postMessage.bind(bridge);
      bridge.postMessage = async (args) => {
        if (args.action !== "appRail") return original(args);
        const root = document.documentElement;
        root.dataset.testPlate = JSON.stringify(args);
        return args.width && !root.hasAttribute("data-test-solid")
          ? "glass"
          : "opaque";
      };
      window.dispatchEvent(new Event("work-system:ipad-material"));
    });
    const html = page.locator("html");
    const nav = page.locator(
      '.ws-side [data-layout="landscape"] [data-slot="app-list"]',
    );
    for (const [width, height] of [
      [1210, 782],
      [710, 534],
      [375, 544],
      [834, 692],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (width === 375) {
        await expect(html).not.toHaveAttribute("data-ipad-glass", "");
        await expect(html).toHaveAttribute(
          "data-test-plate",
          JSON.stringify({ action: "appRail" }),
        );
        continue;
      }
      await expect(html).toHaveAttribute("data-ipad-glass", "");
      await expect
        .poll(async () =>
          nav.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const plate = JSON.parse(
              document.documentElement.dataset.testPlate ?? "{}",
            );
            if (
              plate.x !== rect.x ||
              plate.width !== rect.width ||
              plate.y !== rect.y ||
              plate.height !== rect.height
            )
              return "out of sync";
            for (
              let node: Element | null = el;
              node;
              node = node.parentElement
            ) {
              if (getComputedStyle(node).backgroundColor !== "rgba(0, 0, 0, 0)")
                return `${node.tagName}.${node.className}`;
            }
            return [rect.x, rect.width];
          }),
        )
        .toEqual([4, 52]);
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-test-solid", "");
      window.dispatchEvent(new Event("work-system:ipad-material"));
    });
    await expect(html).not.toHaveAttribute("data-ipad-glass", "");
    await expect(nav).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  } finally {
    await host.close();
  }
});
