import {
  documentTags,
  type ProjectDocument,
  withoutCode,
} from "./document-index.ts";

// Obsidian's search syntax for `query` blocks: words and "phrases" must all
// match, OR and parentheses group, a leading - excludes, /…/ is a regular
// expression, and operators narrow where a term matches.
// https://help.obsidian.md/plugins/search

type Term = {
  type: "term";
  text: string;
  regex?: RegExp;
  caseSensitive?: boolean;
};
type Operator =
  | "file"
  | "path"
  | "content"
  | "tag"
  | "line"
  | "block"
  | "section"
  | "task"
  | "task-todo"
  | "task-done";
export type SearchNode =
  | Term
  | { type: "and" | "or"; items: SearchNode[] }
  | { type: "not"; item: SearchNode }
  | { type: "operator"; operator: Operator; item: SearchNode }
  | { type: "property"; name: string; item?: SearchNode };

const operators = new Set<string>([
  "file",
  "path",
  "content",
  "tag",
  "line",
  "block",
  "section",
  "task",
  "task-todo",
  "task-done",
]);

function isOperator(name: string): name is Operator {
  return operators.has(name);
}

export class SearchSyntaxError extends Error {}

export function parseSearch(source: string): SearchNode {
  let index = 0;
  let caseSensitive = false;
  const text = source.replace(/\s+/g, " ").trim();

  const atEnd = () => index >= text.length;
  const skipSpace = () => {
    while (text[index] === " ") index += 1;
  };

  function readQuoted(): string {
    index += 1;
    let value = "";
    while (!atEnd() && text[index] !== '"') {
      if (text[index] === "\\" && index + 1 < text.length) index += 1;
      value += text[index];
      index += 1;
    }
    if (atEnd()) throw new SearchSyntaxError("Close the quoted phrase.");
    index += 1;
    return value;
  }

  function readRegex(): RegExp {
    const start = index;
    index += 1;
    let pattern = "";
    while (!atEnd() && text[index] !== "/") {
      if (text[index] === "\\" && index + 1 < text.length) {
        pattern += text[index];
        index += 1;
      }
      pattern += text[index];
      index += 1;
    }
    if (atEnd()) {
      index = start;
      throw new SearchSyntaxError("Close the regular expression with /.");
    }
    index += 1;
    try {
      return new RegExp(pattern, caseSensitive ? "g" : "gi");
    } catch {
      throw new SearchSyntaxError(`Invalid regular expression /${pattern}/.`);
    }
  }

  function readWord(): string {
    const start = index;
    while (!atEnd() && !" ()".includes(text[index] ?? "")) index += 1;
    return text.slice(start, index);
  }

  function readValue(): SearchNode {
    const char = text[index];
    if (char === "(") return readGroup();
    if (char === '"')
      return { type: "term", text: readQuoted(), caseSensitive };
    if (char === "/") return { type: "term", text: "", regex: readRegex() };
    const word = readWord();
    if (!word) throw new SearchSyntaxError("Write a search term.");
    return { type: "term", text: word, caseSensitive };
  }

  function readGroup(): SearchNode {
    index += 1;
    const node = readOr();
    skipSpace();
    if (text[index] !== ")")
      throw new SearchSyntaxError("Close the parenthesis.");
    index += 1;
    return node;
  }

  function readProperty(): SearchNode {
    index += 1;
    const close = text.indexOf("]", index);
    if (close < 0) throw new SearchSyntaxError("Close the property with ].");
    const inner = text.slice(index, close);
    index = close + 1;
    const colon = inner.indexOf(":");
    const name = (colon < 0 ? inner : inner.slice(0, colon)).trim();
    if (!name) throw new SearchSyntaxError("Write a property name.");
    if (colon < 0) return { type: "property", name };
    const value = parseSearch(inner.slice(colon + 1));
    return { type: "property", name, item: value };
  }

  function readUnary(): SearchNode | undefined {
    skipSpace();
    if (atEnd() || text[index] === ")") return;
    if (text[index] === "-") {
      index += 1;
      const item = readUnary();
      if (!item) throw new SearchSyntaxError("Write what to exclude after -.");
      return { type: "not", item };
    }
    if (text[index] === "[") return readProperty();
    const operator = /^([a-z-]+):/.exec(text.slice(index));
    if (operator?.[1] === "match-case" || operator?.[1] === "ignore-case") {
      index += operator[0].length;
      const previous = caseSensitive;
      caseSensitive = operator[1] === "match-case";
      const item = readValue();
      caseSensitive = previous;
      return item;
    }
    if (operator?.[1] && isOperator(operator[1])) {
      index += operator[0].length;
      return { type: "operator", operator: operator[1], item: readValue() };
    }
    return readValue();
  }

  function readAnd(): SearchNode | undefined {
    const items: SearchNode[] = [];
    for (;;) {
      skipSpace();
      if (/^OR(?=[ (]|$)/.test(text.slice(index))) break;
      const item = readUnary();
      if (!item) break;
      items.push(item);
    }
    if (items.length <= 1) return items[0];
    return { type: "and", items };
  }

  function readOr(): SearchNode {
    const items: SearchNode[] = [];
    for (;;) {
      const item = readAnd();
      if (!item) throw new SearchSyntaxError("Write a search term.");
      items.push(item);
      skipSpace();
      if (!/^OR(?=[ (]|$)/.test(text.slice(index))) break;
      index += 2;
    }
    return items.length === 1
      ? (items[0] as SearchNode)
      : { type: "or", items };
  }

  if (!text) throw new SearchSyntaxError("Write a search query.");
  const node = readOr();
  skipSpace();
  if (!atEnd()) throw new SearchSyntaxError(`Unexpected ${text[index]}.`);
  return node;
}

export interface SearchMatch {
  start: number;
  end: number;
}

export interface SearchResult {
  document: ProjectDocument;
  /** Content ranges of the terms outside exclusions, in source order. */
  matches: SearchMatch[];
}

interface Scope {
  text: string;
  /** Where `text` starts in the document, for highlighting content matches. */
  offset?: number;
}

function termRanges(term: Term, scope: Scope): SearchMatch[] {
  const offset = scope.offset ?? 0;
  if (term.regex) {
    const pattern = new RegExp(term.regex.source, term.regex.flags);
    return [...scope.text.matchAll(pattern)]
      .filter((match) => match[0].length > 0)
      .map((match) => ({
        start: offset + match.index,
        end: offset + match.index + match[0].length,
      }));
  }
  const haystack = term.caseSensitive ? scope.text : scope.text.toLowerCase();
  const needle = term.caseSensitive ? term.text : term.text.toLowerCase();
  const ranges: SearchMatch[] = [];
  for (let at = haystack.indexOf(needle); needle && at >= 0; ) {
    ranges.push({ start: offset + at, end: offset + at + needle.length });
    at = haystack.indexOf(needle, at + needle.length);
  }
  return ranges;
}

function fileName(path: string) {
  return (path.split("/").at(-1) ?? path).replace(/\.(?:md|markdown)$/i, "");
}

function lines(document: ProjectDocument): Scope[] {
  const scopes: Scope[] = [];
  let offset = document.bodyStart;
  for (const line of document.text.slice(document.bodyStart).split("\n")) {
    scopes.push({ text: line, offset });
    offset += line.length + 1;
  }
  return scopes;
}

function blocks(document: ProjectDocument): Scope[] {
  const scopes: Scope[] = [];
  const body = document.text.slice(document.bodyStart);
  for (const match of body.matchAll(/[^\n](?:[\s\S]*?)(?=\n[ \t]*\n|$)/g))
    scopes.push({ text: match[0], offset: document.bodyStart + match.index });
  return scopes;
}

function sections(document: ProjectDocument): Scope[] {
  const scopes: Scope[] = [];
  const body = document.text.slice(document.bodyStart);
  const code = withoutCode(body);
  const starts = [
    0,
    ...[...code.matchAll(/^#{1,6}[ \t]/gm)].map((m) => m.index),
  ];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? body.length;
    if (end > start)
      scopes.push({
        text: body.slice(start, end),
        offset: document.bodyStart + start,
      });
  });
  return scopes;
}

const taskPattern = /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]?(.*)$/;

function tasks(document: ProjectDocument, done?: boolean): Scope[] {
  return lines(document).flatMap((line) => {
    const task = taskPattern.exec(line.text);
    if (!task) return [];
    const checked = task[1] !== " ";
    if (done !== undefined && checked !== done) return [];
    const text = task[2] ?? "";
    return [
      { text, offset: (line.offset ?? 0) + line.text.length - text.length },
    ];
  });
}

function propertyValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(propertyValues);
  if (value === null || value === undefined) return [];
  if (value instanceof Date) return [value.toISOString().slice(0, 10)];
  return [typeof value === "object" ? JSON.stringify(value) : String(value)];
}

