import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { gateway } from "../../desktop/native/gateway.mjs";

test("the desktop gateway displays a saved photo, its replacement and its removal", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const app = await gateway(
    new URL(workspaceURL),
    fileURLToPath(new URL("../dist", import.meta.url)),
    async () => null,
    () => {},
    "photo",
  );
  const owner = await browser.newContext({
    baseURL: app.origin,
    extraHTTPHeaders: { origin: app.origin },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const page = await owner.newPage();
    const profile = async () => {
      await page.getByRole("button", { name: "Account menu" }).click();
      await page
        .getByRole("menuitem", { name: "Profile", exact: true })
        .click();
    };
    await page.goto("/");
    await profile();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const image = dialog.locator('img[src^="/api/avatars/"]');
    const rail = page.locator(
      '[data-slot="app-list"] img[src^="/api/avatars/"]',
    );
    let previous = "";
    for (const color of ["#0284c7", "#f97316"]) {
      const photo = await page.evaluate((fill) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 96;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Missing canvas");
        context.fillStyle = fill;
        context.fillRect(0, 0, 96, 96);
        return canvas.toDataURL().split(",")[1];
      }, color);
      const received = page.waitForResponse(
        (response) =>
          response.url().includes("/api/avatars/") &&
          (!previous || !response.url().endsWith(previous)),
      );
      await dialog.locator('input[type="file"]').setInputFiles({
        name: "photo.png",
        mimeType: "image/png",
        buffer: Buffer.from(photo, "base64"),
      });
      const response = await received;
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toBe("image/webp");
      const { pathname, search } = new URL(response.url());
      const src = pathname + search;
      expect(src).toMatch(/\?v=[a-f0-9]{16}$/);
      expect(src).not.toBe(previous);
      await expect(image).toHaveAttribute("src", src);
      await expect(image).toBeVisible();
      await expect(rail).toHaveAttribute("src", src);
      previous = src;
      await page.reload();
      await expect(rail).toHaveAttribute("src", previous);
      await profile();
      await expect(image).toHaveAttribute("src", previous);
      await expect
        .poll(() =>
          image.evaluate((node: HTMLImageElement) => node.naturalWidth),
        )
        .toBeGreaterThan(0);
    }
    await page.screenshot({ path: info.outputPath("desktop-profile.png") });
    await dialog.getByRole("button", { name: "Remove photo" }).click();
    await expect(image).toHaveCount(0);
    await expect(rail).toHaveCount(0);
  } finally {
    await owner.close();
    await peer.close();
    app.close();
  }
});
