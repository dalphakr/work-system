import { relativeFilePath } from "@work-system/protocol/projects";
import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { workMath } from "./math-syntax.ts";
import { parseParagraphChildren } from "./paragraph-children.ts";
import {
  fileFragmentPosition,
  fileReference,
  isBareWikiName,
  matchWikiPath,
  wikiParts,
} from "./syntax.ts";

export type FileMentionToken = {
  key: string;
  path: string;
  wiki: boolean;
  bareWikiTarget?: string;
  project?: string;
  absoluteLocalPath?: true;
  line?: number;
  start: number;
  end: number;
};
/** Entries are ordered by their zero-based ordinal. start/end are UTF-16 source offsets (end exclusive). */
export function fileMentionTokens(body: string, origin?: string) {
  const tokens: FileMentionToken[] = [];
  if (!body.includes("[") && !body.includes("【") && !body.includes("<"))
    return tokens;
  const tree = parseParagraphChildren(body, (text) =>
    fromMarkdown(text, {
      extensions: workMath(),
      mdastExtensions: [mathFromMarkdown()],
    }),
  );
  function add(
    raw: string,
    wiki: boolean,
    at: number,
    end: number,
    citationLine?: number,
  ) {
    let path = raw,
      project: string | undefined;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw.startsWith("/projects/")) {
      if (!origin && !raw.startsWith("/projects/")) return;
      try {
        const base = origin ?? "http://localhost";
        const url = new URL(raw, base);
        const match = /^\/projects\/([^/]+)\/files\/(.+)$/.exec(url.pathname);
        if (url.origin !== base || !match?.[1] || !match[2]) return;
        project = decodeURIComponent(match[1]);
        path = decodeURIComponent(match[2]);
        const line = /^#L([1-9]\d*)(?:-L[1-9]\d*)?$/.exec(url.hash);
        if (line) citationLine = Number(line[1]);
      } catch {
        return;
      }
    }
    const file = fileReference(path);
    if (!file) return;
    path = file.path.replace(/^\/+/, "").replace(/^\.\//, "");
    if (!relativeFilePath.safeParse(path).success) return;
    const parsedLine = citationLine ?? file.line;
    const line =
      parsedLine && Number.isSafeInteger(parsedLine) && parsedLine > 0
        ? parsedLine
        : undefined;
    tokens.push({
      key: JSON.stringify([wiki, raw, line ?? null]),
      wiki,
      ...(wiki &&
        !project &&
        isBareWikiName(file.path) && { bareWikiTarget: raw }),
      ...(!project &&
        file.path.startsWith("/") && { absoluteLocalPath: true as const }),
      path,
      project,
      line,
      start: at,
      end,
    });
  }
  function visit(node: typeof tree | (typeof tree.children)[number]) {
    const start = node.position?.start.offset ?? 0;
    if (node.type === "link" || node.type === "image") {
      add(node.url, false, start, node.position?.end.offset ?? start);
      return;
    }
    if (node.type === "text") {
      let cursor = start;
      for (const part of wikiParts(node, body)) {
        if (typeof part !== "string") {
          let at = body.indexOf(part.raw, cursor);
          while (at >= 0) {
            let escapes = 0;
            for (let i = at - 1; i >= start && body[i] === "\\"; i--) escapes++;
            if (escapes % 2 === 0) break;
            at = body.indexOf(part.raw, at + part.raw.length);
          }
          add(
            part.path,
            true,
            Math.max(cursor, at),
            Math.max(cursor, at) + part.raw.length,
          );
          cursor = Math.max(cursor, at) + part.raw.length;
        } else {
          for (const m of part.matchAll(/【F:([^†】]+)†L(\d+)(?:-L\d+)?】/gu)) {
            const at = body.indexOf(m[0], cursor);
            if (m[1])
              add(
                m[1],
                false,
                Math.max(cursor, at),
                Math.max(cursor, at) + m[0].length,
                Number(m[2]),
              );
            cursor = Math.max(cursor, at) + m[0].length;
          }
        }
      }
    }
    if ("children" in node) for (const child of node.children) visit(child);
  }
  visit(tree);
  return tokens;
}

/** For selections already bound to this body and authorized by the caller.
 * A saved bare wiki name can refer to a Markdown alias that has since changed.
 * New selections must be resolved against the readable files at write time.
 */
export function matchesStoredFileMention(
  token: FileMentionToken | undefined,
  selection: { path: string; line?: number },
): boolean {
  if (!token) return false;
  const line =
    token.line ??
    (token.bareWikiTarget
      ? fileFragmentPosition(token.bareWikiTarget, selection.path).line
      : undefined);
  if (
    line !== undefined &&
    selection.line !== undefined &&
    line !== selection.line
  )
    return false;
  if (!token.wiki) return token.path === selection.path;
  if (token.bareWikiTarget && /\.(?:md|markdown)$/i.test(selection.path))
    return true;
  return matchWikiPath(token.path, [selection.path]) === selection.path;
}
