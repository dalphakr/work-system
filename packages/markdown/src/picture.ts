import { fromHtml } from "hast-util-from-html";
import type { PhrasingContent, Root, RootContent } from "mdast";
import { fileReference, safeUrl } from "./syntax.ts";

const startPicture = /^<picture[\t\n\f\r ]*>$/iu;
const endPicture = /^<\/picture[\t\n\f\r ]*>$/iu;
const sourceKeys = new Set(["srcSet", "media", "type", "sizes"]);
const imageKeys = new Set([
  "src",
  "alt",
  "title",
  "width",
  "height",
  "srcSet",
  "sizes",
]);
const whitespace = /^[\t\n\f\r ]*$/u;

// Project/attachment paths require the host's checked declaration and a view grant.
// Never resolve a relative src or srcset against the surrounding app or iframe URL.
function pictureWebUrl(value: unknown) {
  if (typeof value !== "string") return;
  const url = safeUrl(value, true);
  if (!url || !/^https?:\/\//iu.test(url)) return;
  try {
    const address = new URL(url);
    if (!address.username && !address.password) return url;
  } catch {
    return;
  }
}

function validDescriptor(descriptor: string) {
  if (!descriptor) return true;
  if (/^[1-9]\d*w$/u.test(descriptor))
    return Number.isSafeInteger(Number(descriptor.slice(0, -1)));
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)x$/u.test(descriptor)) return false;
  const value = Number(descriptor.slice(0, -1));
  return Number.isFinite(value) && value > 0;
}

type ResolveUrl = (value: unknown) => string | undefined;

function pictureSrcSet(value: unknown, resolve: ResolveUrl) {
  if (typeof value !== "string") return;
  const candidates: string[] = [];
  let source = value.trim();
  while (source) {
    const token = /^[^\t\n\f\r ]+/u.exec(source)?.[0] ?? "";
    const address = token.replace(/,$/u, "");
    if (address.endsWith(",")) return;
    const url = resolve(address);
    if (!url) return;
    source = source.slice(token.length).trimStart();
    const separator = source.indexOf(",");
    const descriptor = token.endsWith(",")
      ? ""
      : source.slice(0, separator < 0 ? undefined : separator).trim();
    if (!validDescriptor(descriptor)) return;
    candidates.push(descriptor ? `${url} ${descriptor}` : url);
    if (!token.endsWith(","))
      source = separator < 0 ? "" : source.slice(separator + 1).trimStart();
  }
  if (candidates.length) return candidates.join(", ");
}

const string = (value: unknown) =>
  typeof value === "string" ? value : undefined;
const dimension = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

export function readMarkdownPicture(raw: string) {
  return parsePicture(raw, pictureWebUrl);
}

function parsePicture(raw: string, resolve: ResolveUrl) {
  if (
    !/^\s*<picture[\t\n\f\r ]*>/iu.test(raw) ||
    !/<\/picture[\t\n\f\r ]*>\s*$/iu.test(raw)
  )
    return;
  const significant = <T extends { type: string }>(nodes: T[]) =>
    nodes.filter(
      (node) =>
        !(
          node.type === "text" &&
          "value" in node &&
          typeof node.value === "string" &&
          whitespace.test(node.value)
        ),
    );
  const roots = significant(fromHtml(raw, { fragment: true }).children);
  const [picture] = roots;
  if (
    roots.length !== 1 ||
    picture?.type !== "element" ||
    picture.tagName !== "picture"
  )
    return;
  const children = significant(picture.children);
  const fallback = children.pop();
  if (
    fallback?.type !== "element" ||
    fallback.tagName !== "img" ||
    !Object.keys(fallback.properties).every((key) => imageKeys.has(key))
  )
    return;
  const { src, srcSet, sizes, alt, title, width, height } = fallback.properties;
  const imageSrc = resolve(src);
  const imageSrcSet = pictureSrcSet(srcSet, resolve);
  if (!imageSrc || (srcSet !== undefined && !imageSrcSet)) return;
  const sources: {
    srcSet: string;
    media?: string;
    type?: string;
    sizes?: string;
  }[] = [];
  for (const child of children) {
    if (
      child.type !== "element" ||
      child.tagName !== "source" ||
      !Object.keys(child.properties).every((key) => sourceKeys.has(key))
    )
      return;
    const set = pictureSrcSet(child.properties.srcSet, resolve);
    if (!set) return;
    sources.push({
      srcSet: set,
      media: string(child.properties.media),
      type: string(child.properties.type),
      sizes: string(child.properties.sizes),
    });
  }
  return {
    sources,
    image: {
      src: imageSrc,
      srcSet: imageSrcSet,
      sizes: string(sizes),
      alt: string(alt) ?? "",
      title: string(title),
      width: dimension(width),
      height: dimension(height),
    },
  };
}

