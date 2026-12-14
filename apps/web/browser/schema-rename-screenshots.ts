import { expect, type Page } from "@playwright/test";

export async function captureSchemaWidths(
  page: Page,
  pathFor: (file: string) => string,
  prefix: string,
) {
  const pane = page.locator(".ws-pane:visible").first();
  await page.setViewportSize({ width: 1424, height: 860 });
  const frame = await pane.boundingBox();
  if (!frame) throw Error("Missing main pane");
  const sidebarWidth = Math.round(frame.x);
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({
      width: width === 1424 ? width : width + sidebarWidth,
      height: 860,
    });
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.screenshot({
      path: pathFor(`${prefix}-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1424, height: 860 });
}

export async function captureTableIndexPlacements(
  page: Page,
  table: string,
  index: string,
  pathFor: (name: string) => string,
  prefix: string,
) {
  await page
    .getByRole("button", {
      name: "Collapse sidebar",
      exact: true,
    })
    .click();
  await page
    .locator(".ws-top .ws-tab")
    .filter({ hasText: table })
    .getByRole("button")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  const floating = page.locator('[data-slot="floating-tab-dialog"]:visible');
  await expect(floating.getByText(index, { exact: true })).toBeVisible();
  await captureSchemaWidths(page, pathFor, prefix + "-floating");

  const floatingTab = page
    .getByRole("toolbar", { name: "Floating tabs" })
    .locator(".ws-tab")
    .filter({ hasText: table })
    .getByRole("button")
    .first();
  await floatingTab.click();
  await expect(floating).toBeHidden();
  const source = await floatingTab.boundingBox();
  const pane = await page.locator(".ws-pane:visible").first().boundingBox();
  if (!source || !pane) throw Error("Expected a floating tab and a main pane");
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(pane.x + pane.width * 0.995, pane.y + pane.height / 2, {
    steps: 18,
  });
  await page.mouse.up();
  const drawer = page.locator('[data-slot="drawer-tab"]:visible');
  await drawer.getByRole("tab", { name: "Structure", exact: true }).click();
  await expect(drawer.getByText(index, { exact: true })).toBeVisible();
  await captureSchemaWidths(page, pathFor, prefix + "-drawer");
}
