import { relativeFilePath } from "@work-system/protocol/projects";
import type { Nodes, RootContent } from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseDocument } from "yaml";
import { readEvidenceAccordion } from "./evidence-accordion.ts";
import { remarkWorkMath } from "./math-syntax.ts";
import { parseParagraphChildren } from "./paragraph-children.ts";
import { isTagBlock, sourceOf, visibleMarkdownBlocks } from "./syntax.ts";
import { groupMarkdownToggles, readMarkdownToggle } from "./toggle.ts";

const parser = unified().use(remarkParse).use(remarkFrontmatter);
const displayParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkWorkMath);
const identifier = /^[A-Za-z_][\w]*$/u;

export type DocumentQueryValue = string | number | boolean | null;
export type DocumentQueryVariables = Readonly<
  Record<string, DocumentQueryValue>
>;
export interface DocumentDropdown {
  id: string;
  data: string;
  valueColumn: string;
  labelColumn?: string;
  title?: string;
  start: number;
  end: number;
}
export interface DocumentDropdownOption {
  value: string | number | boolean;
  label: string;
}
export interface DocumentQueryBlock {
  name: string;
  sql: string;
  connection?: string;
  dependencies: string[];
  sourceSql: string;
  requiresCompilation: boolean;
}
interface Declaration {
  name: string;
  sql: string;
  start: number;
  connection?: string;
  error?: string;
}

