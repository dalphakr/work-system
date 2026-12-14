import { spawn } from "node:child_process";
import {
  glob,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import {
  type AgentTool,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  executeShellWithCapture,
  formatSize,
  GREP_MAX_LINE_LENGTH,
  truncateHead,
  truncateLine,
} from "@earendil-works/pi-agent-core";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/node";
import {
  type ImageContent,
  type TextContent,
  Type,
} from "@earendil-works/pi-ai";
import { structuredPatch } from "diff";
import {
  ActionType,
  identify_files_needed,
  patch_to_commit,
  text_to_patch,
} from "./apply-patch.ts";
import type { PiApproval, PiToolContext } from "./context.ts";
import {
  applyEditsToNormalizedContent,
  detectLineEnding,
  normalizeToLF,
  restoreLineEndings,
  stripBom,
} from "./edit-diff.ts";

// Tool names, parameters and descriptions follow pi coding agent 0.74.2
// (packages/coding-agent/src/core/tools, MIT) so models trained on it use them as is.

type Result = { content: (TextContent | ImageContent)[]; details: undefined };
const reply = (text: string): Result => ({
  content: [{ type: "text", text }],
  details: undefined,
});

/** Grants from "Allow for this session", per AI thread (04 5-3). */
const sessionGrants = new Map<string, Set<string>>();
export function sessionGrant(threadId: string) {
  let grants = sessionGrants.get(threadId);
  if (!grants) {
    grants = new Set();
    sessionGrants.set(threadId, grants);
  }
  return grants;
}

// Read-only commands run without a card in ask mode, like Codex's known safe commands.
const safeCommands = new Set([
  "cat",
  "head",
  "tail",
  "wc",
  "ls",
  "pwd",
  "echo",
  "rg",
  "grep",
  "nl",
  "which",
  "file",
  "stat",
  "tree",
  "du",
  "sort",
  "uniq",
  "cut",
  "date",
  "basename",
  "dirname",
  "realpath",
]);
const safeGit = new Set([
  "status",
  "diff",
  "log",
  "show",
  "branch",
  "rev-parse",
  "ls-files",
  "blame",
]);
const readOnlyTurn = { plan: "Plan mode", review: "a review" };
const readOnlyRefusal = {
  plan: "Plan mode only runs read-only commands. Include this step in the plan instead.",
  review: "A review only runs read-only commands.",
};
export function isSafeCommand(command: string) {
  // Redirection, substitution and background jobs can write or run anything.
  if (/[><\x60\n]|\$\(|&(?!&)/.test(command)) return false;
  return command.split(/\|\|?|&&|;/).every((segment) => {
    const words = segment.trim().split(/\s+/);
    const [name = "", sub = ""] = words;
    if (name === "git") return safeGit.has(sub);
    if (name === "find")
      return !words.some((w) => /^-(exec|execdir|delete|ok|fprint)/.test(w));
    if (name === "sed")
      return sub === "-n" && !words.some((w) => w.includes("w"));
    return safeCommands.has(name);
  });
}

export type ToolOptions = {
  /**
   * Plan mode (04 5-10) and a review (4-15) only allow tools that leave files
   * as they are.
   */
  readOnly: "plan" | "review" | false;
  /** The AI thread whose session grants apply. */
  threadId: string;
  images: boolean;
  /** OpenAI models also get Codex's apply_patch, the edit tool they are trained on. */
  patches: boolean;
};

async function approve(
  ctx: PiToolContext,
  options: ToolOptions,
  grants: string[],
  request: PiApproval,
) {
  if (ctx.permission === "full-access") return;
  const granted = sessionGrant(options.threadId);
  if (grants.every((grant) => granted.has(grant))) return;
  const { decision, feedback } = await ctx.approve(request);
  if (decision === "acceptForSession")
    for (const grant of grants) granted.add(grant);
  if (decision === "accept" || decision === "acceptForSession") return;
  const said = feedback?.trim() ? " The user said: " + feedback.trim() : "";
  throw new Error(
    (decision === "cancel"
      ? "The user canceled this action."
      : "The user denied this action. Do not try it another way unless the user asks.") +
      said,
  );
}

const pathOf = (ctx: PiToolContext, path: string) =>
  resolve(ctx.cwd, path.startsWith("@") ? path.slice(1) : path);
const shown = (ctx: PiToolContext, path: string) => {
  const rel = relative(ctx.cwd, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
};

/** A read-only tool shows as one tool row with its arguments and result (04 3-6). */
async function recorded(
  ctx: PiToolContext,
  id: string,
  tool: string,
  args: unknown,
  run: () => Promise<Result>,
) {
  const item = { id, type: "dynamicToolCall", tool, arguments: args };
  ctx.record.started({ ...item, status: "inProgress" });
  try {
    const result = await run();
    const text = result.content
      .map((c) => (c.type === "text" ? c.text : "[image]"))
      .join("\n");
    ctx.record.completed({ ...item, status: "completed", result: text });
    return result;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    ctx.record.completed({ ...item, status: "failed", error });
    throw e;
  }
}

function hunks(path: string, before: string, after: string) {
  return structuredPatch(path, path, before, after, "", "", { context: 3 })
    .hunks.map(
      (h) =>
        "@@ -" +
        h.oldStart +
        "," +
        h.oldLines +
        " +" +
        h.newStart +
        "," +
        h.newLines +
        " @@\n" +
        h.lines.map((line) => line + "\n").join(""),
    )
    .join("");
}

/** One file a tool writes. A file without content afterwards is deleted. */
type FileWrite = { path: string; before?: string; after?: string };

/** Shows the changes, asks for them in ask mode, then writes them (04 3-7, 5-3). */
async function changeFiles(
  ctx: PiToolContext,
  options: ToolOptions,
  id: string,
  writes: FileWrite[],
) {
  const item = {
    id,
    type: "fileChange",
    changes: writes.map(({ path, before, after }) => {
      if (after === undefined)
        return {
          path,
          kind: { type: "delete", move_path: null },
          diff: before ?? "",
        };
      if (before === undefined)
        return { path, kind: { type: "add", move_path: null }, diff: after };
      return {
        path,
        kind: { type: "update", move_path: null },
        diff: hunks(path, before, after),
      };
    }),
  };
  ctx.record.started({ ...item, status: "inProgress" });
  try {
    await approve(
      ctx,
      options,
      writes.map((write) => "file:" + write.path),
      { method: "item/fileChange/requestApproval", itemId: id },
    );
  } catch (e) {
    ctx.record.completed({ ...item, status: "declined" });
    throw e;
  }
  try {
    for (const { path, after } of writes) {
      ctx.signal.throwIfAborted();
      await ctx.files?.keep(path);
      if (after === undefined) await rm(path, { force: true });
      else {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, after, "utf8");
      }
      ctx.files?.wrote(path, after);
    }
  } catch (e) {
    ctx.record.completed({ ...item, status: "failed" });
    throw e;
  }
  ctx.record.completed({ ...item, status: "completed" });
}

const imageTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const readInput = Type.Object({
  path: Type.String({
    description: "Path to the file to read (relative or absolute)",
  }),
  offset: Type.Optional(
    Type.Number({
      description: "Line number to start reading from (1-indexed)",
    }),
  ),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of lines to read" }),
  ),
});
function readTool(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool<typeof readInput, undefined> {
  return {
    name: "read",
    label: "Read",
    description:
      "Read the contents of a file. Supports text files and images (jpg, png, gif, webp). Images are sent as attachments. For text files, output is truncated to " +
      DEFAULT_MAX_LINES +
      " lines or " +
      DEFAULT_MAX_BYTES / 1024 +
      "KB (whichever is hit first). Use offset/limit for large files. When you need the full file, continue with offset until complete.",
    parameters: readInput,
    executionMode: "parallel",
    execute: (id, input) =>
      recorded(ctx, id, "read", input, async () => {
        const path = pathOf(ctx, input.path);
        const mimeType = imageTypes[extname(path).toLowerCase()];
        if (mimeType) {
          if (!options.images)
            return reply(
              "This model can't read images. " +
                shown(ctx, path) +
                " is an image.",
            );
          const data = (await readFile(path)).toString("base64");
          return {
            content: [
              { type: "text", text: "Read image " + shown(ctx, path) },
              { type: "image", data, mimeType },
            ],
            details: undefined,
          };
        }
        const lines = (await readFile(path, "utf8")).split("\n");
        const start = Math.max(0, (input.offset ?? 1) - 1);
        if (start >= lines.length && lines.length > 0)
          throw new Error(
            "Offset " +
              input.offset +
              " is beyond end of file (" +
              lines.length +
              " lines total)",
          );
        const end =
          input.limit === undefined
            ? lines.length
            : Math.min(lines.length, start + input.limit);
        const result = truncateHead(lines.slice(start, end).join("\n"));
        if (result.firstLineExceedsLimit)
          return reply(
            "[Line " +
              (start + 1) +
              " is " +
              formatSize(Buffer.byteLength(lines[start] ?? "")) +
              ", exceeding the " +
              formatSize(DEFAULT_MAX_BYTES) +
              " limit. Use bash: sed -n '" +
              (start + 1) +
              "p' " +
              input.path +
              " | head -c " +
              DEFAULT_MAX_BYTES +
              "]",
          );
        const shownEnd = start + result.outputLines;
        const more =
          result.truncated || shownEnd < lines.length
            ? "\n\n[Showing lines " +
              (start + 1) +
              "-" +
              shownEnd +
              " of " +
              lines.length +
              ". Use offset=" +
              (shownEnd + 1) +
              " to continue.]"
            : "";
        return reply(result.content + more);
      }),
  };
}

const writeInput = Type.Object({
  path: Type.String({
    description: "Path to the file to write (relative or absolute)",
  }),
  content: Type.String({ description: "Content to write to the file" }),
});
function writeTool(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool<typeof writeInput, undefined> {
  return {
    name: "write",
    label: "Write",
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories. Use write only for new files or complete rewrites.",
    parameters: writeInput,
    executionMode: "sequential",
    execute: async (id, input) => {
      const path = pathOf(ctx, input.path);
      const before = await readFile(path, "utf8").catch(() => undefined);
      await changeFiles(ctx, options, id, [
        { path, before, after: input.content },
      ]);
      return reply(
        "Successfully wrote " +
          Buffer.byteLength(input.content) +
          " bytes to " +
          shown(ctx, path),
      );
    },
  };
}

const editInput = Type.Object(
  {
    path: Type.String({
      description: "Path to the file to edit (relative or absolute)",
    }),
    edits: Type.Array(
      Type.Object(
        {
          oldText: Type.String({
            description:
              "Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
          }),
          newText: Type.String({
            description: "Replacement text for this targeted edit.",
          }),
        },
        { additionalProperties: false },
      ),
      {
        description:
          "One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
      },
    ),
  },
  { additionalProperties: false },
);
function editTool(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool<typeof editInput, undefined> {
  return {
    name: "edit",
    label: "Edit",
    description:
      "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
    parameters: editInput,
    executionMode: "sequential",
    execute: async (id, input) => {
      if (!input.edits.length)
        throw new Error(
          "Edit tool input is invalid. edits must contain at least one replacement.",
        );
      const path = pathOf(ctx, input.path);
      const raw = await readFile(path, "utf8");
      const { bom, text } = stripBom(raw);
      const ending = detectLineEnding(text);
      const { newContent } = applyEditsToNormalizedContent(
        normalizeToLF(text),
        input.edits,
        input.path,
      );
      await changeFiles(ctx, options, id, [
        {
          path,
          before: raw,
          after: bom + restoreLineEndings(newContent, ending),
        },
      ]);
      return reply(
        "Successfully replaced " +
          input.edits.length +
          " block(s) in " +
          shown(ctx, path) +
          ".",
      );
    },
  };
}

const applyPatchInput = Type.Object(
  {
    input: Type.String({
      description: "The entire contents of the apply_patch command",
    }),
  },
  { additionalProperties: false },
);
// The description follows Codex's apply_patch function tool, which GPT models are trained on.
const applyPatchDescription = `Use the \`apply_patch\` tool to edit files.
Your patch language is a stripped-down, file-oriented diff format designed to be easy to parse and safe to apply. You can think of it as a high-level envelope:

*** Begin Patch
[ one or more file sections ]
*** End Patch

Within that envelope, you get a sequence of file operations.
You MUST include a header to specify the action you are taking.
Each operation starts with one of three headers:

*** Add File: <path> - create a new file. Every following line is a + line (the initial contents).
*** Delete File: <path> - remove an existing file. Nothing follows.
*** Update File: <path> - patch an existing file in place (optionally with a rename).

May be immediately followed by *** Move to: <new path> if you want to rename the file.
Then one or more "hunks", each introduced by @@ (optionally followed by a hunk header).
Within a hunk each line starts with " " (context), "-" (remove) or "+" (add). Show 3 lines of context above and below each change. Use @@ with a class or function name when the context is not unique.

Example:
*** Begin Patch
*** Add File: hello.txt
+Hello world
*** Update File: src/app.py
*** Move to: src/main.py
@@ def greet():
-print("Hi")
+print("Hello, world!")
*** Delete File: obsolete.txt
*** End Patch

File references must be relative, never absolute.`;
function applyPatchTool(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool<typeof applyPatchInput, undefined> {
  return {
    name: "apply_patch",
    label: "Apply patch",
    description: applyPatchDescription,
    parameters: applyPatchInput,
    executionMode: "sequential",
    execute: async (id, { input }) => {
      const text = input.trim();
      const before: Record<string, string> = {};
      for (const path of identify_files_needed(text)) {
        const content = await readFile(pathOf(ctx, path), "utf8").catch(
          () => undefined,
        );
        if (content === undefined)
          throw new Error(
            "apply_patch verification failed: " + path + " does not exist",
          );
        before[path] = content;
      }
      const [patch] = text_to_patch(text, before);
      const writes: FileWrite[] = [];
      for (const [path, change] of Object.entries(
        patch_to_commit(patch, before).changes,
      )) {
        const file = pathOf(ctx, path);
        if (change.type === ActionType.DELETE)
          writes.push({ path: file, before: before[path] });
        else if (change.type === ActionType.ADD)
          writes.push({ path: file, after: change.new_content ?? "" });
        else if (change.move_path) {
          const moved = pathOf(ctx, change.move_path);
          writes.push(
            { path: file, before: before[path] },
            {
              path: moved,
              before: await readFile(moved, "utf8").catch(() => undefined),
              after: change.new_content ?? "",
            },
          );
        } else
          writes.push({
            path: file,
            before: before[path],
            after: change.new_content ?? "",
          });
      }
      if (!writes.length) throw new Error("No files were modified.");
      await changeFiles(ctx, options, id, writes);
      return reply(
        "Success. Updated the following files:\n" +
          writes
            .map(
              ({ path, before, after }) =>
                (after === undefined
                  ? "D "
                  : before === undefined
                    ? "A "
                    : "M ") + shown(ctx, path),
            )
            .join("\n"),
      );
    },
  };
}

const bashInput = Type.Object({
  command: Type.String({ description: "Bash command to execute" }),
  timeout: Type.Optional(
    Type.Number({
      description: "Timeout in seconds (optional, no default timeout)",
    }),
  ),
});
function bashTool(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool<typeof bashInput, undefined> {
  const env = new NodeExecutionEnv({ cwd: ctx.cwd });
  return {
    name: "bash",
    label: "Bash",
    description:
      "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last " +
      DEFAULT_MAX_LINES +
      " lines or " +
      DEFAULT_MAX_BYTES / 1024 +
      "KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds." +
      (options.readOnly
        ? ` In ${readOnlyTurn[options.readOnly]} only read-only commands such as ls, cat, rg and git status run.`
        : ""),
    parameters: bashInput,
    executionMode: "sequential",
    execute: async (id, input, signal) => {
      const item = {
        id,
        type: "commandExecution",
        command: input.command,
        cwd: ctx.cwd,
      };
      const safe = isSafeCommand(input.command);
      if (options.readOnly && !safe)
        throw new Error(readOnlyRefusal[options.readOnly]);
      ctx.record.started({ ...item, status: "inProgress" });
      const started = Date.now();
      try {
        if (!safe)
          await approve(ctx, options, ["command:" + input.command], {
            method: "item/commandExecution/requestApproval",
            itemId: id,
            command: input.command,
            cwd: ctx.cwd,
          });
      } catch (e) {
        ctx.record.completed({
          ...item,
          status: "declined",
          aggregatedOutput: "",
        });
        throw e;
      }
      const result = await executeShellWithCapture(env, input.command, {
        ...(input.timeout ? { timeout: input.timeout } : {}),
        abortSignal: signal ?? ctx.signal,
        onChunk: (delta) =>
          ctx.record.notify(
            "item/commandExecution/outputDelta",
            { itemId: id, delta },
            id,
          ),
      });
      const durationMs = Date.now() - started;
      if (!result.ok) {
        ctx.record.completed({
          ...item,
          status: "failed",
          aggregatedOutput: result.error.message,
          durationMs,
        });
        throw result.error;
      }
      const { output, exitCode, cancelled, fullOutputPath } = result.value;
      ctx.record.completed({
        ...item,
        status: exitCode === 0 && !cancelled ? "completed" : "failed",
        aggregatedOutput: output,
        ...(exitCode === undefined ? {} : { exitCode }),
        durationMs,
      });
      const note = fullOutputPath
        ? "\n\n[Output truncated. Full output: " + fullOutputPath + "]"
        : "";
      if (cancelled)
        throw new Error((output || "(no output)") + "\n\nCommand aborted");
      if (exitCode !== 0)
        throw new Error(
          (output || "(no output)") +
            note +
            "\n\nCommand exited with code " +
            exitCode,
        );
      return reply((output || "(no output)") + note);
    },
  };
}

function run(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (done, fail) => {
      const child = spawn(command, args, {
        cwd,
        signal,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        if (stdout.length < DEFAULT_MAX_BYTES * 4)
          stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", fail);
      child.on("close", (code) => done({ code, stdout, stderr }));
    },
  );
}

const grepInput = Type.Object({
  pattern: Type.String({
    description: "Search pattern (regex or literal string)",
  }),
  path: Type.Optional(
    Type.String({
      description: "Directory or file to search (default: current directory)",
    }),
  ),
  glob: Type.Optional(
    Type.String({
      description:
        "Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'",
    }),
  ),
  ignoreCase: Type.Optional(
    Type.Boolean({ description: "Case-insensitive search (default: false)" }),
  ),
  literal: Type.Optional(
    Type.Boolean({
      description:
        "Treat pattern as literal string instead of regex (default: false)",
    }),
  ),
  context: Type.Optional(
    Type.Number({
      description:
        "Number of lines to show before and after each match (default: 0)",
    }),
  ),
  limit: Type.Optional(
    Type.Number({
      description: "Maximum number of matches to return (default: 100)",
    }),
  ),
});
function grepTool(ctx: PiToolContext): AgentTool<typeof grepInput, undefined> {
  return {
    name: "grep",
    label: "Search",
    description:
      "Search file contents for a pattern. Returns matching lines with file paths and line numbers. Respects .gitignore. Output is truncated to 100 matches or " +
      DEFAULT_MAX_BYTES / 1024 +
      "KB (whichever is hit first). Long lines are truncated to " +
      GREP_MAX_LINE_LENGTH +
      " chars.",
    parameters: grepInput,
    executionMode: "parallel",
    execute: (id, input, signal) =>
      recorded(ctx, id, "grep", input, async () => {
        const limit = input.limit ?? 100;
        const target = input.path ? pathOf(ctx, input.path) : ".";
        const flags = [
          ...(input.ignoreCase ? ["-i"] : []),
          ...(input.literal ? ["-F"] : []),
          ...(input.context ? ["-C", String(input.context)] : []),
        ];
        const rg = await run(
          "rg",
          [
            "--line-number",
            "--no-heading",
            "--color=never",
            ...flags,
            ...(input.glob ? ["--glob", input.glob] : []),
            "--",
            input.pattern,
            target,
          ],
          ctx.cwd,
          signal ?? ctx.signal,
        ).catch(() => undefined);
        // Without ripgrep, grep searches the same files but can't read .gitignore.
        const found =
          rg ??
          (await run(
            "grep",
            [
              "-rnE",
              ...flags,
              "--exclude-dir=.git",
              "--exclude-dir=node_modules",
              ...(input.glob
                ? ["--include=" + input.glob.replace(/^\*\*\//, "")]
                : []),
              "--",
              input.pattern,
              target,
            ],
            ctx.cwd,
            signal ?? ctx.signal,
          ));
        if (found.code !== null && found.code > 1)
          throw new Error(found.stderr.trim() || "Search failed.");
        const lines = found.stdout.split("\n").filter(Boolean);
        if (!lines.length) return reply("No matches found");
        const body = truncateHead(
          lines
            .slice(0, limit)
            .map((line) => truncateLine(line).text)
            .join("\n"),
        );
        const more =
          lines.length > limit
            ? "\n\n[" +
              limit +
              " matches limit reached. Use limit=" +
              limit * 2 +
              " for more, or refine pattern]"
            : "";
        return reply(body.content + more);
      }),
  };
}

const findInput = Type.Object({
  pattern: Type.String({
    description:
      "Glob pattern to match files, e.g. '*.ts', '**/*.json', or 'src/**/*.spec.ts'",
  }),
  path: Type.Optional(
    Type.String({
      description: "Directory to search in (default: current directory)",
    }),
  ),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of results (default: 1000)" }),
  ),
});
function findTool(ctx: PiToolContext): AgentTool<typeof findInput, undefined> {
  return {
    name: "find",
    label: "Find files",
    description:
      "Search for files by glob pattern. Returns matching file paths relative to the search directory. Output is truncated to 1000 results or " +
      DEFAULT_MAX_BYTES / 1024 +
      "KB (whichever is hit first).",
    parameters: findInput,
    executionMode: "parallel",
    execute: (id, input) =>
      recorded(ctx, id, "find", input, async () => {
        const limit = input.limit ?? 1000;
        const dir = input.path ? pathOf(ctx, input.path) : ctx.cwd;
        const pattern = input.pattern.includes("/")
          ? input.pattern
          : "**/" + input.pattern;
        const paths: string[] = [];
        for await (const path of glob(pattern, {
          cwd: dir,
          exclude: (name) => name === ".git" || name === "node_modules",
        })) {
          ctx.signal.throwIfAborted();
          paths.push(path);
          if (paths.length > limit) break;
        }
        if (!paths.length) return reply("No files found matching pattern");
        const more =
          paths.length > limit
            ? "\n\n[" +
              limit +
              " results limit reached. Use limit=" +
              limit * 2 +
              " for more, or refine pattern]"
            : "";
        return reply(
          truncateHead(paths.slice(0, limit).sort().join("\n")).content + more,
        );
      }),
  };
}

const lsInput = Type.Object({
  path: Type.Optional(
    Type.String({
      description: "Directory to list (default: current directory)",
    }),
  ),
  limit: Type.Optional(
    Type.Number({
      description: "Maximum number of entries to return (default: 500)",
    }),
  ),
});
function lsTool(ctx: PiToolContext): AgentTool<typeof lsInput, undefined> {
  return {
    name: "ls",
    label: "List",
    description:
      "List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to 500 entries or " +
      DEFAULT_MAX_BYTES / 1024 +
      "KB (whichever is hit first).",
    parameters: lsInput,
    executionMode: "parallel",
    execute: (id, input) =>
      recorded(ctx, id, "ls", input, async () => {
        const limit = input.limit ?? 500;
        const dir = input.path ? pathOf(ctx, input.path) : ctx.cwd;
        if (!(await stat(dir)).isDirectory())
          throw new Error("Not a directory: " + shown(ctx, dir));
        const entries = (await readdir(dir, { withFileTypes: true }))
          .map((e) => (e.isDirectory() ? e.name + "/" : e.name))
          .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        if (!entries.length) return reply("(empty directory)");
        const more =
          entries.length > limit
            ? "\n\n[" +
              limit +
              " entries limit reached. Use limit=" +
              limit * 2 +
              " for more]"
            : "";
        return reply(
          truncateHead(entries.slice(0, limit).join("\n")).content + more,
        );
      }),
  };
}

/** The coding tools of pi coding agent, recorded and approved through Work System (04 3-6, 5-3). */
export function codingTools(
  ctx: PiToolContext,
  options: ToolOptions,
): AgentTool[] {
  const tools: AgentTool[] = [
    readTool(ctx, options),
    bashTool(ctx, options),
    grepTool(ctx),
    findTool(ctx),
    lsTool(ctx),
  ];
  if (!options.readOnly)
    tools.push(editTool(ctx, options), writeTool(ctx, options));
  if (!options.readOnly && options.patches)
    tools.push(applyPatchTool(ctx, options));
  return tools;
}
