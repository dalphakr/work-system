import {
  type AgentTool,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import type { PiToolContext } from "./context.ts";

const fetchInput = Type.Object({
  url: Type.String({ description: "The http or https URL to open" }),
});
// A page larger than this is cut before it is turned into text.
const maxDownloadBytes = 5 * 1024 * 1024;
const fetchTimeoutMs = 30_000;

const hidden = new Set([
  "head",
  "script",
  "style",
  "noscript",
  "svg",
  "template",
]);
const breaks = new Set([
  "br",
  "p",
  "div",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

function readableLink(element: DefaultTreeAdapterTypes.Element, base: URL) {
  const href = element.attrs.find((attr) => attr.name === "href")?.value.trim();
  if (!href) return;
  const target = URL.parse(href, base);
  if (
    !target ||
    !["http:", "https:", "mailto:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    return;
  return href
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll(/\s/gu, encodeURIComponent);
}

/** Extract text without executing markup or reparsing text as HTML. */
export function pageText(html: string, base: URL) {
  // Use an explicit stack so deeply nested documents never recurse in this walk.
  const stack: (DefaultTreeAdapterTypes.Node | string)[] = [parse(html)];
  const text: string[] = [];
  while (stack.length) {
    const node = stack.pop();
    if (typeof node === "string") {
      text.push(node);
      continue;
    }
    if (!node) continue;
    if ("value" in node) {
      text.push(node.value);
      continue;
    }
    if (!("childNodes" in node)) continue;
    if ("tagName" in node) {
      const tag = node.tagName;
      if (hidden.has(tag)) continue;
      if (tag === "li") text.push("\n- ");
      if (breaks.has(tag)) stack.push("\n");
      if (tag === "a") {
        const link = readableLink(node, base);
        if (link) {
          text.push("[");
          stack.push(`](${link})`);
        }
      }
    }
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i];
      if (child) stack.push(child);
    }
  }
  return text
    .join("")
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

async function download(url: URL, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(fetchTimeoutMs)]),
    headers: {
      Accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.5",
    },
  });
  if (!response.ok)
    throw new Error(`The page answered HTTP ${response.status}.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size >= maxDownloadBytes) break;
  }
  const body = new TextDecoder().decode(Buffer.concat(chunks));
  const type = response.headers.get("content-type") ?? "";
  if (!/^(text\/|application\/(json|xml|xhtml))/u.test(type) && type)
    throw new Error(`The page is ${type}, which can't be read as text.`);
  return {
    url: response.url || url.href,
    text: type.toLowerCase().includes("html") ? pageText(body, url) : body,
  };
}

/** Opens a web page as text and records it as a web row with the page link (04 3-6). */
export function webFetchTool(
  ctx: PiToolContext,
): AgentTool<typeof fetchInput, undefined> {
  return {
    name: "web_fetch",
    label: "Open page",
    description:
      "Open a web page or a text file at an http or https URL and return its readable text, with links as Markdown. Use it for documentation, issues and pages the user names. Output is truncated to " +
      formatSize(50 * 1024) +
      ".",
    parameters: fetchInput,
    executionMode: "parallel",
    execute: async (id, input, signal) => {
      const url = URL.canParse(input.url) ? new URL(input.url) : undefined;
      if (url?.protocol !== "http:" && url?.protocol !== "https:")
        throw new Error("Use an http or https URL.");
      const item = {
        id,
        type: "webSearch",
        query: "",
        action: { type: "openPage", url: url.href },
      };
      ctx.record.started(item);
      try {
        const page = await download(url, signal ?? ctx.signal);
        const result = truncateHead(page.text, { maxBytes: 50 * 1024 });
        ctx.record.completed({
          ...item,
          action: { type: "openPage", url: page.url },
        });
        return {
          content: [
            {
              type: "text",
              text:
                `URL: ${page.url}\n\n` +
                result.content +
                (result.truncated
                  ? `\n\n[Showing the first ${formatSize(result.outputBytes)} of ${formatSize(result.totalBytes)}.]`
                  : ""),
            },
          ],
          details: undefined,
        };
      } catch (e) {
        ctx.record.completed(item);
        throw e;
      }
    },
  };
}
