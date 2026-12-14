import { encodeFilePath } from "./syntax.ts";

export interface AppDirective {
  name: string;
  attributes: Record<string, string>;
}

const directivePattern = /^::([A-Za-z][\w-]*)\{(.*)\}$/u;
const attributeName = /[A-Za-z_][\w-]*/uy;
const unquotedValue = /[^\s"}]+/uy;

/** Reads `key="value"` and `key=value` pairs. Anything else makes the whole list invalid. */
export function readTagAttributes(
  body: string,
): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  let cursor = 0;
  while (cursor < body.length) {
    if (/\s/u.test(body.charAt(cursor))) {
      cursor++;
      continue;
    }
    attributeName.lastIndex = cursor;
    const key = attributeName.exec(body)?.[0];
    if (!key || body[attributeName.lastIndex] !== "=") return;
    cursor = attributeName.lastIndex + 1;
    if (body[cursor] !== '"') {
      unquotedValue.lastIndex = cursor;
      const value = unquotedValue.exec(body)?.[0];
      if (!value) return;
      attributes[key] = value;
      cursor = unquotedValue.lastIndex;
      continue;
    }
    const start = ++cursor;
    while (cursor < body.length && body[cursor] !== '"') {
      if (body[cursor] === "\\") {
        cursor++;
        if (/[\r\n\u2028\u2029]/u.test(body.charAt(cursor))) return;
      }
      cursor++;
    }
    if (cursor >= body.length) return;
    attributes[key] = body.slice(start, cursor).replace(/\\(.)/gu, "$1");
    cursor++;
  }
  return attributes;
}

/** Reads a one-line app directive such as `::code-comment{title="…" file="…"}` (11). */
export function readAppDirective(raw: string): AppDirective | undefined {
  const match = directivePattern.exec(raw.trim());
  const name = match?.[1];
  const body = match?.[2];
  if (!name || body === undefined) return;
  const attributes = readTagAttributes(body);
  return attributes && { name, attributes };
}

export function directiveLine(value: string | undefined) {
  const line = Number(value);
  return Number.isInteger(line) && line > 0 ? line : undefined;
}

/**
 * The file a `code-comment` directive declares, as a link target (06 FM-02,
 * P-313). Its `file` is relative to the repository root, so the target
 * starts with `/`, and `start` becomes the `:line` suffix.
 */
export function appDirectiveFileTarget(raw: string): string | undefined {
  const directive = readAppDirective(raw);
  const { title, body, file, start } = directive?.attributes ?? {};
  if (directive?.name !== "code-comment" || !title || !body || !file) return;
  const path = encodeFilePath(file.replace(/^\/+/u, ""));
  const line = directiveLine(start);
  return path ? `/${path}${line ? `:${line}` : ""}` : undefined;
}

export function readIframePage(raw: string) {
  const trimmed = raw.trim();
  const iframeTag = /^\{%\s*iframe(\s[\s\S]*?)?\/?%\}$/u;
  const tag = iframeTag.exec(trimmed);
  if (!tag) return;
  const attributes = readTagAttributes(tag[1] ?? "");
  if (!attributes?.src) return;
  return {
    kind: "iframe" as const,
    src: attributes.src,
    height: attributes.height,
  };
}

/** The https page an `{% iframe %}` may show in a frame. */
export function framePageUrl(src: string): URL | undefined {
  try {
    const url = new URL(src);
    return url.protocol === "https:" && !url.username && !url.password
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}
