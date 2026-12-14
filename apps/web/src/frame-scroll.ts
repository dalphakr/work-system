export interface SavedScroll {
  scroll: number;
  scrollPath?: number[];
  scrollSlot?: string;
}

const scrollKeys = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** Returns true when a frame history entry has a recorded scroll position to restore. */
export function hasSavedScroll(entry?: SavedScroll) {
  return !!entry && (entry.scrollPath !== undefined || entry.scroll !== 0);
}

/** Ignores scroll events originating inside a message composer so typing never overwrites frame scroll. */
export function isIgnoredScrollTarget(target: Element) {
  return !!target.closest('[data-slot="composer"]');
}

export function isScrollKey(key: string) {
  return scrollKeys.has(key);
}

/**
 * Resolves the scroll container for a saved entry. Prefers the saved DOM path
 * when its `data-slot` matches, and falls back to querying by `data-slot` when
 * placement changes shift sibling indices (e.g. inline vs portaled header).
 */
export function resolveScrollTarget(
  root: HTMLElement,
  path?: number[],
  slot?: string,
): HTMLElement | null {
  let element: Element | undefined = root;
  for (const i of path ?? []) element = element?.children[i];
  if (
    element instanceof HTMLElement &&
    (!slot || element.getAttribute("data-slot") === slot)
  )
    return element;
  if (slot) {
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(slot)
        : slot.replace(/["\\]/g, "\\$&");
    const matched = root.querySelector(`[data-slot="${escaped}"]`);
    if (matched instanceof HTMLElement) return matched;
    return null;
  }
  return element instanceof HTMLElement ? element : null;
}
