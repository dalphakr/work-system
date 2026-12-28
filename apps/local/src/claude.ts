import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { z } from "zod";
import type {
  ClaudeAnswer,
  ClaudeElicitation,
  ClaudePermission,
} from "./claude-requests.ts";
import type { Fields, Mcp } from "./codex.ts";
import { reportedWindow, windowFields } from "./context-budget.ts";
import {
  type HarnessExecutable,
  verifiedExecutable,
} from "./harness-executable.ts";
import { LocalError } from "./http.ts";
import { stopProcessGroup } from "./lifetime.ts";
import type { Skill } from "./prompt-skills.ts";
import {
  type AccountFailure,
  claudeAccountFailure,
  toolsUnavailable,
} from "./run-failure.ts";
import { journalFields } from "./run-privacy.ts";

import { claudeResultUsage, type MeasuredUsage } from "./run-usage.ts";

/** Minimum supported Claude Code CLI version (04 1-12). */
export const CLAUDE_CODE_MIN_VERSION = "2.1.330";
export const claudeCodeMinVersionMessage = `Update Claude Code to ${CLAUDE_CODE_MIN_VERSION} or later.`;

function parseSemver(raw: string):
  | {
      core: readonly [number, number, number];
      prerelease: readonly string[];
    }
  | undefined {
  const withoutBuild = raw.trim().replace(/^v/u, "").split("+", 1)[0];
  if (!withoutBuild) return undefined;
  const dash = withoutBuild.indexOf("-");
  const corePart = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
  const prereleasePart = dash === -1 ? "" : withoutBuild.slice(dash + 1);
  const parts = corePart.split(".");
  if (parts.length < 2 || parts.length > 3) return undefined;
  const major = /^\d+$/u.test(parts[0] ?? "") ? Number(parts[0]) : Number.NaN;
  const minor = /^\d+$/u.test(parts[1] ?? "") ? Number(parts[1]) : Number.NaN;
  const patch =
    parts.length === 2
      ? 0
      : /^\d+$/u.test(parts[2] ?? "")
        ? Number(parts[2])
        : Number.NaN;
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  )
    return undefined;
  return {
    core: [major, minor, patch],
    prerelease: prereleasePart ? prereleasePart.split(".") : [],
  };
}

