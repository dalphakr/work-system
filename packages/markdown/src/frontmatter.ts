import { isMap, isNode, isScalar, isSeq, parseDocument } from "yaml";

export interface MarkdownProperty {
  key: string;
  start: number;
  end: number;
  value: string;
}

// Offsets refer to the original Markdown, including CRLF. Never stringify the
// mapping: doing so would reformat unrelated keys, comments and scalar styles.
export function markdownProperties(
  raw: string,
): MarkdownProperty[] | undefined {
  const open = /^---[ \t]*\r?\n/.exec(raw);
  const close = /(?:^|\n)---[ \t]*$/.exec(raw);
  if (!open || !close || close.index < open[0].length - 1) return;
  const start = open[0].length;
  const source = raw.slice(start, close.index + 1);
  if (/^(?:---|\.\.\.)(?:\s|$)/m.test(source)) return;
  const doc = parseDocument(source, { uniqueKeys: true });
  if (doc.errors.length) return;
  if (!doc.contents) return [];
  if (!isMap(doc.contents)) return;
  const rows: MarkdownProperty[] = [];
  const keys = new Set<string>();
  for (const { key, value } of doc.contents.items) {
    if (!isScalar(key) || !isNode(value) || !value.range) return;
    const label = String(key.value);
    if (keys.has(label)) return;
    keys.add(label);
    const [from, to] = value.range;
    const text = source.slice(from, to).replace(/(?:\r?\n)$/, "");
    rows.push({
      key: label,
      start: start + from,
      end: start + from + text.length,
      value: text,
    });
  }
  return rows;
}

export function editProperty(
  raw: string,
  rows: MarkdownProperty[],
  row: MarkdownProperty,
  input: string,
) {
  const value = input.replace(/\r?\n/g, raw.includes("\r\n") ? "\r\n" : "\n");
  const separator =
    row.start === row.end && raw[row.start - 1] === ":" && value ? " " : "";
  const updated =
    raw.slice(0, row.start) + separator + value + raw.slice(row.end);
  const next = markdownProperties(updated);
  if (
    next?.length !== rows.length ||
    !next.every(
      (item, i) =>
        item.key === rows[i]?.key &&
        (item.key === row.key
          ? item.value === value
          : item.value === rows[i]?.value),
    )
  )
    return;
  return updated;
}

// Inspect only the opening YAML mapping. Never expand YAML aliases or infer a
// document name from title, keys in the body, or non-string property values.
export function readWikiAliases(documentSource: string): string[] {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(documentSource);
  if (!opening) return [];
  const closing = /^---[ \t]*\r?$/gm;
  closing.lastIndex = opening[0].length;
  const end = closing.exec(documentSource);
  if (!end) return [];
  const doc = parseDocument(documentSource.slice(opening[0].length, end.index));
  if (doc.errors.length || !isMap(doc.contents)) return [];
  const aliases = doc.contents.get("aliases", true);
  const items = isSeq(aliases) ? aliases.items : [aliases];
  return [
    ...new Set(
      items.flatMap((item) =>
        isScalar(item) && typeof item.value === "string" && item.value.trim()
          ? [item.value.trim()]
          : [],
      ),
    ),
  ];
}
