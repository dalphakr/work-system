import { isAbsolute, relative } from "node:path";
import type { RunLogItem } from "@work-system/protocol/agent-runs";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";

type File = Extract<
  RunLogItem,
  { kind: "file_change" }
>["detail"]["files"][number];
function localPath(name: string, cwd?: string) {
  const path = cwd && isAbsolute(name) ? relative(cwd, name) : name;
  return relativeFilePath.safeParse(path).data;
}

// Git's quoted names encode non-ASCII UTF-8 bytes as octal escapes.
function gitPath(field: string) {
  const raw = field.split("\t", 1)[0] ?? "";
  if (!raw.startsWith('"')) return raw;
  if (!raw.endsWith('"')) return "";
  const escapes: Record<string, string> = {
    a: "\x07",
    b: "\b",
    t: "\t",
    n: "\n",
    v: "\v",
    f: "\f",
    r: "\r",
    '"': '"',
    "\\": "\\",
  };
  const bytes: Buffer[] = [];
  for (const [segment, octal, escaped] of raw
    .slice(1, -1)
    .matchAll(/\\([0-3][0-7]{2})|\\(.)|[^\\]+/gs)) {
    const part = escaped ? escapes[escaped] : segment;
    if (part === undefined) return "";
    bytes.push(
      octal ? Buffer.from([Number.parseInt(octal, 8)]) : Buffer.from(part),
    );
  }
  return Buffer.concat(bytes).toString("utf8");
}
function hunkCounts(patch: string) {
  let hunk = false,
    added = 0,
    removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) hunk = true;
    else if (hunk && line.startsWith("+")) added++;
    else if (hunk && line.startsWith("-")) removed++;
  }
  return { added, removed };
}
function gitFile(patch: string, cwd?: string): File | undefined {
  const start = patch.indexOf("\n");
  if (start < 0) return;
  const header = patch.slice(0, start);
  const hunk = patch.indexOf("\n@@ ");
  const meta = patch.slice(start + 1, hunk < 0 ? undefined : hunk).split("\n");
  const field = (name: string) =>
    meta.find((s) => s.startsWith(name))?.slice(name.length);
  const renamed = field("rename to ");
  const to = field("+++ ");
  const from = field("--- ");
  const del = to === "/dev/null" || field("deleted file mode ") !== undefined;
  const add = from === "/dev/null" || field("new file mode ") !== undefined;
  // The two paths can contain spaces. Textual changes and renames have unambiguous
  // extended headers. The diff header is also present for binary and mode-only changes.
  const sameName = /^diff --git a\/(.+) b\/\1$/.exec(header)?.[1];
  const ending = sameName
    ? `b/${sameName}`
    : (header.match(/ ("b\/(?:[^"\\]|\\.)*"|b\/.+)$/)?.[1] ?? "");
  const prefixed = gitPath(del ? (from ?? ending) : (to ?? ending));
  const path = localPath(
    renamed ? gitPath(renamed) : prefixed.replace(/^[ab]\//, ""),
    cwd,
  );
  if (!path) return;
  return {
    path,
    patch,
    ...hunkCounts(patch),
    kind: renamed ? "renamed" : del ? "delete" : add ? "add" : "update",
  };
}
export function turnFiles(diff: string, cwd?: string): File[] {
  return diff.split(/(?=^diff --git )/m).flatMap((patch) => {
    if (!patch.startsWith("diff --git ")) return [];
    const file = gitFile(patch, cwd);
    return file ? [file] : [];
  });
}

const nativeChange = z.object({
  path: z.string(),
  diff: z.string().default(""),
  kind: z
    .union([
      z.string(),
      z.object({
        type: z.string(),
        move_path: z.string().nullish(),
        movePath: z.string().nullish(),
      }),
    ])
    .default("update"),
});
export function itemFiles(raw: unknown, cwd?: string): File[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => {
    const change = nativeChange.safeParse(value).data;
    if (!change) return [];
    const kind =
      typeof change.kind === "string" ? change.kind : change.kind.type;
    const moved =
      typeof change.kind !== "string" &&
      (change.kind.move_path ?? change.kind.movePath);
    const path = localPath(moved || change.path, cwd);
    if (!path) return [];
    let patch = change.diff;
    // In fileChange the add/delete payload is the file contents; update is already a hunk.
    if ((kind === "add" || kind === "delete") && patch) {
      const lines = patch.split("\n"),
        ends = patch.endsWith("\n");
      if (ends) lines.pop();
      const add = kind === "add";
      const side = lines.length === 1 ? "1" : `1,${lines.length}`;
      patch =
        `@@ -${add ? "0,0" : side} +${add ? side : "0,0"} @@\n` +
        lines.map((line) => `${add ? "+" : "-"}${line}\n`).join("") +
        (ends ? "" : "\\ No newline at end of file\n");
    }
    return [
      { path, patch, ...hunkCounts(patch), kind: moved ? "renamed" : kind },
    ];
  });
}
