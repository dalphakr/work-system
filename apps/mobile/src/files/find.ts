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
