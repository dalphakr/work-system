import { parse } from "yaml";
import { resolveWikiFile } from "./syntax.ts";

/** A project Markdown document read for query and base blocks (06 FM-02, stage 4). */
export interface ProjectDocument {
  path: string;
  text: string;
  /** The YAML properties, or null without a valid property block (06 FM-06). */
  frontmatter: Record<string, unknown> | null;
  /** Offset of the body after the property block. */
  bodyStart: number;
  /** Body tags with `#`, in order. Property `tags` are read from `frontmatter`. */
  tags: string[];
  links: { link: string; display: string }[];
  embeds: { link: string; display: string }[];
}

const frontmatterPattern = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
// A tag needs one character that is not a digit: `#26` is a GitHub reference.
const tagPattern =
  /(?<![\p{L}\p{N}_&/#])#((?=[\p{L}\p{N}_/-]*[\p{L}_/-])[\p{L}\p{N}_/-]+)/gu;
const wikiPattern = /(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Replaces code with spaces so tags and links inside it are not read. */
export function withoutCode(text: string) {
  return text
    .replace(
      /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[^\n]*|$)/gm,
      (code) => code.replace(/[^\n]/g, " "),
    )
    .replace(/(`+)[^\n]*?\1/g, (code) => " ".repeat(code.length));
}

export function readProjectDocument(
  path: string,
  text: string,
): ProjectDocument {
  const match = frontmatterPattern.exec(text);
  let frontmatter: Record<string, unknown> | null = null;
  if (match) {
    try {
      const value: unknown = parse(match[1] ?? "");
      if (isRecord(value)) frontmatter = value;
    } catch {
      // Invalid YAML leaves the document without properties, as in FM-06.
    }
  }
  const bodyStart = match ? match[0].length : 0;
  const body = withoutCode(text.slice(bodyStart));
  const tags = [...body.matchAll(tagPattern)].map((tag) => `#${tag[1]}`);
  const links: ProjectDocument["links"] = [];
  const embeds: ProjectDocument["embeds"] = [];
  for (const [, embed, target = "", alias] of body.matchAll(wikiPattern)) {
    const link = target.trim();
    const entry = { link, display: alias?.trim() || link };
    (embed ? embeds : links).push(entry);
  }
  return { path, text, frontmatter, bodyStart, tags, links, embeds };
}

/** All tags of a document with `#`: property tags first, then body tags. */
export function documentTags(document: ProjectDocument) {
  const value = document.frontmatter?.tags;
  const listed = Array.isArray(value) ? value : value == null ? [] : [value];
  return [
    ...listed.map((tag) => `#${String(tag).replace(/^#/, "")}`),
    ...document.tags,
  ];
}

export function resolveDocumentLink(
  link: string,
  from: string,
  files: readonly string[],
) {
  const target = link.split("#")[0] ?? "";
  if (!target) return null;
  return resolveWikiFile(target, { files, documentPath: from })?.path ?? null;
}