/** A standalone Evidence table referencing a named query in this document. */
export function readDocumentQueryTable(raw: string): string | undefined {
  const match =
    /^\{%\s*table\s+data\s*=\s*(?:"([A-Za-z_]\w*)"|'([A-Za-z_]\w*)'|([A-Za-z_]\w*))\s*\/%\}$/u.exec(
      raw.trim(),
    );
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

export interface DocumentQueryInlineValue {
  data: string;
  value: string;
}

export interface DocumentQueryBigValue extends DocumentQueryInlineValue {
  title?: string;
}

export interface DocumentMetricBigValue {
  metric: string;
  title?: string;
}

export interface DocumentQueryBarChart {
  data: string;
  x: string;
  y: string;
  title?: string;
}

export interface DocumentQueryChart extends DocumentQueryBarChart {
  type: "bar" | "line" | "area";
}

function readDisplayFields(
  raw: string,
  kind: "big_value" | `${DocumentQueryChart["type"]}_chart` | "value",
  names: readonly string[],
) {
  const source = raw.trim();
  const tag = /^\{%\s*([a-z_]+)(?=\s)/u.exec(source);
  if (tag?.[1] !== kind || !source.endsWith("/%}")) return undefined;
  const attribute =
    /^\s+([a-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z_]\w*))/u;
  const fields = new Map<string, string>();
  let body = source.slice(tag[0].length, -3).trimEnd();
  while (body) {
    const field = attribute.exec(body);
    if (!field) return undefined;
    const key = field[1];
    const value = field[2] ?? field[3] ?? field[4];
    if (!key || !names.includes(key) || value === undefined || fields.has(key))
      return undefined;
    fields.set(key, value);
    body = body.slice(field[0].length);
  }
  return fields;
}

/** Read a sentence-level reference to a column of a named result. */
export function readDocumentQueryInlineValue(
  raw: string,
): DocumentQueryInlineValue | undefined {
  const fields = readDisplayFields(raw, "value", ["data", "value"]);
  const data = fields?.get("data");
  const value = fields?.get("value");
  if (data && value && identifier.test(data) && identifier.test(value))
    return { data, value };
}

/** Display a column of a named result. */
export function readDocumentQueryBigValue(
  raw: string,
): DocumentQueryBigValue | undefined {
  const fields = readDisplayFields(raw, "big_value", [
    "data",
    "value",
    "title",
  ]);
  const data = fields?.get("data");
  const value = fields?.get("value");
  if (!data || !value || !identifier.test(data) || !identifier.test(value))
    return undefined;
  const title = fields?.get("title");
  return title === undefined ? { data, value } : { data, value, title };
}

export function readDocumentMetricBigValue(
  raw: string,
): DocumentMetricBigValue | undefined {
  if (!raw.trimStart().startsWith("{%")) return undefined;
  const fields = readDisplayFields(raw, "big_value", ["metric", "title"]);
  const metric = fields?.get("metric");
  if (!metric || !identifier.test(metric) || !isTagBlock(raw)) return undefined;
  const title = fields?.get("title");
  return title === undefined ? { metric } : { metric, title };
}

/** Find Metric displays in the current Markdown, skipping code and hidden blocks. */
export function parseDocumentMetricBigValues(
  source: string,
): DocumentMetricBigValue[] {
  const displays: DocumentMetricBigValue[] = [];

  function readBlocks(nodes: RootContent[], markdown: string) {
    for (const node of visibleMarkdownBlocks(
      groupMarkdownToggles(nodes, markdown),
      markdown,
    )) {
      if (node.type === "paragraph") {
        const display = readDocumentMetricBigValue(sourceOf(markdown, node));
        if (display) displays.push(display);
      } else if (node.type === "html") {
        const toggle = readMarkdownToggle(node.value);
        if (toggle) readDocument(toggle.body);
        else {
          const accordion = readEvidenceAccordion(node.value);
          for (const item of accordion?.items ?? []) readDocument(item.body);
        }
      } else if (
        node.type === "list" ||
        node.type === "listItem" ||
        node.type === "blockquote"
      ) {
        readBlocks(node.children, markdown);
      }
    }
  }

  function readDocument(markdown: string) {
    const tree = parseParagraphChildren(
      markdown,
      (text) => displayParser.parse(text),
      true,
    );
    readBlocks(tree.children, markdown);
  }

  readDocument(source);
  return displays;
}

/** Plot a column or its sum from a named result. */
function readChartFields(raw: string, type: DocumentQueryChart["type"]) {
  const fields = readDisplayFields(raw, `${type}_chart`, [
    "data",
    "x",
    "y",
    "title",
  ]);
  const data = fields?.get("data");
  const x = fields?.get("x");
  const y = fields?.get("y");
  if (
    !data ||
    !x ||
    !y ||
    !identifier.test(data) ||
    !identifier.test(x) ||
    !(identifier.test(y) || /^sum\([A-Za-z_]\w*\)$/iu.test(y))
  )
    return undefined;
  const title = fields?.get("title");
  return title === undefined ? { data, x, y } : { data, x, y, title };
}

export function readDocumentQueryBarChart(
  raw: string,
): DocumentQueryBarChart | undefined {
  return readChartFields(raw, "bar");
}

export function readDocumentQueryChart(
  raw: string,
): DocumentQueryChart | undefined {
  const type = /^\s*\{%\s*(bar|line|area)_chart(?=\s)/u.exec(raw)?.[1];
  if (type !== "bar" && type !== "line" && type !== "area") return undefined;
  const chart = readChartFields(raw, type);
  return chart && { ...chart, type };
}

export function parseDocumentQueries(source: string) {
  const blocks: Declaration[] = [];
  const inputs = new Set<string>();
  const dropdowns: DocumentDropdown[] = [];
  const repeatedInputs = new Set<string>();
  const byName = new Map<string, Declaration>();
  let properties: unknown;
  const containers: string[] = [];
  const tree = parser.parse(source);
  const toggles = /<\/(?:toggle|details)>/iu.test(source)
    ? groupMarkdownToggles(
        parseParagraphChildren(
          source,
          (text) => (text === source ? tree : parser.parse(text)),
          true,
        ).children,
        source,
      ).filter((node) => node.type === "html" && readMarkdownToggle(node.value))
    : [];

  function visit(node: Nodes, nested: boolean) {
    if (node.type === "yaml") {
      const yaml = parseDocument(node.value);
      if (!yaml.errors.length) {
        try {
          properties = yaml.toJS({ maxAliasCount: 0 });
        } catch {
          properties = undefined;
        }
      }
      return;
    }
    if (node.type === "paragraph") {
      const raw = source.slice(
        node.position?.start.offset,
        node.position?.end.offset,
      );
      // A CommonMark paragraph can contain several standalone Markdoc tags.
      const tags =
        /^[ \t]*\{%\s*(\/?)([a-z][\w-]*)\b((?:(?!%\})[\s\S])*?)\s*(\/?)%\}[ \t]*\r?$/gmu;
      for (const tag of raw.matchAll(tags)) {
        const at = (node.position?.start.offset ?? 0) + tag.index;
        if (
          node.children.some(
            (child) =>
              child.type === "inlineCode" &&
              at >= (child.position?.start.offset ?? Infinity) &&
              at < (child.position?.end.offset ?? 0),
          )
        )
          continue;
        const kind = tag[2];
        if (!kind) continue;
        if (tag[1]) {
          if (!nested && containers.at(-1) === kind) containers.pop();
          continue;
        }
        if (!nested && !tag[4]) containers.push(kind);
        if (
          ![
            "dropdown",
            "button_group",
            "date_range",
            "date_input",
            "text_input",
            "slider",
            "checkbox",
          ].includes(kind)
        )
          continue;
        const attrs =
          /(?:^|\s)([a-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/gu;
        const fields = new Map<string, string>();
        for (const attr of (tag[3] ?? "").matchAll(attrs)) {
          const value = attr[2] ?? attr[3] ?? attr[4];
          if (attr[1] && value !== undefined) fields.set(attr[1], value);
        }
        const id = fields.get("id");
        if (id && identifier.test(id)) {
          if (inputs.has(id)) repeatedInputs.add(id);
          inputs.add(id);
          const data = fields.get("data");
          const valueColumn = fields.get("value_column");
          if (kind === "dropdown" && tag[4] && data && valueColumn)
            dropdowns.push({
              id,
              data,
              valueColumn,
              start: at,
              end: at + tag[0].trimEnd().length,
              labelColumn: fields.get("label_column"),
              title: fields.get("title"),
            });
        }
      }
      return;
    }
    if (node.type === "code" && node.lang === "sql" && node.meta) {
      const [name, ...attrs] = node.meta.trim().split(/\s+/u);
      if (!name || !identifier.test(name)) return;
      const connection =
        /^connection=(?:"([^"]+)"|'([^']+)'|([^\s"']+))$/u.exec(
          attrs.join(" "),
        );
      const block: Declaration = {
        name,
        sql: node.value,
        start: node.position?.start.offset ?? 0,
        connection: connection?.[1] ?? connection?.[2] ?? connection?.[3],
      };
      if (
        nested ||
        containers.length ||
        toggles.some(
          (node) =>
            node.position &&
            block.start > (node.position.start.offset ?? Infinity) &&
            block.start < (node.position.end.offset ?? 0),
        )
      )
        block.error = "Define named queries at the document root.";
      else if (attrs.length && !connection)
        block.error = "Invalid query attributes.";
      const previous = byName.get(name);
      if (previous)
        previous.error = block.error = `Duplicate query name: ${name}`;
      byName.set(name, block);
      blocks.push(block);
    } else if ("children" in node) {
      for (const child of node.children)
        visit(child, nested || node.type !== "root");
    }
  }
  for (const node of visibleMarkdownBlocks(tree.children, source))
    visit(node, false);
  return {
    blocks,
    byName,
    inputs,
    properties,
    dropdowns: dropdowns.filter((input) => !repeatedInputs.has(input.id)),
  };
}

function quote(value: DocumentQueryValue): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string" || value.includes("\0"))
    throw new Error("Invalid query value.");
  const text = value.replaceAll("'", "''");
  return text.includes("\\")
    ? `E'${text.replaceAll("\\", "\\\\")}'`
    : `'${text}'`;
}

