import { expect, type Locator } from "@playwright/test";
import { test } from "../../web/browser/home-project-fixture";
import { browserHost } from "./host";
import { login } from "./login";

const transparent = "rgba(0, 0, 0, 0)";

function surface(control: Locator) {
  return control.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const target = el.closest("button") ?? el;
    const bounds = target.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      width,
      height,
      left: x - bounds.x,
      top: y - bounds.y,
      targetFill: getComputedStyle(target).backgroundColor,
      fill: style.backgroundColor,
      clip: style.backgroundClip,
      padding: style.padding,
      radius: style.borderRadius,
    };
  });
}

async function checkToggle(button: Locator, face = button) {
  await expect(button).toHaveAttribute("aria-pressed", "false");
  const highlight = await button.evaluate((el) =>
    getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color"),
  );
  if (highlight) expect(highlight).toBe(transparent);
  const mouse = button.page().mouse;
  await button.hover();
  await mouse.down();
  const pressed = await surface(face).finally(() => mouse.up());
  if (face !== button) expect(pressed.targetFill).toBe(transparent);
  expect(pressed.fill).not.toBe(transparent);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  expect(await surface(face)).toEqual(pressed);
  await button.tap();
  await expect(button).toHaveAttribute("aria-pressed", "false");
}

test("phone composer keeps press feedback inside the selected surface", async ({
  page,
  browserName,
  playwright,
  workspaceURL,
  project,
}) => {
  const client = await playwright.request.newContext();
  const host = await browserHost(page, client, workspaceURL);
  try {
    await login(page, workspaceURL, project.ownerPassword);
    await page
      .getByRole("region", { name: "Project flow" })
      .getByRole("button", { name: /^# general/ })
      .tap();
    const root = page.locator("html");
    // The browser host defaults to Android. Exercise iPhone sizing in WebKit.
    if (browserName === "webkit") {
      await root.evaluate((el) => {
        el.dataset.platform = "ios";
      });
    }
    const hit = browserName === "webkit" ? 44 : 48;
    const composer = page.locator(".m-compose");
    const button = (name: string) =>
      composer.getByRole("button", { name, exact: true });
    const wave = button("Transcribe");
    const editor = composer.getByRole("textbox");
    const privacy = button("Private");
    const pill = privacy.locator("span");
    const draft = "Keep this draft";
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(root).toHaveCSS("color-scheme", colorScheme);
      await expect(privacy).toHaveCount(0);
      await expect(wave).toHaveText("");
      await expect(wave.locator("svg.lucide-audio-lines")).toBeVisible();
      await expect(wave).toHaveAttribute("aria-haspopup", "dialog");
      expect(await surface(wave)).toMatchObject({
        width: hit,
        height: hit,
        clip: "content-box",
        radius: "50%",
        padding: `${(hit - 40) / 2}px`,
      });
      await wave.tap();
      await expect(page.locator(".tx-setup")).toBeVisible();
      await page
        .getByRole("button", { name: "Close and return to message" })
        .tap();
      await editor.fill(draft);
      await expect(wave).toHaveText("");
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(privacy).toHaveCSS("height", `${hit}px`);
        const target = await surface(privacy);
        expect(target.width).toBeGreaterThanOrEqual(hit);
        expect((await surface(pill)).height).toBeLessThan(hit);
        await checkToggle(privacy, pill);
        expect(await surface(privacy)).toEqual(target);
        await checkToggle(button("Formatting"));
        await checkToggle(button("Issue"));
        await expect(editor).toHaveText(draft);
      }
      await editor.fill("");
      await editor.blur();
    }
    expect(host.commands).not.toContain("thread.create");
  } finally {
    host.close();
    await client.dispose();
  }
});
