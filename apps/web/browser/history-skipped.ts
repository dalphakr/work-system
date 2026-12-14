import { expect, type Locator } from "@playwright/test";

export function skippedChanges(dialog: Locator) {
  return dialog.locator("details").filter({
    has: dialog.page().locator("summary").filter({ hasText: "Skipped" }),
  });
}

export async function inspectSkippedChanges(dialog: Locator, expected: string) {
  const details = skippedChanges(dialog);
  const summary = details.locator("summary");
  await expect(summary).toContainText("1 will be skipped.");
  await expect(details).toHaveJSProperty("open", false);
  await summary.click();
  await expect(details).toHaveJSProperty("open", true);
  await expect(details).toContainText(expected);
}