function fallbackValue(text: string): DocumentQueryValue {
  if (/^'(?:[^']|'')*'$/u.test(text))
    return text.slice(1, -1).replaceAll("''", "'");
  const parsed: unknown = JSON.parse(text);
  if (
    parsed === null ||
    ["string", "number", "boolean"].includes(typeof parsed)
  )
    return scalar(parsed);
  throw new Error("Invalid query default.");
}

function scalar(value: unknown): DocumentQueryValue {
  if (value == null) return null;
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  )
    return value;
  throw new Error("Expected a scalar query value.");
}

// Consume SQL literals, identifiers and comments before looking for template markers.
const sqlToken =
  /(?:[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\r\n]*|\$(?<dollar>[A-Za-z_]\w*|)\$[\s\S]*?\$\k<dollar>\$)|\/\*|\{\{|\[\[|\]\]/gu;

type ParsedDocument = ReturnType<typeof parseDocumentQueries>;
// The caller answers each shared reference with the file's text, undefined
// when the file is missing, or null to keep the reference as written.
type SharedQuerySteps<T> = Generator<string, T, string | undefined | null>;

// Each yield is an actual shared reference reached from the selected block.
// Both the in-memory renderer and the source-bound reader use this traversal.
function* querySteps(
  document: ParsedDocument,
  name: string,
  variables: DocumentQueryVariables,
  observeInput?: (id: string, value: DocumentQueryValue) => void,
): SharedQuerySteps<DocumentQueryBlock> {
  const dependencies = new Set<string>();
  const compiled = new Map<string, string>();
  let requiresCompilation = false;
  function* compile(
    current: string,
    stack: string[],
  ): SharedQuerySteps<string> {
    if (stack.includes(current))
      throw new Error(
        `Circular query reference: ${[...stack, current].join(" → ")}`,
      );
    const cached = compiled.get(current);
    if (cached !== undefined) return cached;
    const block = document.byName.get(current);
    if (!block || block.error)
      throw new Error(block?.error ?? `Unknown query: ${current}`);
    const pattern = new RegExp(sqlToken);
    const sql = block.sql;
    let pos = 0;
    function* section(conditional: boolean): SharedQuerySteps<{
      text: string;
      hasValue: boolean;
    }> {
      let text = "";
      let hasValue = false;
      for (;;) {
        if (text.length > 65536)
          throw new Error("Document query exceeds the SQL length limit.");
        pattern.lastIndex = pos;
        const token = pattern.exec(sql);
        if (!token) {
          if (conditional) throw new Error("Unclosed query condition.");
          text += sql.slice(pos);
          return { text, hasValue };
        }
        text += sql.slice(pos, token.index);
        pos = pattern.lastIndex;
        if (token[0] === "]]") {
          if (!conditional)
            throw new Error("Unexpected end of query condition.");
          return { text, hasValue };
        }
        if (token[0] === "[[") {
          requiresCompilation = true;
          const child = yield* section(true);
          if (child.hasValue) {
            text += child.text;
            hasValue = true;
          }
        } else if (token[0] === "/*") {
          const comments = /\/\*|\*\//gu;
          comments.lastIndex = pos;
          let depth = 1;
          while (depth > 0) {
            const next = comments.exec(sql);
            if (!next) throw new Error("Unclosed SQL comment.");
            depth += next[0] === "/*" ? 1 : -1;
          }
          pos = comments.lastIndex;
          text += sql.slice(token.index, pos);
        } else if (token[0] === "{{") {
          requiresCompilation = true;
          const end = sql.indexOf("}}", pos);
          if (end < 0) throw new Error("Unclosed query variable.");
          const expression = sql.slice(pos, end).trim();
          pos = end + 2;
          const shared = /^"(\/[^"]*)"$/u.exec(expression)?.[1];
          if (shared) {
            const path = shared.slice(1);
            if (
              !relativeFilePath.safeParse(path).success ||
              !relativeFilePath.safeParse(`${path}.sql`).success ||
              path.endsWith(".sql")
            )
              throw new Error("Invalid shared query path.");
            const child = yield shared;
            if (child === null) text += sql.slice(token.index, pos);
            else if (child === undefined)
              throw new Error(`Shared query not found: ${shared}`);
            else if (child.includes("{{") || child.includes("}}"))
              throw new Error("Shared queries can't use page variables.");
            else text += `(${child.trim().replace(/;$/u, "")}\n)`;
          } else if (document.byName.has(expression)) {
            text += `(${(yield* compile(expression, [...stack, current]))
              .trim()
              .replace(/;$/u, "")}\n)`;
          } else {
            const variable =
              /^(\$?[A-Za-z_]\w*(?:\.[A-Za-z_0-9]\w*)*)(?:\s*\|\s*([\s\S]+))?$/u.exec(
                expression,
              );
            const key = variable?.[1];
            if (!key) throw new Error("Invalid query variable.");
            let value: DocumentQueryValue;
            if (key.startsWith("$")) {
              let field: unknown = document.properties;
              for (const part of key.slice(1).split(".")) {
                field =
                  field &&
                  typeof field === "object" &&
                  Object.hasOwn(field, part)
                    ? Reflect.get(field, part)
                    : null;
              }
              value = scalar(field);
            } else {
              if (!document.inputs.has(key))
                throw new Error(`Unknown query input: ${key}`);
              dependencies.add(key);
              value = Object.hasOwn(variables, key)
                ? scalar(variables[key])
                : null;
            }
            if ((value === null || value === "") && variable?.[2])
              value = fallbackValue(variable[2].trim());
            if (!key.startsWith("$")) observeInput?.(key, value);
            hasValue ||= value !== null && value !== "";
            text += quote(value);
          }
        } else text += token[0];
      }
    }
    const result = (yield* section(false)).text;
    if (result.length > 65536)
      throw new Error("Document query exceeds the SQL length limit.");
    compiled.set(current, result);
    return result;
  }
  const sql = yield* compile(name, []);
  const declaration = document.byName.get(name);
  if (!declaration) throw new Error(`Unknown query: ${name}`);
  return {
    name,
    sql,
    sourceSql: declaration.sql,
    requiresCompilation,
    connection: declaration.connection,
    dependencies: [...dependencies],
  };
}

