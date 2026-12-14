import { expect, type Locator } from "@playwright/test";

export function afterDefinitions(scope: Locator) {
  return scope
    .locator('[data-slot="column-definition"][data-side="after"]')
    .filter({ visible: true });
}

export async function expectDefinitionsToFit(scope: Locator) {
  await expect
    .poll(() =>
      afterDefinitions(scope).evaluateAll((cells) => {
        const card = cells[0]?.closest('[data-slot="data-diff"]');
        if (!card) return false;
        const bounds = card.getBoundingClientRect();
        return cells.every((cell) => {
          const rect = cell.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.left >= bounds.left - 1 &&
            rect.right <= bounds.right + 1 &&
            cell.scrollWidth <= cell.clientWidth + 1
          );
        });
      }),
    )
    .toBe(true);
}

/** Wide diffs have two definitions. A narrow diff labels both values within a single definition. */
export async function expectColumnValues(
  scope: Locator,
  name: string,
  side: "before" | "after",
  value: string,
  nullable: "Yes" | "No",
) {
  const row = scope
    .locator('[data-slot="column-diff-row"]')
    .filter({ has: scope.page().getByText(name, { exact: true }) });
  await expect(row).toBeVisible();
  const definitions = row
    .locator('[data-slot="column-definition"]')
    .filter({ visible: true });
  const stacked = (await definitions.count()) === 1;
  const cell = stacked
    ? definitions
    : definitions.and(row.locator(`[data-side="${side}"]`));
  const prefix = side === "before" ? "Before: " : "After: ";
  for (const [label, expected] of [
    ["default", value],
    ["null", nullable],
  ] as const) {
    const property = cell.locator(
      `[data-slot="column-property"][data-property="${label}"]`,
    );
    const actual = stacked
      ? property.locator(`[data-side="${side}"]`)
      : property;
    await expect(actual).toBeVisible();
    await expect(actual).toHaveText(
      stacked ? prefix + expected : label + " " + expected,
    );
  }
}
