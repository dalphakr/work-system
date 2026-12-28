export type Match = { page: number; offset: number; length: number };

export function pdfSearchTerm(value: string) {
  return value.trim().normalize();
}

// Match on the same UTF-16 offsets as the selectable SVG runs. Folding the
// entire string first would change the start of matches after e.g. dotted I.
export function pageMatches(text: string, query: string, page: number) {
  const matches: Match[] = [];
  if (!query) return matches;
  const literal = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
  for (const hit of text.matchAll(literal)) {
    matches.push({ page, offset: hit.index, length: hit[0].length });
  }
  return matches;
}

// A PDF may contain a subset font whose glyphs are mapped to private Unicode
// positions for canvas rendering. The selectable SVG uses readable text in a
// fallback font, so its character positions need not match the page.
export function glyphPositions(items: unknown) {
  if (!Array.isArray(items)) return;
  let width = 0;
  const offsets = [0];
  const parts: string[] = [];
  for (const item of items) {
    if (typeof item === "number") {
      // TJ adjustments are expressed in thousandths and subtract from the pen.
      if (!Number.isFinite(item) || offsets.length === 1) return;
      width -= item;
      if (width < (offsets.at(-2) ?? 0)) return;
      offsets[offsets.length - 1] = width;
      continue;
    }
    if (
      !item ||
      typeof item.unicode !== "string" ||
      !item.unicode.length ||
      !Number.isFinite(item.width) ||
      item.width < 0 ||
      item.isRotated
    )
      return;
    const segment = item.unicode.normalize();
    parts.push(segment);
    // Offsets in the reader and in JavaScript regex hits count UTF-16 units.
    for (let i = 1; i <= segment.length; i++)
      offsets.push(width + (item.width * i) / segment.length);
    width += item.width;
  }
  if (width <= 0 || !Number.isFinite(width)) return;
  const text = parts.join("");
  if (text.normalize() !== text) return;
  return { text, offsets, width };
}