/** Values that a filter can truthfully display before the reader makes a choice.
 * A default belongs to a use in SQL, so two uses need not agree. Never send
 * these labels back to the server as user-selected query variables. */
export function documentDropdownDefaults(document: ParsedDocument) {
  const seen = new Map<string, DocumentQueryValue>();
  if (!document.dropdowns.length) return seen;
  for (const block of document.blocks) {
    if (block.error || !block.sql.includes("{{")) continue;
    const applied = new Map<string, DocumentQueryValue>();
    try {
      const steps = querySteps(document, block.name, {}, (id, value) => {
        if (applied.has(id) && applied.get(id) !== value) applied.set(id, null);
        else applied.set(id, value);
      });
      // Shared SQL cannot use document inputs. Leave it unresolved as in
      // compileDocumentQuery, without fetching any project resources.
      let step = steps.next();
      while (!step.done) step = steps.next(null);
    } catch {
      // An invalid block has its own inline error, not an active filter.
      continue;
    }
    for (const [id, value] of applied)
      if (seen.has(id) && seen.get(id) !== value) seen.set(id, null);
      else seen.set(id, value);
  }
  for (const [id, value] of seen)
    if (value === null || value === "") seen.delete(id);
  return seen;
}

/**
 * Compiles a named query in memory. Without `sharedSql`, shared SQL references
 * stay as written: the server or File host reads them from the document's
 * source when it runs the query (08 EV-05, EV-13).
 */
export function compileDocumentQuery(
  document: ParsedDocument,
  name: string,
  variables: DocumentQueryVariables = {},
  sharedSql?: ReadonlyMap<string, string>,
): DocumentQueryBlock {
  const steps = querySteps(document, name, variables);
  let step = steps.next();
  while (!step.done)
    step = steps.next(sharedSql ? sharedSql.get(step.value) : null);
  return step.value;
}

// The caller binds the reader to the current member, parent and source revision.
// It returns undefined when the file is absent or inaccessible.
export async function compileDocumentQueryWithFiles(
  document: ParsedDocument,
  name: string,
  variables: DocumentQueryVariables,
  readProjectSql?: (path: string) => Promise<string | undefined>,
): Promise<DocumentQueryBlock> {
  const files = new Map<string, string | undefined>();
  const steps = querySteps(document, name, variables);
  let step = steps.next();
  while (!step.done) {
    if (!readProjectSql)
      throw new Error("Shared queries are available in project channels.");
    const path = `${step.value.slice(1)}.sql`;
    if (!files.has(path)) files.set(path, await readProjectSql(path));
    step = steps.next(files.get(path));
  }
  return step.value;
}
