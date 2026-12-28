import { markdownBlockDestinations } from "@work-system/markdown/block-links";
import { previewText } from "@work-system/markdown/first-line";
import { attachmentId } from "@work-system/markdown/syntax";
import type { FeedPost } from "./api";

export type SentFile = { id: string; name: string };

export function sentPreview(
  body: string,
  states: FeedPost["attachmentStates"],
) {
  if (!/attachment:\/\//i.test(body))
    return { body: previewText(body), files: [] };
  // States are sorted by ID. Only the Markdown has the original send order.
  const allowed = new Set(
    states?.filter((file) => file.status === "ready").map((file) => file.id),
  );
  const destinations = markdownBlockDestinations(body)
    .map(attachmentId)
    .filter((id) => id !== undefined);
  if (!destinations.length) return { body: previewText(body), files: [] };
  const files = new Map<string, SentFile>();
  for (const id of destinations) {
    if ((!states || allowed.has(id)) && !files.has(id))
      files.set(id, { id, name: "" });
  }
  // The composer writes escaped labels. Remove the link from the preview
  // so a file-only post doesn't get a duplicate first-line fallback.
  const text = body
    .replace(
      /!?\[((?:\\.|[^\\[\]\r\n])*)\]\(<?(attachment:\/\/[^\s)>]+)>?\)/giu,
      (link, label: string, url: string) => {
        const id = attachmentId(url);
        if (!id) return link;
        const file = files.get(id);
        if (file && !file.name && states)
          file.name = label.replace(/\\([\\[\]])/g, "$1");
        return "";
      },
    )
    .trim();
  return { body: text ? previewText(text) : "", files: [...files.values()] };
}

export function fileDescription(files: readonly SentFile[]) {
  if (!files.length) return "";
  return `${files.length} file${files.length === 1 ? "" : "s"}: ${files.map((file) => file.name).join(", ")}`;
}

export function splitFileName(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

// Each measured overflow label belongs to the prefix ending at that chip.
// Try every prefix, since the last file can cost less than its +1.
export function visibleFiles(
  room: number,
  gap: number,
  widths: readonly number[],
  overflow: readonly number[],
) {
  let used = 0;
  let shown = Math.min(1, widths.length);
  for (const [i, width] of widths.entries()) {
    used += (i ? gap : 0) + width;
    if (used > room) break;
    const extra = i + 1 === widths.length ? 0 : gap + (overflow[i] ?? 0);
    if (used + extra <= room) shown = i + 1;
  }
  return shown;
}
