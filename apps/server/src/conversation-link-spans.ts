import { remarkWorkMath } from "@work-system/markdown/math-syntax";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkWorkMath);

// Cheap filter before parsing: every conversation address has one of these.
export const conversationAddressHintPattern =
  "thread://|#/(?:thread|channel)/|/threads/|worksystem://";
export const conversationAddressHint = new RegExp(
  conversationAddressHintPattern,
  "i",
);

export type Conversation = { kind: "thread" | "channel"; id: string };

type LinkSpan = {
  kind: "link";
  start: number;
  end: number;
  labelStart: number | undefined;
  labelEnd: number | undefined;
  key: string;
  url: string;
};
type DefinitionSpan = {
  kind: "definition";
  start: number;
  end: number;
  target: Conversation;
};
export type ConversationSpan = LinkSpan | DefinitionSpan;

function decoded(id: string) {
  try {
    return decodeURIComponent(id);
  } catch {
    // Points nowhere, so it is hidden like any missing conversation.
    return "";
  }
}

// 01 T-10: a thread reference, or a thread or channel location address
// (`{server}/#/thread/{id}`, `{server}/#/channel/{id}`, `{server}/threads/{id}`,
// or relative `/#/thread/{id}`, `/#/channel/{id}`, `/threads/{id}`).
// The host is not compared because a copied link carries whichever server
// address the copying device used.
function conversationOf(url: string): Conversation | undefined {
  const reference = /^thread:\/\/([^/?#]+)\/?$/i.exec(url);
  if (reference) return { kind: "thread", id: decoded(reference[1] ?? "") };
  let address: URL;
  try {
    address =
      url.startsWith("/") || url.startsWith("#/")
        ? new URL(url, "https://relative.invalid")
        : new URL(url);
  } catch {
    return;
  }
  if (address.protocol === "worksystem:") {
    const inner = address.searchParams.get("url");
    if (inner && !/^worksystem:/i.test(inner)) return conversationOf(inner);
    return;
  }
  if (address.protocol !== "http:" && address.protocol !== "https:") return;
  const location = /^#\/(thread|channel)\/([^/?#]+)\/?$/i.exec(address.hash);
  if (location)
    return {
      kind: location[1]?.toLowerCase() === "thread" ? "thread" : "channel",
      id: decoded(location[2] ?? ""),
    };
  const path = /^\/threads\/([^/]+)(?:\/|$)/i.exec(address.pathname);
  if (path) return { kind: "thread", id: decoded(path[1] ?? "") };
}

const keyOf = ({ kind, id }: Conversation) => `${kind}:${id}`;

// Every written conversation link and conversation link definition. Bare and
// angle-bracket autolinks show their address, which names no conversation content.
export function conversationSpans(
  source: string,
  found: Map<string, Conversation>,
): ConversationSpan[] {
  const doc = parser.parse(source);
  type Node = typeof doc | (typeof doc.children)[number];
  const definitions = new Map<string, string>();
  const spans: ConversationSpan[] = [];
  const collectDefinitions = (node: Node) => {
    if (node.type === "definition") {
      // CommonMark 4.7: when multiple definitions share an identifier, the first wins.
      if (!definitions.has(node.identifier))
        definitions.set(node.identifier, node.url);
      const target = conversationOf(node.url);
      if (
        target &&
        node.position?.start.offset !== undefined &&
        node.position?.end.offset !== undefined
      ) {
        spans.push({
          kind: "definition",
          target,
          start: node.position.start.offset,
          end: node.position.end.offset,
        });
      }
    }
    if ("children" in node)
      for (const child of node.children) collectDefinitions(child);
  };
  collectDefinitions(doc);
  const visit = (node: Node) => {
    if (node.type === "link" || node.type === "linkReference") {
      const url =
        node.type === "link" ? node.url : definitions.get(node.identifier);
      const target = url === undefined ? undefined : conversationOf(url);
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (
        target &&
        url !== undefined &&
        start !== undefined &&
        end !== undefined &&
        source[start] === "["
      ) {
        const key = keyOf(target);
        found.set(key, target);
        spans.push({
          kind: "link",
          start,
          end,
          labelStart: node.children[0]?.position?.start.offset,
          labelEnd: node.children.at(-1)?.position?.end.offset,
          key,
          url,
        });
      }
      return;
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(doc);
  return spans;
}
