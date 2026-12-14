export type TimelinePosition<
  Cursor = string,
  Around = { threadId: string } | { at: string },
> = {
  before?: Cursor;
  after?: Cursor;
  around?: Around;
};

/**
 * Which rows to read relative to the anchor: strictly older, strictly newer,
 * or the anchor and everything newer. Null reads from the newest row.
 */
export type TimelineSide = "before" | "after" | "from" | null;

// 01 R-04: an around page keeps a few older items above the anchor.
const aroundLead = 10;

/**
 * Pages a channel timeline. `read` returns rows newest first for "before" and
 * null, and oldest first for "after" and "from". Items come back oldest first.
 * 01 C-14: with nothing at or after the anchor, an around page is the newest
 * page, so the reader lands at the bottom.
 */
export async function timelineWindow<T, Cursor, Around>(
  position: TimelinePosition<Cursor, Around>,
  limit: number,
  read: (side: TimelineSide, count: number) => Promise<T[]>,
  cursorOf: (row: T) => Cursor,
): Promise<{
  items: T[];
  nextBefore: Cursor | null;
  nextAfter?: Cursor | null;
}> {
  const cursorAt = (row: T | undefined, more: boolean) =>
    more && row ? cursorOf(row) : null;
  if (position.around) {
    const newer = await read("from", limit + 1);
    const from = newer.slice(0, limit);
    const olderCount = Math.max(
      Math.min(aroundLead, limit),
      limit - from.length,
    );
    const older = await read("before", olderCount + 1);
    const items = [...older.slice(0, olderCount).reverse(), ...from];
    return {
      items,
      nextBefore: cursorAt(items[0], older.length > olderCount),
      nextAfter: cursorAt(from.at(-1), newer.length > limit),
    };
  }
  if (position.after) {
    const rows = await read("after", limit + 1);
    const items = rows.slice(0, limit);
    return {
      items,
      // The cursor itself is older, so a refetch of this page can keep going.
      nextBefore: items[0] ? cursorOf(items[0]) : position.after,
      nextAfter: cursorAt(items.at(-1), rows.length > limit),
    };
  }
  const rows = await read(position.before ? "before" : null, limit + 1);
  const items = rows.slice(0, limit).reverse();
  return { items, nextBefore: cursorAt(items[0], rows.length > limit) };
}
