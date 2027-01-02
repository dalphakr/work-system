import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the Swift iPad host.");

test("unlock recovers the current channel, project list and access check without reloading or sending a draft", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  try {
    await connect(page, scenario);
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("discussion", { exact: true })
      .first()
      .tap();
    const channel = page.locator(
      `[data-conversation-channel="${scenario.channelId}"]:visible`,
    );
    const editor = channel.locator(
      "[data-ipad-composer] .ProseMirror[contenteditable=true]",
    );
    await expect(
      channel.getByText("Can you review the timeline before Friday?", {
        exact: true,
      }),
    ).toBeVisible();
    await editor.tap();
    await page.keyboard.insertText("Keep my draft after unlock");
    const before = host.entrySignals();
    const attempts = new Map<string, number>();
    const reads = [
      "projects.list",
      "channel.list",
      "navigation.checkLocations",
    ];
    let submitted = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/thread.create")) submitted++;
    });
    await page.route("**/api/commands/*", async (route) => {
      const name =
        new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
      if (!reads.includes(name)) return route.continue();
      const count = (attempts.get(name) ?? 0) + 1;
      attempts.set(name, count);
      if (count > 1) return route.continue();
      if (name === "projects.list") return route.abort();
      if (name === "channel.list")
        return route.fulfill({ status: 403, body: "" });
      return route.fulfill({
        status: 503,
        json: { error: { code: "server_unreachable", message: "Offline" } },
      });
    });
    await page.evaluate(() => {
      window.dispatchEvent(new Event("work-system:ipad-resumed"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
    });
    await expect
      .poll(() => reads.filter((name) => (attempts.get(name) ?? 0) < 2), {
        timeout: 12500,
      })
      .toEqual([]);
    await expect(editor).toHaveText("Keep my draft after unlock");
    await expect(
      page
        .locator('[data-slot="home-menu"]')
        .getByText("discussion", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Couldn't (verify access|load channels|load projects)/),
    ).toHaveCount(0);
    expect(host.entrySignals()).toBe(before);
    expect(submitted).toBe(0);
  } finally {
    await host.close();
  }
});
