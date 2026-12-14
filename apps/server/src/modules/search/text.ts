import { searchTerms } from "@work-system/protocol/search";
import { and, or, type SQLWrapper, sql } from "drizzle-orm";

const markdownReplacements = [
  [
    String.raw`(^|\n)[ \t]*(?:(?:>[ \t]?)+|#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)`,
    String.raw`\1`,
  ],
  [String.raw`!?\[\[([^][|\n]+)\|([^][\n]+)\]\]`, String.raw`\2`],
  [String.raw`!?\[\[(?:[^][\n|]*/)?([^][\n|/]+)\]\]`, String.raw`\1`],
  [String.raw`!?\[([^][\n]*)\]\((?:<[^>\n]*>|[^)\n]*)\)`, String.raw`\1`],
  [
    String.raw`(\*{1,3}|_{1,3}|~~)([^[:space:]\n](?:[^\n]*?[^[:space:]\n])?)\1`,
    String.raw`\2`,
  ],
  [String.raw`(^|\n)[ \t]*(?:\x60{3,}|~{3,})[^\n]*`, String.raw`\1`],
  [String.raw`(\x60+)([^\n]+?)\1`, String.raw`\2`],
] as const;

const jsMarkdownReplacements: readonly [RegExp, string][] = [
  [
    /(^|\n)[ \t]*(?:(?:>[ \t]?)+|#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/g,
    "$1",
  ],
  [/!?\[\[([^[\]|\n]+)\|([^[\]\n]+)\]\]/g, "$2"],
  [/!?\[\[(?:[^[\]\n|]*\/)?([^[\]\n|/]+)\]\]/g, "$1"],
  [/!?\[([^[\]\n]*)\]\((?:<[^>\n]*>|[^)\n]*)\)/g, "$1"],
  [/\[((?:\[[^[\]\n]*\]|[^[\]\n]|\n(?!\n))*)\]\(\)/g, "$1"],
  [/(\*{1,3}|_{1,3}|~~)([^\s](?:[^\n]*?[^\s])?)\1/g, "$2"],
  [/(^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*/g, "$1"],
  [/(`+)([^\n]+?)\1/g, "$2"],
];

export function plainMarkdownText(body: string) {
  let text = body;
  for (const [pattern, replacement] of jsMarkdownReplacements) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

export function textContains(value: string | null | undefined, term: string) {
  return (value ?? "").toLowerCase().includes(term.toLowerCase());
}

export function fieldsMatchQuery(
  query: string,
  fields: readonly (string | null | undefined)[],
) {
  return searchTerms(query).every((term) =>
    fields.some((value) => textContains(value, term)),
  );
}

export function markdownText(body: SQLWrapper) {
  let text = sql<string>`coalesce(${body}, '')`;
  for (const [pattern, replacement] of markdownReplacements) {
    text = sql<string>`regexp_replace(${text}, ${pattern}, ${replacement}, 'g')`;
  }
  return text;
}

export function contains(value: SQLWrapper, term: string) {
  return sql<boolean>`strpos(lower(coalesce(${value}, '') collate pg_catalog.pg_unicode_fast), lower(${term} collate pg_catalog.pg_unicode_fast)) > 0`;
}

export function matchFields(query: string, fields: SQLWrapper[]) {
  return and(
    ...searchTerms(query).map((term) =>
      or(...fields.map((value) => contains(value, term))),
    ),
  );
}

interface Range {
  start: number;
  end: number;
}

function highlightRanges(text: string, query: string): Range[] {
  const ranges: Range[] = [];
  for (const term of searchTerms(query)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const match of text.matchAll(new RegExp(escaped, "giu"))) {
      if (match.index >= 0)
        ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end)
      last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

export function excerpt(
  body: string,
  labels: (string | null)[],
  query: string,
) {
  const candidate = body.trim();
  const actual =
    highlightRanges(candidate, query).length || !labels.some(Boolean)
      ? candidate
      : labels.filter(Boolean).join(" · ");
  const ranges = highlightRanges(actual, query);
  const first = ranges[0];
  let start = Math.max((first?.start ?? 0) - 48, 0);
  let end = Math.min(start + 260, actual.length);
  // Keep UTF-16 offsets compatible with slice() without splitting surrogate pairs.
  if (/[\uDC00-\uDFFF]/u.test(actual[start] ?? "")) start--;
  if (/[\uDC00-\uDFFF]/u.test(actual[end] ?? "")) end++;
  const prefix = start ? "…" : "";
  const snippet =
    prefix + actual.slice(start, end) + (end < actual.length ? "…" : "");
  return {
    snippet,
    highlights: ranges
      .filter((r) => r.start < end && r.end > start)
      .map((r) => ({
        start: Math.max(start, r.start) - start + prefix.length,
        end: Math.min(end, r.end) - start + prefix.length,
      })),
  };
}