function compareSemver(left: string, right: string): number | undefined {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return undefined;
  const coreDiff =
    a.core[0] - b.core[0] || a.core[1] - b.core[1] || a.core[2] - b.core[2];
  if (coreDiff !== 0) return coreDiff;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/u.test(ai);
    const bNum = /^\d+$/u.test(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

/**
 * Returns true only when a readable Claude Code version is older than the
 * minimum supported release (04 1-12). Unreadable versions return false so
 * execution continues as before.
 */
export function isClaudeVersionUnsupported(
  version: string | undefined,
): boolean {
  if (!version) return false;
  const cmp = compareSemver(version, CLAUDE_CODE_MIN_VERSION);
  return cmp !== undefined && cmp < 0;
}

const todoStatus = {
  pending: "pending",
  in_progress: "inProgress",
  completed: "completed",
} as const;
/** One step in Codex's turn/plan/updated shape. */
export type TodoStep = {
  step: string;
  status: (typeof todoStatus)[keyof typeof todoStatus];
};
const claudeTodoStatus = z.enum(["pending", "in_progress", "completed"]);
const taskId = z.union([z.string(), z.number()]).transform(String);

// Options for features that only turn off when an installed Claude Code lacks them (04 1-12).
const optionalFlags = [
  "--replay-user-messages",
  "--forward-subagent-text",
  "--system-prompt-snapshot",
  "--include-partial-messages",
  "--include-hook-events",
  "--allow-dangerously-skip-permissions",
] as const;
type OptionalFlag = (typeof optionalFlags)[number];
const flagReads = new Map<
  string,
  Promise<ReadonlySet<OptionalFlag> | undefined>
>();

function listsFlag(help: string, flag: string) {
  return new RegExp(String.raw`^\s*(?:-\w, )?${flag}(?![\w-])`, "m").test(help);
}

function readClaudeHelp(binary: HarnessExecutable) {
  return new Promise<string | undefined>((resolve) => {
    const proc = spawn(
      verifiedExecutable(binary, "claude").target,
      ["--help"],
      {
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let help = "";
    const timer = setTimeout(() => proc.kill(), 10_000);
    proc.stdout.on("data", (chunk: Buffer) => {
      help += chunk.toString();
    });
    proc.once("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    proc.once("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? help : undefined);
    });
  });
}

/**
 * The optional flags this Claude Code executable lists in --help, read once per
 * file path and modification time (04 1-12). Undefined when --help can't be read,
 * in which case every flag is passed as before.
 */
export async function claudeFlags(binary: HarnessExecutable) {
  const file = verifiedExecutable(binary, "claude");
  const key = `${file.target}\0${file.stamp}`;
  let read = flagReads.get(key);
  if (!read) {
    read = readClaudeHelp(binary).then((help) => {
      // Output without --input-format is not Claude Code's option list, so a later run reads it again.
      if (!help || !listsFlag(help, "--input-format")) {
        flagReads.delete(key);
        return undefined;
      }
      return new Set(optionalFlags.filter((flag) => listsFlag(help, flag)));
    });
    flagReads.set(key, read);
  }
  return read;
}

/** A Claude Code subagent's summary row in the shape Codex's subagent rows use (04 3-6, 3-18). */
export type SubagentUpdate = {
  agentThreadId: string;
  name?: string;
  status?: string;
  prompt?: string;
  result?: string;
  progress?: string;
};
// Claude Code 2.1.330 calls its subagent tool Agent. Earlier versions called it Task.
const subagentTools = new Set(["Agent", "Task"]);
const subagentInput = z.object({
  description: z.string().optional(),
  subagent_type: z.string().optional(),
  prompt: z.string().optional(),
  run_in_background: z.boolean().optional(),
});

/**
 * Applies a successful TaskCreate, TaskUpdate or TodoWrite result to the run's todo list.
 * Returns false when the call is not one of them or its input has an unexpected shape.
 */
function applyTodo(
  todos: Map<string, TodoStep>,
  call: Fields,
  result: unknown,
  text: string,
) {
  if (call.name === "TodoWrite") {
    const list = z
      .object({
        todos: z.array(
          z.object({ content: z.string(), status: claudeTodoStatus }),
        ),
      })
      .safeParse(call.input).data;
    if (!list) return false;
    todos.clear();
    for (const [index, todo] of list.todos.entries())
      todos.set(String(index), {
        step: todo.content,
        status: todoStatus[todo.status],
      });
    return true;
  }
  if (call.name === "TaskCreate") {
    const subject = z.object({ subject: z.string() }).safeParse(call.input)
      .data?.subject;
    // The structured result belongs to this call only when it was the message's
    // only tool result. The result text names the new task otherwise.
    const id =
      z.object({ task: z.object({ id: taskId }) }).safeParse(result).data?.task
        .id ?? /^Task #(\S+) created/.exec(text)?.[1];
    if (subject === undefined || !id) return false;
    todos.set(id, { step: subject, status: "pending" });
    return true;
  }
  if (call.name === "TaskUpdate") {
    const update = z
      .object({
        taskId,
        subject: z.string().optional(),
        status: z.string().optional(),
      })
      .safeParse(call.input).data;
    if (!update) return false;
    if (update.status === "deleted") {
      todos.delete(update.taskId);
      return true;
    }
    const prior = todos.get(update.taskId);
    const status = claudeTodoStatus.safeParse(update.status).data;
    todos.set(update.taskId, {
      // A task created before this run is known only by its ID.
      step: update.subject ?? prior?.step ?? `Task #${update.taskId}`,
      status: status ? todoStatus[status] : (prior?.status ?? "pending"),
    });
    return true;
  }
  return false;
}

/**
 * The MCP input card for an elicitation request, or nothing when it has no form
 * or link to show, which Claude Code then hears as unsupported (04 5-11).
 */
function elicitationCard(
  id: string,
  request: {
    mcp_server_name?: string;
    message?: string;
    mode?: string;
    url?: string;
    elicitation_id?: string;
    requested_schema?: Fields;
    property_order?: string[];
  },
): ClaudeElicitation | undefined {
  const serverName = request.mcp_server_name;
  if (!serverName || request.message === undefined) return undefined;
  const base = { id, serverName, message: request.message };
  if (request.mode === "url" || (!request.mode && request.url)) {
    if (!request.url) return undefined;
    return {
      ...base,
      mode: "url",
      url: request.url,
      ...(request.elicitation_id && { elicitationId: request.elicitation_id }),
    };
  }
  const schema = z
    .object({ properties: z.record(z.string(), z.unknown()) })
    .safeParse(request.requested_schema).data;
  if (!schema || !request.requested_schema) return undefined;
  // property_order sets the field order; fields it leaves out keep theirs after it.
  const order = (request.property_order ?? []).filter((key) =>
    Object.hasOwn(schema.properties, key),
  );
  const keys = [...new Set([...order, ...Object.keys(schema.properties)])];
  return {
    ...base,
    mode: "form",
    requestedSchema: {
      ...request.requested_schema,
      properties: Object.fromEntries(
        keys.map((key) => [key, schema.properties[key]]),
      ),
    },
  };
}

type Actions = {
  usage?: (value: MeasuredUsage) => void;
  session: (id: string) => void;
  /** The prompt's user message ID, the point rewind_files restores files to (04 4-14, 4-17). */
  checkpoint?: (userMessageId: string) => void;
  /** Called right before a fallback fresh session starts after fork or resume rejection (04 6-4). */
  newSession?: () => void;
  text: (text: string) => void;
  approval: (request: ClaudePermission, answer: ClaudeAnswer) => void;
  /** An MCP server asks for input through Claude Code (04 5-8, 5-11). */
  elicitation?: (
    request: ClaudeElicitation,
    reply: (response: Fields) => void,
  ) => void;
  /** Claude Code withdrew the request with this ID (04 5-11). */
  canceled?: (id: string) => void;
  confirmed: (
    id: string,
    text: string,
    tool?: Fields,
    outcome?: { failed: boolean; result: unknown },
    /** The tool use ID of the subagent that produced this message or tool call. */
    parent?: string,
  ) => void;
  /** Claude Code read the additional instruction with this ID at a tool boundary (04 3-9, 41). */
  steered?: (id: string) => void;
  /** A work-log item in Codex's item shape, such as reasoning or a viewed image (04 3-18). */
  item: (item: Fields, parent?: string) => void;
  /** A subagent's summary changed. parent is the subagent that started it, if any (04 3-6, 3-18). */
  subagent: (update: SubagentUpdate, parent?: string) => void;
  /** The todo list after Claude Code's task or TodoWrite tools changed it (04 3-18). */
  todos: (plan: TodoStep[]) => void;
  /** The reply's text so far, from stream_event text deltas (04 3-18). */
  partial?: (text: string) => void;
  /** A displayable thinking delta (04 3-18). */
  reasoning?: (delta: string) => void;
  /** A foreground Bash call in Codex's commandExecution item shape (04 3-18). */
  command?: (item: Fields, done: boolean, parent?: string) => void;
  /** Account windows from rate_limit_event, in the shape accountWindows reads (04 3-17, 3-18). */
  limits?: (raw: Fields) => void;
  /** A hook or retry system event as a work-log notice (04 3-18). */
  notice?: (method: string, id: string, message: string) => void;
  /** The context window use get_context_usage reported after the turn (04 3-18). */
  context?: (usage: ClaudeContextUsage) => void;
  /** account names a failure 04 6-2 words itself; error is then the harness's text. */
  finish: (
    error?: string,
    completedMessageId?: string,
    account?: AccountFailure,
  ) => void;
};
export type ClaudeContextUsage = {
  totalTokens: number;
  maxTokens: number;
  percentage?: number;
};
const contextReply = z.object({
  totalTokens: z.number().int().nonnegative(),
  maxTokens: z.number().int().positive(),
  percentage: z.number().nonnegative().optional(),
});
// Claude Code's unified windows in the limit IDs and windows Codex reports, so 3-17 shows both alike.
const claudeWindows: Record<
  string,
  {
    limitId: string;
    limitName?: string;
    window: "primary" | "secondary";
    minutes: number;
  }
> = {
  five_hour: { limitId: "claude", window: "primary", minutes: 300 },
  seven_day: { limitId: "claude", window: "secondary", minutes: 10080 },
  seven_day_opus: {
    limitId: "claude-opus",
    limitName: "Opus weekly limit",
    window: "secondary",
    minutes: 10080,
  },
  seven_day_sonnet: {
    limitId: "claude-sonnet",
    limitName: "Sonnet weekly limit",
    window: "secondary",
    minutes: 10080,
  },
};
const claudeWindow = z.object({
  utilization: z.number().nonnegative().optional(),
  resetsAt: z.number().int().nonnegative().optional(),
});
/**
 * Converts rate_limit_info to rateLimitsByLimitId. A window is kept only when
 * Claude Code reported its utilization, so no value is made up (04 1-12, 3-18).
 */
export function claudeRateLimits(raw: unknown): Fields | undefined {
  const info = z
    .object({
      rateLimitType: z.string().optional(),
      utilization: z.number().nonnegative().optional(),
      resetsAt: z.number().int().nonnegative().optional(),
      unifiedWindows: z.record(z.string(), z.unknown()).optional(),
    })
    .safeParse(raw).data;
  if (!info) return;
  const reported = Object.entries(info.unifiedWindows ?? {});
  if (!reported.length && info.rateLimitType)
    reported.push([
      info.rateLimitType,
      { utilization: info.utilization, resetsAt: info.resetsAt },
    ]);
  const buckets: Record<string, Fields> = {};
  for (const [type, value] of reported) {
    const known = claudeWindows[type];
    const data = claudeWindow.safeParse(value).data;
    if (!known || data?.utilization === undefined) continue;
    const bucket = buckets[known.limitId] ?? {
      limitId: known.limitId,
      ...(known.limitName && { limitName: known.limitName }),
    };
    buckets[known.limitId] = bucket;
    bucket[known.window] = {
      usedPercent: Math.min(100, Math.round(data.utilization * 100)),
      resetsAt: data.resetsAt ?? null,
      windowDurationMins: known.minutes,
    };
  }
  return Object.keys(buckets).length
    ? { rateLimitsByLimitId: buckets }
    : undefined;
}
type ResumeFallback = () => Promise<
  | {
      prompt: string;
      side?: {
        parentSessionId?: string;
        prefix?: string;
        childHistory?: string;
      };
    }
  | undefined
>;
// Match only missing/unresumable session, conversation, thread, or rollout errors so auth,
// rate-limit, and network failures surface instead of opening a fresh session (04 6-4).
const resumeRejected =
  /\bno conversation found\b|\bno rollout\b|\b(?:conversation|session(?!\s+token\b)|thread|rollout)\b[^\n]*\b(?:not found|not available|does not exist)\b|\b(?:no such|cannot resume|could not resume|unable to resume|failed to resume)\b[^\n]*\b(?:conversation|session(?!\s+token\b)|thread|rollout)\b|\binvalid session(?:_id|\s+id)\b/i;
const nonResumeError =
  /\b(?:auth(?:entication|orization)?|unauthori[sz]ed|forbidden|token|oauth|login|sign[- ]?in|api[- ]?key|credential|rate[- ]?limit|too many requests|quota|usage limit|network|econnrefused|econnreset|etimedout|enotfound|dns|socket|timed?\s*out|expired|502|503|504|401|403|429)\b/i;
function isResumeRejected(errorText: string) {
  return resumeRejected.test(errorText) && !nonResumeError.test(errorText);
}
function resultErrorText(msg: Fields, diagnostic: string) {
  const errors = z.array(z.string()).safeParse(msg.errors).data;
  return [
    ...(errors ?? []),
    ...(typeof msg.result === "string" ? [msg.result] : []),
    ...(diagnostic ? [diagnostic] : []),
  ]
    .join("\n")
    .trim();
}
function claudeModelEnv(apiKey?: string) {
  return apiKey
    ? {
        ANTHROPIC_API_KEY: apiKey,
        ANTHROPIC_AUTH_TOKEN: undefined,
        ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        CLAUDE_CODE_USE_BEDROCK: undefined,
        CLAUDE_CODE_USE_VERTEX: undefined,
        CLAUDE_CODE_USE_FOUNDRY: undefined,
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
      }
    : {};
}

/** An image attachment passed to Claude Code as image input (04 8-15). */
export type ClaudeImage = { mediaType: string; data: string };

/** What a turn adds to the prompt and the folders Claude Code reads without asking (04 8-15, 13-14, 13-18). */
export type ClaudeTurnExtras = {
  beforePrompt?: () => Promise<void>;
  readableDirs?: readonly string[];
  images?: readonly ClaudeImage[];
};

// A control request the turn sends before the prompt. The prompt waits until
// Claude Code applies each one, so no run shows a setting that failed (04 4-17, 5-1).
type SetupRequest = {
  id: string;
  request: Fields;
  applied: (response: unknown) => boolean;
  refused: (error: string | undefined) => string;
};

export function claudeTurn(
  binary: HarnessExecutable,
  cwd: string,
  session: string | null,
  model: string | null,
  prompt: string,
  mcp: Mcp | undefined,
  effort: string | undefined,
  instructions: string,
  actions: Actions,
  side?: {
    prefix?: string;
    fallbackPrefix?: string;
    childHistory?: string;
    parentSessionId?: string;
    completedTurnId?: string;
  },
  planMode = false,
  /** Optional flags the executable supports, from claudeFlags. Undefined passes them all. */
  supported?: ReadonlySet<OptionalFlag>,
  resumeFallback?: ResumeFallback,
  apiKey?: string,
  /** The Agent's Full access, which the turn asks Claude Code for before the prompt (04 5-1, 4-17). */
  fullAccess = false,
  extras: ClaudeTurnExtras = {},
) {
  const passes = (flag: OptionalFlag) => !supported || supported.has(flag);
  const args = [
    "-p",
    "--verbose",
    "--append-system-prompt",
    instructions,
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--permission-mode",
    "default",
    "--permission-prompt-tool",
    "stdio",
    "--setting-sources",
    "user",
    "--strict-mcp-config",
  ];
  // Claude Code re-emits a stdin message with its uuid when the turn reads it, which confirms an additional instruction.
  // Without it Send now is unavailable (04 3-9).
  if (passes("--replay-user-messages")) args.push("--replay-user-messages");
  // Subagent messages arrive with their parent_tool_use_id so they show under the subagent (04 1-12).
  // Without it a subagent row keeps only its name and result.
  if (passes("--forward-subagent-text")) args.push("--forward-subagent-text");
  // Claude reuses the first turn's system prompt on resume unless snapshots
  // are off, which would drop instructions and Never guidance changed since.
  if (passes("--system-prompt-snapshot"))
    args.push("--system-prompt-snapshot", "off");
  // Text and thinking arrive as deltas before each block completes (04 1-12, 3-18).
  if (passes("--include-partial-messages"))
    args.push("--include-partial-messages");
  // Hook runs arrive as system events for the work log (04 1-12, 3-18).
  if (passes("--include-hook-events")) args.push("--include-hook-events");
  // Only this lets set_permission_mode switch to bypassPermissions. Without it
  // Claude Code refuses the switch and the run says Full access is unavailable.
  if (fullAccess && passes("--allow-dangerously-skip-permissions"))
    args.push("--allow-dangerously-skip-permissions");
  // The session cache and this account's attachment folders are read without approval (04 8-15, 13-14, 13-18).
  if (extras.readableDirs?.length)
    args.push("--add-dir", ...extras.readableDirs);
  if (session) args.push("--resume", session);
  else if (side?.parentSessionId && side.completedTurnId)
    args.push(
      "--resume",
      side.parentSessionId,
      "--fork-session",
      "--resume-session-at",
      side.completedTurnId,
    );
  const mcpServers = mcp
    ? {
        work_system: {
          type: "http",
          url: mcp.url,
          // The token stays out of Claude's environment so Bash and the scripts it runs cannot read it.
          headers: { Authorization: `Bearer ${mcp.token}` },
        },
      }
    : {};
  args.push("--mcp-config", JSON.stringify({ mcpServers }));
  // Own process group so stopping the run also stops the commands it started.
  // Claude Code 2.1.330 offers TaskCreate and TaskUpdate for its todo list only when tasks are enabled.
  // File checkpointing lets Undo file changes rewind this prompt's file edits later (04 4-14, 4-17).
  const proc = spawn(verifiedExecutable(binary, "claude").target, args, {
    shell: false,
    cwd,
    stdio: "pipe",
    detached: true,
    env: {
      ...process.env,
      CLAUDE_CODE_ENABLE_TASKS: "1",
      CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true",
      ...claudeModelEnv(apiKey),
    },
  });
  let stopped = false,
    received = false,
    progressed = false,
    recovering = false,
    ended = false,
    // Plan mode holds the prompt until Claude Code confirms mode=plan (04 4-17).
    prompted = false,
    diagnostic = "";
  let fallback: ReturnType<typeof claudeTurn> | undefined;
  // Instructions sent before any output; a fallback process never read them.
  const unreadSteers: { id: string; text: string }[] = [];
  // Send now instructions Claude Code has queued but not read yet (04 4-17).
  const queuedSteers = new Set<string>();
  // Claude Code replays the prompt with this ID, which rewind_files later takes (04 4-14).
  const promptId = randomUUID();
  // Set while the host waits for Claude Code to end the turn it asked to interrupt.
  let interruption:
    | { requestId: string; done: Promise<void>; end: () => void }
    | undefined;
  const modeRequest = (mode: string, refused: string): SetupRequest => ({
    id: randomUUID(),
    request: { subtype: "set_permission_mode", mode },
    applied: (response) =>
      z.object({ mode: z.literal(mode) }).safeParse(response).success,
    refused: () => refused,
  });
  // The model, then the reasoning effort, then Full access and Plan (04 4-17, 5-1).
  const setupRequests: SetupRequest[] = [
    ...(model
      ? [
          {
            id: randomUUID(),
            request: { subtype: "set_model", model },
            applied: () => true,
            refused: (error: string | undefined) =>
              error || "Claude Code couldn't switch to this model.",
          },
        ]
      : []),
    ...(effort
      ? [
          {
            id: randomUUID(),
            request: {
              subtype: "apply_flag_settings",
              settings: { effortLevel: effort },
            },
            applied: () => true,
            refused: (error: string | undefined) =>
              error || "Claude Code couldn't use this reasoning effort.",
          },
        ]
      : []),
    ...(fullAccess
      ? [
          modeRequest(
            "bypassPermissions",
            "Full access is unavailable on this device.",
          ),
        ]
      : []),
    ...(planMode
      ? [modeRequest("plan", "Plan mode is unavailable for this Agent.")]
      : []),
  ];
  const requestSetup = () => {
    const next = setupRequests[0];
    if (!next) {
      if (!extras.beforePrompt) sendPrompt();
      else
        void extras
          .beforePrompt()
          .then(() => {
            if (!stopped && !recovering && proc.stdin.writable) sendPrompt();
          })
          .catch((error) => {
            if (!stopped)
              actions.finish(
                error instanceof Error
                  ? error.message
                  : "Conversation unavailable.",
              );
            stopProcessGroup(proc);
          });
      return;
    }
    send({
      type: "control_request",
      request_id: next.id,
      request: next.request,
    });
  };
  // After the result the run withdraws unread Send now instructions and asks for
  // the context window use. It finishes when Claude Code answers them all, or
  // after two seconds without an answer (04 3-18, 4-17).
  let closing:
    | {
        replies: Map<string, (response: unknown) => void>;
        finish: () => void;
        timer: NodeJS.Timeout;
      }
    | undefined;
  const settleClosing = () => {
    if (!closing) return;
    clearTimeout(closing.timer);
    const { finish } = closing;
    closing = undefined;
    finish();
  };
  // Text and thinking deltas of the top-level message streaming now, by block index.
  const streamedText = new Map<number, string>();
  // Foreground Bash calls, shown as command rows (04 3-18).
  const commands = new Map<string, { command: string; durationMs?: number }>();
  if (session || side?.fallbackPrefix)
    proc.stderr.on("data", (chunk: Buffer) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-2048);
    });
  else proc.stderr.resume();
  const recoverFromRejectedResume = (
    errorText: string,
    fallbackError: string,
  ) => {
    if (
      !session ||
      !resumeFallback ||
      stopped ||
      progressed ||
      recovering ||
      !isResumeRejected(errorText)
    )
      return false;
    recovering = true;
    stopProcessGroup(proc);
    void resumeFallback()
      .then((next) => {
        if (stopped) return;
        if (!next) {
          actions.finish(fallbackError);
          return;
        }
        actions.newSession?.();
        fallback = claudeTurn(
          binary,
          cwd,
          null,
          model,
          next.prompt,
          mcp,
          effort,
          instructions,
          actions,
          next.side,
          planMode,
          supported,
          undefined,
          apiKey,
          fullAccess,
          extras,
        );
        for (const steer of unreadSteers) fallback.steer(steer.id, steer.text);
      })
      .catch((error) => {
        if (!stopped)
          actions.finish(
            error instanceof Error ? error.message : fallbackError,
          );
      });
    return true;
  };
  proc.stdin.on("error", () => stopProcessGroup(proc));
  const send = (message: unknown) => {
    if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const lines = createInterface({ input: proc.stdout });
  const toolCalls = new Map<string, Fields>();
  // The subagent that made each tool call, so its approval's file item joins its rows.
  const toolParents = new Map<string, string>();
  const todos = new Map<string, TodoStep>();
  // Each subagent's last reported summary, keyed by the tool use ID that started it.
  const subagents = new Map<
    string,
    {
      parent?: string;
      background: boolean;
      summary: Omit<SubagentUpdate, "agentThreadId" | "progress">;
      progress?: string;
      lastText?: string;
    }
  >();
  const updateSubagent = (
    id: string,
    changes: Omit<SubagentUpdate, "agentThreadId" | "progress">,
    progress?: string,
  ) => {
    const child = subagents.get(id);
    if (!child) return;
    const patch = Object.fromEntries(
      Object.entries(changes).filter(
        ([key, value]) =>
          value !== undefined &&
          value !== child.summary[key as keyof typeof changes],
      ),
    );
    const nextProgress =
      progress && progress !== child.progress ? progress : undefined;
    if (!nextProgress && !Object.keys(patch).length) return;
    child.summary = { ...child.summary, ...patch };
    if (nextProgress) child.progress = nextProgress;
    actions.subagent(
      {
        agentThreadId: id,
        ...patch,
        ...(nextProgress && { progress: nextProgress }),
      },
      child.parent,
    );
  };
  // A subagent still running when the turn ends, also one in the background, ends with it.
  const interruptSubagents = () => {
    for (const [id, child] of subagents)
      if (child.summary.status === "running")
        updateSubagent(id, { status: "interrupted" });
  };
  let completedMessageId: string | undefined;
  let assistantModel: string | undefined;
  // The last API error the turn reported, and when a rejected usage window resets (04 6-2).
  let apiError: unknown;
  let limitResetsAt: number | undefined;
  lines.on("line", (line) => {
    received = true;
    try {
      const msg: Fields = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(line));
      if (msg.type === "user" && msg.isReplay === true) {
        if (msg.uuid === promptId) {
          actions.checkpoint?.(promptId);
          return;
        }
        if (typeof msg.uuid === "string") queuedSteers.delete(msg.uuid);
        // After the result Claude would start a new turn with a queued instruction, which this run never shows.
        if (!ended && typeof msg.uuid === "string") actions.steered?.(msg.uuid);
        return;
      }
      if (
        msg.type === "system" &&
        msg.subtype === "init" &&
        typeof msg.session_id === "string"
      ) {
        if (session && session !== msg.session_id) {
          actions.finish("Claude Code did not resume the requested session.");
          return;
        }
        if (side?.parentSessionId === msg.session_id) {
          actions.finish(
            "Claude did not open an independent side conversation.",
          );
          return;
        }
        const tools = z
          .array(z.object({ name: z.string(), status: z.string() }))
          .safeParse(msg.mcp_servers).data;
        if (
          tools?.some((s) => s.name === "work_system" && s.status === "failed")
        ) {
          actions.finish(toolsUnavailable);
          return;
        }
        actions.session(msg.session_id);
      }
      if (msg.type === "rate_limit_event") {
        const info = z
          .object({ status: z.string(), resetsAt: z.number().optional() })
          .safeParse(msg.rate_limit_info).data;
        if (info?.status === "rejected") limitResetsAt = info.resetsAt;
      }
      if (msg.type === "assistant" && typeof msg.error === "string")
        apiError = msg.error;
      // Messages a subagent produced name the tool use that started it (04 3-18).
      const parent =
        typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id
          ? msg.parent_tool_use_id
          : undefined;
      if (msg.type === "stream_event") {
        progressed = true;
        // A subagent's deltas never become the reply's answer.
        if (parent) return;
        const event = z
          .object({
            type: z.string(),
            index: z.number().int().optional(),
            delta: z
              .object({
                type: z.string(),
                text: z.string().optional(),
                thinking: z.string().optional(),
              })
              .optional(),
          })
          .safeParse(msg.event).data;
        if (event?.type === "message_start") streamedText.clear();
        if (event?.type !== "content_block_delta" || event.index === undefined)
          return;
        if (event.delta?.type === "text_delta" && event.delta.text) {
          streamedText.set(
            event.index,
            (streamedText.get(event.index) ?? "") + event.delta.text,
          );
          actions.partial?.(
            [...streamedText.entries()]
              .sort(([left], [right]) => left - right)
              .map(([, text]) => text)
              .join("\n"),
          );
        }
        if (event.delta?.type === "thinking_delta" && event.delta.thinking)
          actions.reasoning?.(event.delta.thinking);
        // input_json_delta is not shown. The completed tool_use carries the whole input.
        return;
      }
      if (msg.type === "rate_limit_event") {
        const windows = claudeRateLimits(msg.rate_limit_info);
        if (windows) actions.limits?.(windows);
        return;
      }
      if (
        msg.type === "tool_progress" &&
        typeof msg.tool_use_id === "string" &&
        typeof msg.elapsed_time_seconds === "number"
      ) {
        const command = commands.get(msg.tool_use_id);
        if (!command) return;
        command.durationMs = Math.round(msg.elapsed_time_seconds * 1000);
        actions.command?.(
          {
            id: msg.tool_use_id,
            type: "commandExecution",
            command: command.command,
            status: "inProgress",
            durationMs: command.durationMs,
          },
          false,
          parent,
        );
        return;
      }
      if (
        msg.type === "system" &&
        (msg.subtype === "hook_started" || msg.subtype === "hook_response") &&
        typeof msg.hook_id === "string"
      ) {
        const name =
          typeof msg.hook_name === "string" && msg.hook_name
            ? msg.hook_name
            : typeof msg.hook_event === "string"
              ? msg.hook_event
              : "Hook";
        const outcome =
          msg.subtype === "hook_started"
            ? "started"
            : msg.outcome === "success"
              ? "succeeded"
              : msg.outcome === "cancelled"
                ? "was cancelled"
                : "failed";
        // Hook output stays out of the log because hooks may print anything.
        actions.notice?.(
          "workSystem/hook",
          msg.hook_id,
          `${name.slice(0, 200)} hook ${outcome}`,
        );
        return;
      }
      if (msg.type === "system" && msg.subtype === "api_retry") {
        const attempt = z.number().int().positive().safeParse(msg.attempt).data;
        const most = z
          .number()
          .int()
          .positive()
          .safeParse(msg.max_retries).data;
        actions.notice?.(
          "workSystem/retry",
          typeof msg.uuid === "string" ? msg.uuid : randomUUID(),
          attempt && most
            ? `Retrying the request (attempt ${attempt} of ${most})`
            : "Retrying the request",
        );
        return;
      }
      if (msg.type === "assistant") {
        progressed = true;
        if (!parent) {
          const observed = z
            .object({ model: z.string().min(1) })
            .safeParse(msg.message).data;
          if (observed && observed.model !== "<synthetic>") {
            assistantModel = observed.model;
            actions.usage?.({ modelId: assistantModel });
          }
        }
        const calls = z
          .object({ content: z.array(z.record(z.string(), z.unknown())) })
          .parse(msg.message);
        for (const part of calls.content) {
          if (part.type !== "tool_use" || typeof part.id !== "string") continue;
          toolCalls.set(
            part.id,
            journalFields({ name: part.name, input: part.input }),
          );
          if (parent) toolParents.set(part.id, parent);
          const shell =
            part.name === "Bash"
              ? z.object({ command: z.string() }).safeParse(part.input).data
              : undefined;
          if (shell) {
            commands.set(part.id, { command: shell.command });
            actions.command?.(
              {
                id: part.id,
                type: "commandExecution",
                command: shell.command,
                status: "inProgress",
              },
              false,
              parent,
            );
          }
          // A subagent call becomes the subagent's own row instead of a tool row (04 3-6).
          if (typeof part.name !== "string" || !subagentTools.has(part.name))
            continue;
          const input = subagentInput.safeParse(part.input).data;
          subagents.set(part.id, {
            parent,
            background: input?.run_in_background === true,
            summary: {},
          });
          updateSubagent(part.id, {
            name:
              (input?.description || input?.subagent_type)?.slice(0, 256) ||
              undefined,
            status: "running",
            prompt: input?.prompt,
          });
        }
        // Displayable thinking is a reasoning row, and hidden or redacted thinking
        // leaves only the Thinking row (04 3-6, 3-18).
        if (typeof msg.uuid === "string")
          for (const [index, part] of calls.content.entries()) {
            if (part.type !== "thinking" && part.type !== "redacted_thinking")
              continue;
            const thinking =
              typeof part.thinking === "string" ? part.thinking.trim() : "";
            actions.item(
              {
                id: `${msg.uuid}:thinking:${index}`,
                type: "reasoning",
                summary: thinking ? [thinking] : [],
              },
              parent,
            );
          }
        const data = z
          .object({
            content: z.array(
              z.object({ type: z.string(), text: z.string().optional() }),
            ),
          })
          .parse(msg.message);
        // Claude Code's own message about a failed API call, such as a usage
        // limit, is the turn's error and never the reply (04 3-18).
        const body =
          msg.is_api_error_message === true
            ? ""
            : data.content
                .filter((b) => b.type === "text")
                .map((b) => b.text)
                .join("\n");
        if (parent) {
          const child = subagents.get(parent);
          if (body && child) child.lastText = body;
          if (body && typeof msg.uuid === "string")
            actions.confirmed(msg.uuid, body, undefined, undefined, parent);
        } else {
          if (typeof msg.uuid === "string") {
            completedMessageId = msg.uuid;
            if (body) actions.confirmed(msg.uuid, body);
          }
          if (body) actions.text(body);
        }
      }
      if (msg.type === "system" && msg.subtype === "compact_boundary")
        // Claude Code compacted the conversation, by itself or for /compact (04 4-16, 4-17).
        actions.item(
          {
            type: "contextCompaction",
            id: typeof msg.uuid === "string" ? msg.uuid : randomUUID(),
          },
          parent,
        );
      if (
        msg.type === "system" &&
        typeof msg.tool_use_id === "string" &&
        subagents.has(msg.tool_use_id)
      ) {
        // task_progress describes what the subagent does now. task_notification
        // reports how a subagent, also one in the background, ended.
        if (
          msg.subtype === "task_progress" &&
          typeof msg.description === "string"
        )
          updateSubagent(msg.tool_use_id, {}, msg.description || undefined);
        if (
          msg.subtype === "task_notification" &&
          typeof msg.status === "string" &&
          msg.status
        )
          updateSubagent(msg.tool_use_id, {
            status: msg.status.slice(0, 256),
            // The subagent's last message is its report, as on Codex.
            result:
              subagents.get(msg.tool_use_id)?.lastText ??
              (typeof msg.summary === "string" ? msg.summary : undefined),
          });
      }
      if (msg.type === "user") {
        const blocks =
          z
            .object({ content: z.array(z.record(z.string(), z.unknown())) })
            .safeParse(msg.message).data?.content ?? [];
        // The top-level tool_use_result describes the message's only tool result.
        const single =
          blocks.filter((part) => part.type === "tool_result").length === 1;
        for (const part of blocks) {
          if (
            part.type !== "tool_result" ||
            typeof part.tool_use_id !== "string"
          )
            continue;
          const call = toolCalls.get(part.tool_use_id);
          if (!call) continue;
          const input = z
            .object({ file_path: z.string() })
            .safeParse(call.input).data;
          const image = z
            .array(z.object({ type: z.string() }))
            .safeParse(part.content)
            .data?.some((b) => b.type === "image");
          // An image Read becomes the viewed-image row Codex records (04 3-18).
          if (
            call.name === "Read" &&
            input &&
            image &&
            part.is_error !== true
          ) {
            actions.item(
              {
                id: part.tool_use_id,
                type: "imageView",
                path: input.file_path,
              },
              parent,
            );
            toolCalls.delete(part.tool_use_id);
            continue;
          }
          const result =
            typeof part.content === "string"
              ? part.content
              : z
                  .array(
                    z.object({ type: z.string(), text: z.string().optional() }),
                  )
                  .safeParse(part.content)
                  .data?.filter((b) => b.type === "text")
                  .map((b) => b.text)
                  .join("\n");
          const structured = single ? msg.tool_use_result : undefined;
          const child = subagents.get(part.tool_use_id);
          if (child) {
            // A background subagent's result only says it started. Its
            // task_notification reports how it ends, which a later result never replaces.
            const running = child.summary.status === "running";
            if (running && part.is_error === true)
              updateSubagent(part.tool_use_id, { status: "failed", result });
            else if (running && !child.background)
              updateSubagent(part.tool_use_id, {
                status: "completed",
                result: child.lastText ?? result,
              });
            toolCalls.delete(part.tool_use_id);
            continue;
          }
          const command = commands.get(part.tool_use_id);
          if (command) {
            // Claude Code 2.1.330 sends foreground output only with the result (04 3-18).
            actions.command?.(
              {
                id: part.tool_use_id,
                type: "commandExecution",
                command: command.command,
                status: part.is_error === true ? "failed" : "completed",
                aggregatedOutput: result ?? "",
                ...(command.durationMs !== undefined && {
                  durationMs: command.durationMs,
                }),
              },
              true,
              parent,
            );
            commands.delete(part.tool_use_id);
            toolCalls.delete(part.tool_use_id);
            continue;
          }
          // Todo tools update the run's todo list instead of adding tool rows (04 3-18).
          // A subagent's todo calls stay in its own rows.
          if (
            !parent &&
            part.is_error !== true &&
            applyTodo(todos, call, structured, result ?? "")
          ) {
            actions.todos([...todos.values()]);
            toolCalls.delete(part.tool_use_id);
            continue;
          }
          // TaskGet and TaskList only read the list.
          if (
            !parent &&
            part.is_error !== true &&
            (call.name === "TaskGet" || call.name === "TaskList")
          ) {
            toolCalls.delete(part.tool_use_id);
            continue;
          }
          actions.confirmed(
            part.tool_use_id,
            result ?? "",
            call,
            { failed: part.is_error === true, result: structured },
            parent,
          );
          toolCalls.delete(part.tool_use_id);
        }
      }
      if (msg.type === "control_cancel_request") {
        const canceled = z
          .object({ request_id: z.string() })
          .safeParse(msg).data;
        if (canceled) actions.canceled?.(canceled.request_id);
      }
      if (msg.type === "control_request") {
        progressed = true;
        const { request_id, request } = z
          .object({
            request_id: z.string(),
            request: z.object({
              subtype: z.string(),
              tool_name: z.string().optional(),
              input: z.record(z.string(), z.unknown()).optional(),
              tool_use_id: z.string().optional().catch(undefined),
              decision_reason: z.string().optional().catch(undefined),
              permission_suggestions: z
                .array(z.record(z.string(), z.unknown()))
                .optional()
                .catch(undefined),
              suppress_always_allow_rule: z
                .boolean()
                .optional()
                .catch(undefined),
              mcp_server_name: z.string().optional().catch(undefined),
              message: z.string().optional().catch(undefined),
              mode: z.string().optional().catch(undefined),
              url: z.string().optional().catch(undefined),
              elicitation_id: z.string().optional().catch(undefined),
              requested_schema: z
                .record(z.string(), z.unknown())
                .optional()
                .catch(undefined),
              property_order: z.array(z.string()).optional().catch(undefined),
            }),
          })
          .parse(msg);
        const input =
          request.subtype === "elicitation"
            ? elicitationCard(request_id, request)
            : undefined;
        if (input && actions.elicitation) {
          actions.elicitation(input, (response) =>
            send({
              type: "control_response",
              response: { subtype: "success", request_id, response },
            }),
          );
        } else if (request.subtype !== "can_use_tool" || !request.input) {
          send({
            type: "control_response",
            response: {
              subtype: "error",
              request_id,
              error: "Unsupported request.",
            },
          });
        } else {
          actions.approval(
            {
              id: request_id,
              tool: request.tool_name ?? "Tool",
              input: request.input,
              toolUseId: request.tool_use_id,
              parent: request.tool_use_id
                ? toolParents.get(request.tool_use_id)
                : undefined,
              reason: request.decision_reason,
              suggestions: request.permission_suggestions,
              suppressAlwaysAllow: request.suppress_always_allow_rule === true,
            },
            (allow, message, updatedInput, updatedPermissions) => {
              // Starting the plan returns a Full access run to bypassPermissions (04 5-1, 5-10).
              const permissions = [
                ...(updatedPermissions ?? []),
                ...(fullAccess && request.tool_name === "ExitPlanMode"
                  ? [
                      {
                        type: "setMode",
                        mode: "bypassPermissions",
                        destination: "session",
                      },
                    ]
                  : []),
              ];
              send({
                type: "control_response",
                response: {
                  subtype: "success",
                  request_id,
                  response: allow
                    ? {
                        behavior: "allow",
                        updatedInput: updatedInput ?? request.input,
                        ...(permissions.length > 0 && {
                          updatedPermissions: permissions,
                        }),
                      }
                    : {
                        behavior: "deny",
                        message: message ?? "Declined by the user.",
                      },
                },
              });
            },
          );
        }
      }
      if (msg.type === "control_response" && interruption) {
        const reply = z
          .object({ subtype: z.string(), request_id: z.string() })
          .safeParse(msg.response).data;
        // A rejected interrupt ends no turn, so the host stops the process instead.
        if (
          reply?.request_id === interruption.requestId &&
          reply.subtype !== "success"
        )
          interruption.end();
      }
      const reply =
        msg.type === "control_response"
          ? z
              .object({
                subtype: z.string(),
                request_id: z.string(),
                error: z.string().optional().catch(undefined),
                response: z.unknown().optional(),
              })
              .safeParse(msg.response).data
          : undefined;
      const pendingSetup = setupRequests[0];
      if (reply && reply.request_id === pendingSetup?.id) {
        // A run stopped before the answer never sends its prompt.
        if (stopped) return;
        // A run never shows a model, effort or mode Claude Code did not apply.
        if (
          reply.subtype === "success" &&
          pendingSetup.applied(reply.response)
        ) {
          setupRequests.shift();
          requestSetup();
        } else {
          actions.finish(pendingSetup.refused(reply.error));
          stopProcessGroup(proc);
        }
      }
      const closingReply = reply && closing?.replies.get(reply.request_id);
      if (reply && closing && closingReply) {
        closingReply(reply.subtype === "success" ? reply.response : undefined);
        closing.replies.delete(reply.request_id);
        if (!closing.replies.size) settleClosing();
      }
      if (msg.type === "result") {
        ended = true;
        const usage = claudeResultUsage(msg.modelUsage, assistantModel);
        if (usage) actions.usage?.(usage);
        interruptSubagents();
        // The aborted turn ends as interrupted through the caller, not as a failure.
        if (interruption && msg.is_error) {
          interruption.end();
          return;
        }
        if (
          msg.is_error &&
          recoverFromRejectedResume(
            resultErrorText(msg, diagnostic),
            "Claude Code could not complete the turn.",
          )
        )
          return;
        // Any failure shows what Claude Code reported (04 6-2).
        if (msg.is_error) {
          actions.finish(
            resultErrorText(msg, "") ||
              "Claude Code could not complete the turn.",
            undefined,
            claudeAccountFailure(apiError, limitResetsAt),
          );
          return;
        }
        if (typeof msg.result === "string") actions.text(msg.result);
        const messageId = completedMessageId;
        if (stopped || !proc.stdin.writable) {
          actions.finish(undefined, messageId);
          return;
        }
        const requests = new Map<
          string,
          { request: Fields; reply: (response: unknown) => void }
        >();
        // A queued Send now instruction would start a turn nobody watches, so
        // it is withdrawn and returns as not delivered (04 3-9, 4-17).
        for (const id of queuedSteers)
          requests.set(randomUUID(), {
            request: { subtype: "cancel_async_message", message_uuid: id },
            reply: () => {},
          });
        if (actions.context)
          requests.set(randomUUID(), {
            request: { subtype: "get_context_usage", detail: "summary" },
            reply: (response) => {
              const usage = contextReply.safeParse(response).data;
              if (usage) actions.context?.(usage);
            },
          });
        if (!requests.size) {
          actions.finish(undefined, messageId);
          return;
        }
        closing = {
          replies: new Map(
            [...requests].map(([id, { reply }]) => [id, reply] as const),
          ),
          finish: () => actions.finish(undefined, messageId),
          timer: setTimeout(() => settleClosing(), 2000),
        };
        for (const [id, { request }] of requests)
          send({ type: "control_request", request_id: id, request });
      }
    } catch {
      actions.finish("Invalid Claude Code response.");
    }
  });
  proc.once("error", () => actions.finish("Claude Code could not start."));
  proc.once("close", (code) => {
    if (recovering) return;
    if (closing) {
      settleClosing();
      return;
    }
    interruptSubagents();
    // The host that asked to interrupt finishes the run as interrupted (04 41),
    // and a fallback would start a turn nobody is watching.
    if (interruption) {
      interruption.end();
      return;
    }
    // Retry only a rejected CLI option before any protocol output or model turn.
    if (
      !stopped &&
      !received &&
      code &&
      side?.fallbackPrefix &&
      (/unknown option ['"]?--(?:resume-session-at|fork-session)\b/i.test(
        diagnostic,
      ) ||
        isResumeRejected(diagnostic))
    ) {
      actions.newSession?.();
      try {
        fallback = claudeTurn(
          binary,
          cwd,
          null,
          model,
          prompt,
          mcp,
          effort,
          instructions,
          actions,
          {
            parentSessionId: side.parentSessionId,
            prefix: side.fallbackPrefix,
            childHistory: side.childHistory,
          },
          planMode,
          supported,
          undefined,
          apiKey,
          fullAccess,
          extras,
        );
      } catch {
        actions.finish("Claude Code could not start.");
        return;
      }
      for (const steer of unreadSteers) fallback.steer(steer.id, steer.text);
      return;
    }
    if (
      code &&
      recoverFromRejectedResume(diagnostic, "Claude Code stopped unexpectedly.")
    )
      return;
    actions.finish("Claude Code stopped unexpectedly.");
  });
  function sendPrompt() {
    prompted = true;
    const images = (extras.images ?? []).map((image) => ({
      type: "image",
      source: { type: "base64", media_type: image.mediaType, data: image.data },
    }));
    const text = side?.prefix
      ? [
          { type: "text", text: side.prefix },
          {
            type: "text",
            text: [side.childHistory, prompt].filter(Boolean).join("\n\n"),
          },
        ]
      : [{ type: "text", text: prompt }];
    send({
      type: "user",
      message: {
        role: "user",
        content: side?.prefix || images.length ? [...text, ...images] : prompt,
      },
      parent_tool_use_id: null,
      session_id: session ?? "",
      uuid: promptId,
    });
  }
  // Leaving plan through ExitPlanMode returns Claude Code to the default mode it
  // started in, or to bypassPermissions in a Full access run.
  requestSetup();
  return {
    /** Whether Send now can be confirmed, which needs --replay-user-messages (04 1-12, 3-9). */
    steerable: passes("--replay-user-messages"),
    stop: () => {
      stopped = true;
      settleClosing();
      fallback?.stop();
      interruption?.end();
      proc.stdin.end();
      stopProcessGroup(proc);
    },
    /** Asks Claude Code to end the current turn (04 41) and waits until it does, at most five seconds. */
    interrupt: (): Promise<void> => {
      if (fallback) return fallback.interrupt();
      if (recovering) {
        stopped = true;
        return Promise.resolve();
      }
      if (interruption) return interruption.done;
      if (stopped || !proc.stdin.writable) return Promise.resolve();
      // Before the prompt no turn runs, so there is nothing to interrupt.
      if (!prompted) {
        stopped = true;
        return Promise.resolve();
      }
      let end = () => {};
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        end = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      interruption = { requestId: randomUUID(), done, end };
      send({
        type: "control_request",
        request_id: interruption.requestId,
        request: { subtype: "interrupt" },
      });
      return done;
    },
    /**
     * Queues an additional instruction that Claude Code reads after the current tool (04 3-9, 41).
     * Returns false when the turn can no longer take input.
     */
    steer: (id: string, text: string): boolean => {
      if (fallback) return fallback.steer(id, text);
      if (recovering) {
        if (stopped || interruption || !passes("--replay-user-messages"))
          return false;
        unreadSteers.push({ id, text });
        return true;
      }
      // Before the prompt an instruction would reach Claude Code as the first message,
      // and without replayed messages the run could never confirm it.
      if (
        stopped ||
        ended ||
        interruption ||
        !prompted ||
        !proc.stdin.writable ||
        !passes("--replay-user-messages")
      )
        return false;
      send({
        type: "user",
        message: { role: "user", content: text },
        parent_tool_use_id: null,
        session_id: "",
        priority: "next",
        uuid: id,
      });
      queuedSteers.add(id);
      if (!received) unreadSteers.push({ id, text });
      return true;
    },
  };
}

