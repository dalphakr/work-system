// Count only omitted, non-empty lines of visible text. The rest of the
// original post is never included in the approval snapshot.
export function deletionExcerpt(text: string) {
  const lines = text
    .split(/\r\n?|\n/u)
    .map((line) => line.trim().replace(/\s+/gu, " "))
    .filter(Boolean);
  const full = lines.join(" ");
  if (full.length <= 280) return { excerpt: full };
  const prefix = full
    .slice(0, 279)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd();
  let offset = 0;
  let moreLines = 0;
  for (const line of lines) {
    if (offset >= prefix.length) moreLines++;
    offset += line.length + 1;
  }
  return { excerpt: `${prefix}…`, ...(moreLines && { moreLines }) };
}