/** Matches a node against plain scopes. Highlights come from content scopes. */
function matchScopes(
  node: SearchNode,
  scopes: Scope[],
  highlights?: SearchMatch[],
): boolean {
  switch (node.type) {
    case "term": {
      let found = false;
      for (const scope of scopes) {
        const ranges = termRanges(node, scope);
        if (!ranges.length) continue;
        found = true;
        if (scope.offset !== undefined) highlights?.push(...ranges);
      }
      return found;
    }
    case "and":
      return node.items.every((item) => matchScopes(item, scopes, highlights));
    case "or":
      return node.items
        .map((item) => matchScopes(item, scopes, highlights))
        .some(Boolean);
    case "not":
      return !matchScopes(node.item, scopes);
    default:
      // Operators and properties inside a narrowed value match its text.
      return matchScopes(
        node.type === "operator"
          ? node.item
          : { type: "term", text: node.name },
        scopes,
        highlights,
      );
  }
}

function matchesTag(node: SearchNode, tags: string[]): boolean {
  if (node.type !== "term")
    return matchScopes(
      node,
      tags.map((tag) => ({ text: tag })),
    );
  if (node.regex) {
    const pattern = new RegExp(
      node.regex.source,
      node.regex.flags.replace("g", ""),
    );
    return tags.some((tag) => pattern.test(tag));
  }
  const wanted = node.text.replace(/^#/, "").toLowerCase();
  return tags.some((tag) => {
    const name = tag.replace(/^#/, "").toLowerCase();
    return name === wanted || name.startsWith(`${wanted}/`);
  });
}

function matchDocument(
  node: SearchNode,
  document: ProjectDocument,
  highlights: SearchMatch[] | undefined,
): boolean {
  const content: Scope = {
    text: document.text.slice(document.bodyStart),
    offset: document.bodyStart,
  };
  switch (node.type) {
    case "term":
      return [
        matchScopes(node, [{ text: fileName(document.path) }]),
        matchScopes(node, [content], highlights),
      ].some(Boolean);
    case "and":
      return node.items.every((item) =>
        matchDocument(item, document, highlights),
      );
    case "or":
      return node.items
        .map((item) => matchDocument(item, document, highlights))
        .some(Boolean);
    case "not":
      return !matchDocument(node.item, document, undefined);
    case "property": {
      const properties = document.frontmatter ?? {};
      const key = Object.keys(properties).find(
        (name) => name.toLowerCase() === node.name.toLowerCase(),
      );
      if (key === undefined) return false;
      if (!node.item) return true;
      const values = propertyValues(properties[key]);
      if (
        node.item.type === "term" &&
        node.item.text === "null" &&
        !node.item.regex
      )
        return values.length === 0;
      return values.some((value) =>
        matchScopes(node.item as SearchNode, [{ text: value }]),
      );
    }
    case "operator": {
      const { item } = node;
      switch (node.operator) {
        case "file":
          return matchScopes(item, [{ text: fileName(document.path) }]);
        case "path":
          return matchScopes(item, [{ text: document.path }]);
        case "content":
          return matchScopes(item, [content], highlights);
        case "tag":
          return matchesTag(item, documentTags(document));
        case "line":
          return matchEach(item, lines(document), highlights);
        case "block":
          return matchEach(item, blocks(document), highlights);
        case "section":
          return matchEach(item, sections(document), highlights);
        case "task":
          return matchEach(item, tasks(document), highlights);
        case "task-todo":
          return matchEach(item, tasks(document, false), highlights);
        case "task-done":
          return matchEach(item, tasks(document, true), highlights);
      }
    }
  }
}

/** True when one scope (a line, block, section or task) matches the whole value. */
function matchEach(
  node: SearchNode,
  scopes: Scope[],
  highlights: SearchMatch[] | undefined,
) {
  let found = false;
  for (const scope of scopes) {
    const ranges: SearchMatch[] = [];
    if (!matchScopes(node, [scope], ranges)) continue;
    found = true;
    highlights?.push(...ranges);
  }
  return found;
}

export function searchDocuments(
  query: SearchNode,
  documents: readonly ProjectDocument[],
): SearchResult[] {
  return documents
    .flatMap((document) => {
      const matches: SearchMatch[] = [];
      if (!matchDocument(query, document, matches)) return [];
      matches.sort((a, b) => a.start - b.start || b.end - a.end);
      const merged: SearchMatch[] = [];
      for (const match of matches) {
        const last = merged.at(-1);
        if (last && match.start <= last.end)
          last.end = Math.max(last.end, match.end);
        else merged.push({ ...match });
      }
      return [{ document, matches: merged }];
    })
    .sort((a, b) =>
      fileName(a.document.path).localeCompare(fileName(b.document.path)),
    );
}