/**
 * Sends /compact to a Claude Code session only when this installation provides
 * it, and confirms the result with compact_boundary (04 4-17).
 */
export async function claudeCompact(
  binary: HarnessExecutable,
  cwd: string,
  session: string,
  model: string | null,
  onStop: (stop: () => void) => void,
  apiKey?: string,
  beforeSend?: () => Promise<void>,
) {
  const args = [
    "-p",
    "--verbose",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--resume",
    session,
  ];
  if (model) args.push("--model", model);
  const proc = spawn(verifiedExecutable(binary, "claude").target, args, {
    shell: false,
    cwd,
    stdio: "pipe",
    detached: true,
    env: { ...process.env, ...claudeModelEnv(apiKey) },
  });
  onStop(() => stopProcessGroup(proc));
  proc.stderr.resume();
  const send = (message: unknown) => {
    if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const lines = createInterface({ input: proc.stdout });
  // Compaction asks the model to summarize the conversation, which can take a while.
  const timer = setTimeout(() => stopProcessGroup(proc), 10 * 60 * 1000);
  try {
    await new Promise<void>((resolve, reject) => {
      let compacted = false,
        requested = false;
      proc.once("error", () =>
        reject(new Error("Claude Code could not start.")),
      );
      proc.stdin.on("error", () => stopProcessGroup(proc));
      proc.once("close", () =>
        reject(new Error("Claude Code stopped before compacting context.")),
      );
      lines.on("line", (line) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        const msg = z.record(z.string(), z.unknown()).safeParse(parsed).data;
        if (!msg) return;
        const init = z
          .object({
            type: z.literal("control_response"),
            response: z.object({
              subtype: z.string(),
              request_id: z.literal("compact"),
              error: z.string().optional(),
              response: z
                .object({
                  commands: z
                    .array(
                      z.object({
                        name: z.string(),
                        disabled: z.boolean().optional(),
                      }),
                    )
                    .optional(),
                })
                .optional(),
            }),
          })
          .safeParse(msg).data;
        if (init) {
          if (init.response.subtype !== "success") {
            reject(
              new Error(init.response.error || "Context compaction failed."),
            );
            return;
          }
          const commands = init.response.response?.commands ?? [];
          const compact = commands.some(
            (c) => !c.disabled && c.name.replace(/^\//u, "") === "compact",
          );
          if (!compact) {
            reject(
              new LocalError(
                "compact_unavailable",
                "Claude Code on this device doesn't provide /compact.",
                409,
              ),
            );
            return;
          }
          if (requested) return;
          requested = true;
          const write = () =>
            send({
              type: "user",
              message: { role: "user", content: "/compact" },
              parent_tool_use_id: null,
              session_id: session,
            });
          if (beforeSend) void beforeSend().then(write, reject);
          else write();
        }
        if (msg.type === "system" && msg.subtype === "compact_boundary")
          compacted = true;
        if (msg.type === "result") {
          if (compacted && !msg.is_error) resolve();
          else
            reject(
              new Error(
                msg.is_error && typeof msg.result === "string" && msg.result
                  ? msg.result
                  : "Context compaction failed.",
              ),
            );
        }
      });
      send({
        type: "control_request",
        request_id: "compact",
        request: { subtype: "initialize" },
      });
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    stopProcessGroup(proc);
  }
}

const rewindReply = z.object({
  canRewind: z.boolean(),
  error: z.string().optional(),
  filesChanged: z.array(z.string()).optional(),
  insertions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
});
export type ClaudeRewind = z.infer<typeof rewindReply>;

/**
 * Asks Claude Code to rewind a session's checkpointed files to before the
 * prompt with this user message ID (04 4-14, 4-17). A dry run only reports
 * the files it would change. A rewind Claude Code refuses rejects with its reason.
 */
export async function claudeRewind(
  binary: HarnessExecutable,
  cwd: string,
  session: string,
  userMessageId: string,
  dryRun: boolean,
  apiKey?: string,
): Promise<ClaudeRewind> {
  const proc = spawn(
    verifiedExecutable(binary, "claude").target,
    [
      "-p",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--resume",
      session,
    ],
    {
      cwd,
      shell: false,
      stdio: "pipe",
      detached: true,
      env: {
        ...process.env,
        CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "true",
        ...claudeModelEnv(apiKey),
      },
    },
  );
  proc.stderr.resume();
  const lines = createInterface({ input: proc.stdout });
  const timer = setTimeout(() => stopProcessGroup(proc), 30_000);
  const requestId = randomUUID();
  try {
    return await new Promise<ClaudeRewind>((resolve, reject) => {
      proc.once("error", () =>
        reject(new Error("Claude Code could not start.")),
      );
      proc.stdin.on("error", () => stopProcessGroup(proc));
      proc.once("close", () =>
        reject(new Error("Claude Code stopped before restoring files.")),
      );
      lines.on("line", (line) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return;
        }
        const reply = z
          .object({
            type: z.literal("control_response"),
            response: z.object({
              subtype: z.string(),
              request_id: z.literal(requestId),
              error: z.string().optional(),
              response: z.unknown().optional(),
            }),
          })
          .safeParse(parsed).data?.response;
        if (!reply) return;
        if (reply.subtype !== "success") {
          reject(
            new Error(reply.error || "Claude Code couldn't restore files."),
          );
          return;
        }
        const result = rewindReply.safeParse(reply.response).data;
        if (result) resolve(result);
        else reject(new Error("Invalid Claude Code response."));
      });
      proc.stdin.write(
        `${JSON.stringify({
          type: "control_request",
          request_id: requestId,
          request: {
            subtype: "rewind_files",
            user_message_id: userMessageId,
            dry_run: dryRun,
          },
        })}\n`,
      );
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    proc.stdin.end();
    stopProcessGroup(proc);
  }
}

export async function inspectClaude(binary: HarnessExecutable, cwd: string) {
  const proc = spawn(
    verifiedExecutable(binary, "claude").target,
    [
      "-p",
      "--no-session-persistence",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--permission-mode",
      "default",
      "--permission-prompts",
      "host",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
    ],
    { cwd, shell: false, stdio: "pipe" },
  );
  proc.stderr.resume();
  const lines = createInterface({ input: proc.stdout });
  const timer = setTimeout(() => proc.kill(), 15000);
  try {
    return await new Promise<{
      state: "ready" | "signed_out";
      account?: { email: string };
      skills: Skill[];
      models: {
        model: string;
        displayName: string;
        supportedReasoningEfforts: { reasoningEffort: string }[];
        contextWindow?: number;
      }[];
    }>((resolve, reject) => {
      proc.once("error", reject);
      proc.stdin.once("error", reject);
      proc.once("exit", () =>
        reject(new Error("Claude Code could not be inspected.")),
      );
      lines.on("line", (line) => {
        try {
          const result = z
            .object({
              type: z.literal("control_response"),
              response: z.object({
                subtype: z.literal("success"),
                request_id: z.literal("inspect"),
                response: z.object({
                  account: z
                    .object({
                      tokenSource: z.string().optional(),
                      email: z.string().optional(),
                    })
                    .nullable(),
                  commands: z
                    .array(
                      z.object({
                        name: z.string(),
                        description: z.string(),
                        builtin: z.boolean().optional(),
                        disabled: z.boolean().optional(),
                      }),
                    )
                    .optional(),
                  models: z.array(
                    z.object({
                      value: z.string(),
                      ...windowFields,
                      displayName: z.string(),
                      supportedEffortLevels: z.array(z.string()).nullish(),
                    }),
                  ),
                }),
              }),
            })
            .safeParse(JSON.parse(line));
          if (!result.success) return;
          const { account, models, commands } = result.data.response.response;
          resolve({
            state:
              account &&
              (account.email ||
                (account.tokenSource && account.tokenSource !== "none"))
                ? "ready"
                : "signed_out",
            account: account?.email ? { email: account.email } : undefined,
            skills: (commands ?? [])
              .filter((c) => !c.builtin)
              .map((c) => ({
                name: c.name.replace(/^\//u, ""),
                description: c.description,
                source: "Claude Code",
                enabled: !c.disabled,
              })),
            models: models.map((m) => ({
              model: m.value,
              ...(reportedWindow(m) && { contextWindow: reportedWindow(m) }),
              displayName: m.displayName,
              supportedReasoningEfforts: (m.supportedEffortLevels ?? []).map(
                (reasoningEffort) => ({ reasoningEffort }),
              ),
            })),
          });
        } catch {
          reject(new Error("Invalid Claude Code response."));
        }
      });
      proc.stdin.end(
        `${JSON.stringify({ type: "control_request", request_id: "inspect", request: { subtype: "initialize" } })}\n`,
      );
    });
  } finally {
    clearTimeout(timer);
    lines.close();
    proc.kill();
  }
}
