// RV-06 keeps the selected line and its three preceding patch lines within the same hunk.
function* rows(patch: string, side: "LEFT" | "RIGHT") {
  let number: number | undefined;
  const context: string[] = [];
  let diffPosition: number | undefined;
  for (const row of patch.split("\n")) {
    if (diffPosition !== undefined) diffPosition++;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (header) {
      diffPosition ??= 0;
      number = Number(header[side === "LEFT" ? 1 : 2]);
      context.length = 0;
      continue;
    }
    if (
      number === undefined ||
      diffPosition === undefined ||
      !/^[-+ ]/.test(row)
    )
      continue;
    context.push(row);
    if (context.length > 4) context.shift();
    if (side === "LEFT" ? row.startsWith("+") : row.startsWith("-")) continue;
    yield { line: number, diffPosition, hunk: context.join("\n").slice(-4096) };
    number++;
  }
}

export function reviewLine(
  patch: string,
  side: "LEFT" | "RIGHT",
  line: number,
) {
  for (const row of rows(patch, side)) if (row.line === line) return row;
}

export function reviewHunk(
  patch: string,
  side: "LEFT" | "RIGHT",
  line: number,
) {
  return reviewLine(patch, side, line)?.hunk ?? "";
}

// Unsubmitted notes have no GitHub position yet. Only move one when its saved
// context identifies a single line in the new patch.
export function relocateReviewLine(
  patch: string,
  side: "LEFT" | "RIGHT",
  hunk: string,
) {
  if (!hunk) return undefined;
  let match: number | undefined;
  for (const row of rows(patch, side)) {
    if (row.hunk !== hunk) continue;
    if (match !== undefined) return undefined;
    match = row.line;
  }
  return match;
}
