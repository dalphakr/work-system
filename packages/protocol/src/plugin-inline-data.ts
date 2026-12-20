import { z } from "zod";

const chunkSize = 1024 * 1024;
export const inlineDataRequest = z.strictObject({
  name: z.string().min(1).max(64),
  offset: z.number().int().min(0).safe(),
});

/** A preview may never need the binary payloads in its standalone HTML.
 * Only move explicitly marked, inert base64 blocks from this exact resource.
 * Never inspect the document after host scripts or bindings have been added. */
export function deferInlineData(html: string) {
  const blocks = new Map<string, string>();
  const marker =
    /<script type="application\/octet-stream"[^<>]*? data-work-system-defer="([a-zA-Z][a-zA-Z0-9_.-]{0,63})">/g;
  let content = "";
  let last = 0;
  for (const match of html.matchAll(marker)) {
    const key = match[1];
    if (!key || match.index < last || blocks.has(key)) continue;
    const start = match.index + match[0].length;
    const end = html.indexOf("</script>", start);
    if (end < 0) break;
    if (end - start < chunkSize || blocks.size >= 32) continue;
    const data = html.slice(start, end);
    if (/[^a-zA-Z0-9+/=]/.test(data)) continue;
    blocks.set(key, data);
    content += `${html.slice(last, start - 1)} data-work-system-deferred="true">`;
    last = end;
  }
  return {
    html: last ? content + html.slice(last) : html,
    blocks,
    read(input: unknown) {
      const parsed = inlineDataRequest.safeParse(input);
      if (!parsed.success) return;
      const { name, offset } = parsed.data;
      const text = blocks.get(name);
      if (!text) return;
      return inlineDataChunk(text, offset);
    },
  };
}

export function inlineDataChunk(text: string, offset: number) {
  if (offset >= text.length || offset % chunkSize) return;
  return { part: text.slice(offset, offset + chunkSize), length: text.length };
}
