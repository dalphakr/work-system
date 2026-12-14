import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { Fields } from "./codex.ts";

/** A change in the shape of a Codex fileChange item, so the run log and cards read both harnesses alike. */
export type NativeChange = {
  path: string;
  diff: string;
  kind: "add" | "update";
};

const fileTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
export const isFileTool = (name: unknown) =>
  typeof name === "string" && fileTools.has(name);

const replacement = z.object({
  old_string: z.string(),
  new_string: z.string(),
  replace_all: z.boolean().optional(),
});

/**
 * The tool's path under the working folder as the run names it, or undefined outside it.
 * Claude Code may report the folder's resolved path (/private/var for /var on macOS).
 */
function folderPath(cwd: string, named: string) {
  const path = resolve(cwd, named);
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    /* A missing folder can only match by name. */
  }
  for (const base of new Set([cwd, real])) {
    const inside = relative(base, path);
    if (
      inside &&
      inside !== ".." &&
      !inside.startsWith(`..${sep}`) &&
      !isAbsolute(inside)
    )
      return join(cwd, inside);
  }
}

/** The file text the tool call asks for, or undefined when it cannot be known before the call runs. */
function requestedText(tool: string, input: Fields, before?: string) {
  if (tool === "Write")
    return z.object({ content: z.string() }).safeParse(input).data?.content;
  const edits =
    tool === "Edit"
      ? [input]
      : tool === "MultiEdit" && Array.isArray(input.edits)
        ? input.edits
        : [];
  let text = before;
  for (const raw of edits) {
    const edit = replacement.safeParse(raw).data;
    if (!edit) return;
    // Claude Code creates a missing file from an Edit with an empty old_string.
    if (text === undefined) {
      if (edit.old_string) return;
      text = edit.new_string;
      continue;
    }
    if (!edit.old_string || !text.includes(edit.old_string)) return;
    text = edit.replace_all
      ? text.replaceAll(edit.old_string, () => edit.new_string)
      : text.replace(edit.old_string, () => edit.new_string);
  }
  return edits.length ? text : undefined;
}

async function hunks(before: string, after: string) {
  if (before === after) return "";
  const dir = await mkdtemp(join(tmpdir(), "work-system-claude-diff-"));
  try {
    await writeFile(join(dir, "a"), before);
    await writeFile(join(dir, "b"), after);
    const patch = await new Promise<string>((done) =>
      execFile(
        "git",
        [
          "diff",
          "--no-index",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "-U3",
          "--",
          "a",
          "b",
        ],
        {
          cwd: dir,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, LC_ALL: "C" },
        },
        // --no-index exits 1 whenever the files differ.
        (error, stdout) => done(error && error.code !== 1 ? "" : stdout),
      ),
    );
    const start = patch.indexOf("\n@@ ");
    return start < 0 ? "" : patch.slice(start + 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The diff a Claude Code file tool call would make, shown on its approval card (04 3-7).
 * Undefined for other tools and for files outside the working folder, which keep the tool card.
 * An empty diff means the change cannot be previewed and the card shows the file header only.
 */
export async function plannedChanges(
  tool: string,
  input: Fields,
  cwd: string,
): Promise<NativeChange[] | undefined> {
  const named =
    z.object({ file_path: z.string().min(1) }).safeParse(input).data
      ?.file_path ??
    z.object({ notebook_path: z.string().min(1) }).safeParse(input).data
      ?.notebook_path;
  if (!fileTools.has(tool) || !named) return;
  const path = folderPath(cwd, named);
  if (!path) return;
  let before: string | undefined;
  try {
    before = await readFile(path, "utf8");
  } catch (error) {
    const missing =
      error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!missing) return [{ path, diff: "", kind: "update" }];
  }
  // A notebook cell edit has no file-level text to compare before it runs.
  const after =
    tool === "NotebookEdit" ? undefined : requestedText(tool, input, before);
  if (before === undefined) return [{ path, diff: after ?? "", kind: "add" }];
  return [
    {
      path,
      diff: after === undefined ? "" : await hunks(before, after),
      kind: "update",
    },
  ];
}

const patchHunk = z.object({
  oldStart: z.int(),
  oldLines: z.int(),
  newStart: z.int(),
  newLines: z.int(),
  lines: z.array(z.string()),
});
const toolUseResult = z.object({
  filePath: z.string().min(1),
  type: z.string().optional(),
  content: z.string().optional(),
  structuredPatch: z.array(patchHunk).optional(),
});

/**
 * The diff Claude Code reports after a file tool call in the working folder ran,
 * from the tool_use_result of its tool_result.
 */
export function appliedChanges(
  raw: unknown,
  cwd: string,
): NativeChange[] | undefined {
  const result = toolUseResult.safeParse(raw).data;
  const path = result && folderPath(cwd, result.filePath);
  if (!result || !path) return;
  if (result.type === "create" && result.content !== undefined)
    return [{ path, diff: result.content, kind: "add" }];
  if (!result.structuredPatch?.length) return;
  const diff = result.structuredPatch
    .map(
      (h) =>
        `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.map((line) => `${line}\n`).join("")}`,
    )
    .join("");
  return [{ path, diff, kind: "update" }];
}
