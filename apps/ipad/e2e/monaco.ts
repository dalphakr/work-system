import { expect, type Page } from "@playwright/test";

// A preview swap replaces both opaque frames. The host handshake completes
// before the file read and Monaco's first layout. Only the first mount in a
// fresh WebKit process gets the cold budget, including older server packages.
export async function coldMonaco(page: Page) {
  const started = Date.now();
  const host = page.locator('[data-slot="plugin-view"]:visible');
  const frame = host.locator('iframe[title="stats.ts"]');
  const guest = frame
    .contentFrame()
    .frameLocator('iframe[title="Plugin content"]');
  const code = guest.locator('[data-slot="file-text"] .monaco-editor');
  const line = code.locator(".view-line").first();
  try {
    await expect(
      page
        .locator('[data-slot="tab-header"]:visible')
        .getByRole("button", { name: "stats.ts", exact: true }),
    ).toBeVisible({ timeout: 14000 });
    await expect(host).toHaveAttribute("data-state", "ready", {
      timeout: 14000,
    });
    await expect(line).toBeVisible({ timeout: 25000 });
    await expect(code).toBeVisible();
    console.log("Monaco first line visible after", Date.now() - started, "ms");
    return { code, line };
  } catch (error) {
    const state = await host
      .getAttribute("data-state", { timeout: 750 })
      .catch(() => "absent");
    const status = await guest
      .locator("body")
      .evaluate(
        (body) => ({
          document: body.ownerDocument.readyState,
          busy: !!body.querySelector('[aria-busy="true"]'),
          alert: !!body.querySelector('#root > div:first-child [role="alert"]'),
          surface: !!body.querySelector('[data-slot="file-text"]'),
          editor: !!body.querySelector(".monaco-editor"),
          lines: body.querySelectorAll(".monaco-editor .view-line").length,
        }),
        undefined,
        { timeout: 1000 },
      )
      .catch(() => "no guest");
    console.log("Monaco startup", {
      ms: Date.now() - started,
      host: state,
      guest: status,
    });
    throw error;
  }
}
