import {
  appDirectiveFileTarget,
  framePageUrl,
  readIframePage,
} from "@work-system/markdown/app-directive-syntax";
import { workMath } from "@work-system/markdown/math-syntax";
import {
  declaredPictureCandidates,
  readPictureCandidate,
} from "@work-system/markdown/picture";
import {
  sourceOf,
  visibleMarkdownBlocks,
  wikiParts,
} from "@work-system/markdown/syntax";
import { groupMarkdownToggles } from "@work-system/markdown/toggle";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { mathFromMarkdown } from "mdast-util-math";
import { frontmatter } from "micromark-extension-frontmatter";
import { CommandError } from "../../api.ts";
import { savedWidgetReference } from "./saved-widget.ts";

export function embedReference(markdown: string) {
  const value = markdown.trim();
  if (value.length > 8192)
    throw new CommandError("invalid_input", "Invalid embed.", 400);
  if (value.startsWith("picture:")) {
    const target = readPictureCandidate(markdown);
    if (!target)
      throw new CommandError(
        "invalid_input",
        "Invalid picture candidate.",
        400,
      );
    return { target, size: undefined };
  }
  const wiki = /^!\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]$/u.exec(value);
  if (wiki?.[1]) {
    const dimensions = /^(\d+)(?:x(\d+))?$/.exec(wiki[2] ?? "");
    return {
      target: wiki[1],
      size: dimensions
        ? {
            width: Number(dimensions[1]),
            ...(dimensions[2] && { height: Number(dimensions[2]) }),
          }
        : undefined,
    };
  }
  const tree = fromMarkdown(value);
  const p = tree.children[0];
  const image = p?.type === "paragraph" && p.children[0];
  if (
    tree.children.length === 1 &&
    p?.type === "paragraph" &&
    p.children.length === 1 &&
    image &&
    image.type === "image"
  )
    return { target: image.url, size: undefined };
  throw new CommandError("invalid_input", "Choose one Markdown embed.", 400);
}

/** Collect original embed spellings from rendered Markdown, excluding code and front matter. */
export function documentReferencesIn(source: string) {
  type Root = ReturnType<typeof fromMarkdown>;
  const root = fromMarkdown(source, {
    extensions: [frontmatter(["yaml"]), ...workMath()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"]), mathFromMarkdown()],
  });
  const embeds = new Set(declaredPictureCandidates(root, source).keys());
  const links = new Map<string, string>();
  const visit = (node: Root | Root["children"][number]) => {
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const raw = source.slice(start, end);
      // 06 FM-02 (P-313): a code-comment directive line declares its file.
      const directiveFile =
        node.type === "paragraph" ? appDirectiveFileTarget(raw) : undefined;
      if (node.type === "paragraph" && savedWidgetReference(raw))
        embeds.add(raw);
      else if (directiveFile) links.set(directiveFile, raw);
      else if (node.type === "image") embeds.add(raw);
      else if (node.type === "link" && node.url) links.set(node.url, raw);
      else if (node.type === "text")
        for (const part of wikiParts(node, source)) {
          if (typeof part === "string") continue;
          if (part.image) embeds.add(part.raw);
          else links.set(`[[${part.path}]]`, part.raw);
        }
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(root);
  return { embeds, links };
}

export function documentEmbeds(source: string) {
  return documentReferencesIn(source).embeds;
}

/** Only rendered iframe directives in the saved Markdown source authorize File pages. */
export function documentFramePages(source: string) {
  const root = fromMarkdown(source, {
    extensions: [frontmatter(["yaml"]), ...workMath()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"]), mathFromMarkdown()],
  });
  const pages = new Set<string>();
  function blocks(nodes: typeof root.children) {
    for (const node of visibleMarkdownBlocks(
      groupMarkdownToggles(nodes, source),
      source,
    )) {
      if (node.type === "paragraph") {
        const page = readIframePage(sourceOf(source, node));
        const url = page && framePageUrl(page.src);
        if (url) pages.add(url.href);
      } else if (
        node.type === "blockquote" ||
        node.type === "list" ||
        node.type === "listItem" ||
        node.type === "footnoteDefinition"
      ) {
        blocks(node.children);
      }
    }
  }
  blocks(root.children);
  return pages;
}
