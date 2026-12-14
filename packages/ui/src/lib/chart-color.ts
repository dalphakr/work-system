/** Reduces a chart config key to characters that are valid in a CSS custom property name. */
export function chartColorName(key: string) {
  return `--color-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** The CSS variable that holds the color of a chart config key inside ChartContainer. */
export function chartColor(key: string) {
  return `var(${chartColorName(key)})`;
}
