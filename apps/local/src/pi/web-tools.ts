import {
  type AgentTool,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { PiToolContext } from "./context.ts";

const fetchInput = Type.Object({
  url: Type.String({ description: "The http or https URL to open" }),
});
// A page larger than this is cut before it is turned into text.
const maxDownloadBytes = 5 * 1024 * 1024;
const fetchTimeoutMs = 30_000;

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The readable text of an HTML page, with links kept as Markdown. */
function pageText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|head)\b[\s\S]*?<\/\1>/giu, "")
    .replace(/<!--[\s\S]*?-->/gu, "")
    .replace(
      /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu,
      (_match, href: string, label: string) => `[${label}](${href})`,
    )
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/giu, "\n")
    .replace(/<li\b[^>]*>/giu, "\n- ")
    .replace(/<[^>]+>/gu, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, code: string) => {
      if (code[0] !== "#") return entities[code.toLowerCase()] ?? match;
      const value =
        code[1] === "x" || code[1] === "X"
          ? Number.parseInt(code.slice(2), 16)
          : Number.parseInt(code.slice(1), 10);
      return value > 0 && value <= 0x10ffff
        ? String.fromCodePoint(value)
        : match;
    })
    .replace(/[ \t\f\v\r]+/gu, " ")
    .replace(/ *\n[ \n]*/gu, "\n\n")
    .trim();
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
    text: type.includes("html") ? pageText(body) : body,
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
