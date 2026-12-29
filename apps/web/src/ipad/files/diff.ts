import { asText, stale } from "./access.ts";
import { type Checkout, pinned, read } from "./checkout.ts";
import type { Change } from "./status.ts";

// Keep the same unified patch input used by the desktop local change viewer.
export async function patch(
  path: string,
  original: string,
  before: Uint8Array | null,
  after: Uint8Array | null,
  mode?: string,
) {
  const from = before ? asText(original, before) : "";
  const to = after ? asText(path, after) : "";
  const a = `a/${original}`;
  const b = `b/${path}`;
  if (from === null || to === null) {
    return {
      diff: before
        ? `Binary files ${a} and ${after ? b : "/dev/null"} differ`
        : "Binary file added",
      isBinary: true,
      byteSize: { before: before?.length, after: after?.length },
    };
  }
  if (!before)
    return {
      diff: to
        .split("\n")
        .map((line) => `+${line}`)
        .join("\n"),
    };
  let diff = `diff --git ${a} ${b}\n`;
  if (original !== path) diff += `rename from ${original}\nrename to ${path}\n`;
  if (from === to && after) return { diff: original === path ? "" : diff };
  if (!after && mode) diff += `deleted file mode ${mode}\n`;
  diff += `--- ${a}\n+++ ${after ? b : "/dev/null"}\n`;
  if (from === to) return { diff };
  const { parseDiffFromFile } = await import("@pierre/diffs");
  const data = parseDiffFromFile(
    { name: a, contents: from },
    after ? { name: b, contents: to } : null,
    { context: 3, disableLineMatching: true },
  );
  const add = (
    prefix: string,
    lines: string[],
    start: number,
    count: number,
  ) => {
    for (const line of lines.slice(start, start + count)) {
      diff += prefix + line;
      if (!line.endsWith("\n")) diff += "\n\\ No newline at end of file\n";
    }
  };
  for (const hunk of data.hunks) {
    diff += `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@\n`;
    for (const part of hunk.hunkContent) {
      if (part.type === "context")
        add(" ", data.additionLines, part.additionLineIndex, part.lines);
      else {
        add("-", data.deletionLines, part.deletionLineIndex, part.deletions);
        add("+", data.additionLines, part.additionLineIndex, part.additions);
      }
    }
  }
  return { diff };
}

export async function fileDiff(c: Checkout, changes: Change[], path: string) {
  const item = changes.find((change) => change.path === path);
  if (!item) return { diff: "" };
  const original = item.originalPath ?? path;
  if (!c.headSha && item.status !== "added") throw stale();
  const before =
    item.status === "added" || !c.headSha
      ? null
      : await pinned(c.repo, original, c.headSha);
  const after = item.status === "deleted" ? null : (await read(c, path)).bytes;
  return patch(path, original, before?.bytes ?? null, after, before?.mode);
}