// CommonMark emits the tags as individual inline HTML nodes. Group only valid
// pictures, preserving the source spelling and the surrounding inline nodes.
export function groupPictureInlines(
  nodes: readonly PhrasingContent[],
  source: string,
  matches: (raw: string) => unknown = readMarkdownPicture,
) {
  const result: PhrasingContent[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const opening = nodes[i];
    if (!opening) continue;
    if (opening.type === "html" && startPicture.test(opening.value)) {
      for (let j = i + 1; j < nodes.length; j++) {
        const node = nodes[j];
        if (node?.type === "text" && whitespace.test(node.value)) continue;
        if (node?.type !== "html" || startPicture.test(node.value)) break;
        if (!endPicture.test(node.value)) continue;
        const start = opening.position?.start;
        const end = node.position?.end;
        if (start?.offset !== undefined && end?.offset !== undefined) {
          const value = source.slice(start.offset, end.offset);
          if (matches(value)) {
            result.push({ type: "html", value, position: { start, end } });
            i = j;
          }
        }
        break;
      }
      if (nodes[i] !== opening) continue;
    }
    result.push(opening);
  }
  return result;
}

// The browser selects an inert image token. Only the host resolves a project candidate.
const transparentPixel =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
export function readProjectPicture(raw: string) {
  const source = raw.trim();
  if (source.length > 8192) return;
  const candidates: { token: string; target: string; markdown?: string }[] = [];
  const picture = parsePicture(source, (value) => {
    if (typeof value !== "string") return;
    const target = value.trim();
    const external = pictureWebUrl(target);
    const file = fileReference(target);
    if (
      !external &&
      (!file ||
        file.line !== undefined ||
        file.path.startsWith("/") ||
        /[?#]/u.test(target) ||
        !/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/iu.test(file.path))
    )
      return;
    const ordinal = candidates.length;
    const token = `${transparentPixel}#picture-${ordinal}`;
    const markdown = external ? undefined : `picture:${ordinal}\n${source}`;
    if (markdown && markdown.length > 8192) return;
    candidates.push({ token, target, markdown });
    return token;
  });
  if (picture && candidates.some((item) => item.markdown))
    return { picture, candidates, source };
}

export function recognizedPicture(raw: string) {
  return readMarkdownPicture(raw) ?? readProjectPicture(raw);
}

// Decoding identifies a candidate. Authorization requires its exact declaration
// in the parsed parent at the permitted revision.
export function readPictureCandidate(markdown: string) {
  const prefix = /^picture:(0|[1-9]\d*)\n/u.exec(markdown);
  if (!prefix || markdown.length > 8192) return;
  const candidate = readProjectPicture(markdown.slice(prefix[0].length))
    ?.candidates[Number(prefix[1])];
  if (candidate?.markdown === markdown) return candidate.target;
}

export function declaredPictureCandidates(root: Root, source: string) {
  const declarations = new Map<string, string>();
  function collect(raw: string) {
    for (const item of readProjectPicture(raw)?.candidates ?? [])
      if (item.markdown) declarations.set(item.markdown, item.target);
  }
  function visit(node: Root | RootContent) {
    if (node.type === "html") collect(node.value);
    else if ("children" in node) {
      if (
        node.type === "paragraph" ||
        node.type === "heading" ||
        node.type === "tableCell" ||
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "delete" ||
        node.type === "link" ||
        node.type === "linkReference"
      ) {
        for (const child of groupPictureInlines(
          node.children,
          source,
          readProjectPicture,
        ))
          visit(child);
      } else node.children.forEach(visit);
    }
  }
  visit(root);
  return declarations;
}
