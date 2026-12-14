import { readFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { chooseOpenPlacement } from "../../../web/browser/open-placement-menu";

export async function exerciseFileFrames(
  page: Page,
  url: string,
  path: string,
  branch: string,
  info: TestInfo,
) {
  await page.goto(url);
  const editor = page.getByRole("textbox", { name: "Edit Markdown" }).first();
  const header = page.locator('[data-slot="tab-header"]').first();
  await expect(header.getByText(branch, { exact: true })).toBeVisible();
  await editor.fill("Automatically saved on the current branch.");
  await expect
    .poll(async () => (await readFile(path, "utf8")).trim())
    .toBe("Automatically saved on the current branch.");
  const fail = "**/api/commands/local.files.write";
  await page.route(fail, async (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "write_failed", message: "Fixture write failed" },
      }),
    }),
  );
  await editor.fill("Keep this unsaved draft.");
  await expect(
    page.getByText("Couldn't save your changes.", { exact: true }),
  ).toBeVisible();
  await editor.press("Control+Alt+w");
  const guard = page.getByRole("alertdialog", {
    name: "Close without saving?",
  });
  await expect(guard).toBeVisible();
  await page.screenshot({ path: info.outputPath("save-failure-close.png") });
  await guard.getByRole("button", { name: "Keep editing" }).click();
  await expect(editor).toContainText("Keep this unsaved draft.");
  await page.unroute(fail);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect
    .poll(async () => (await readFile(path, "utf8")).trim())
    .toBe("Keep this unsaved draft.");
  for (const [label, selector] of [
    ["Split view", '[data-slot="tab-header"][data-layout="wide"]'],
    [
      "Floating tab",
      '[data-slot="floating-tab-dialog"] [data-slot="tab-header"][data-layout="narrow"]',
    ],
    [
      "Drawer",
      '[data-slot="drawer-tab"] [data-slot="tab-header"][data-layout="drawer"]',
    ],
  ] as const) {
    await header.getByRole("button", { name: "More", exact: true }).click();
    await chooseOpenPlacement(page, label);
    if (label === "Split view")
      await expect(page.locator(selector)).toHaveCount(2);
    else await expect(page.locator(selector)).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`${label.toLowerCase().replaceAll(" ", "-")}.png`),
    });
    await page.keyboard.press("Control+Alt+w");
    await expect(
      page.getByRole("textbox", { name: "Edit Markdown" }),
    ).toHaveCount(1);
  }
}
