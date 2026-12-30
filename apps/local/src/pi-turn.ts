import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  Agent,
  type AgentMessage,
  type AgentTool,
  DEFAULT_COMPACTION_SETTINGS,
  estimateContextTokens,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type ImageContent,
  type Message,
  type Model,
  streamSimple,
  type Tool,
  Type,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import { writeWithAiInstructions } from "./agent-instructions.ts";
import type { Fields } from "./codex.ts";
import { LocalError } from "./http.ts";
import { codingTools, type ToolOptions } from "./pi/coding-tools.ts";
import type { PiRecorder, PiToolContext } from "./pi/context.ts";
import {
  compactionInput,
  fitLive,
  groundedSummary,
  inputLimit,
  instructionTokens,
  messageTokens,
  minimumGroundedTokens,
  referenceMessages,
  savedTokens,
  summaryPrompt,
  tooLarge,
} from "./pi/memory.ts";
import { projectContext } from "./pi/project-context.ts";
import { piPayload } from "./pi/prompt-cache.ts";
import { renderReview, reviewRubric } from "./pi/review.ts";
import { discoverTools } from "./pi/tool-search.ts";
import { webFetchTool } from "./pi/web-tools.ts";
import { piFailure } from "./pi-failure.ts";
import type { Run } from "./private-store.ts";
import { memoryPolicy } from "./thread-memory.ts";

export type PiConnection = {
  model: Model<"openai-completions" | "openai-responses">;
  apiKey: string;
  chatGPTPlan?: true;
};

// Restore only the visible posts. The native journal may also contain private
// thinking, tool input, credentials or approvals, which are not chat history.
function priorMessages(
  runs: readonly Run[],
  connection: PiConnection,
  planFor?: (run: Run) => string | undefined,
) {
  const messages: Message[] = [];
  const starts: number[] = [];
  for (const run of runs) {
    starts.push(messages.length);
    messages.push({
      role: "user",
      content: run.prompt,
      timestamp: Date.parse(run.createdAt),
    });
    if (run.state !== "completed" || !run.answer) continue;
    const plan = planFor?.(run);
    messages.push({
      role: "assistant",
      content: [
        {
          type: "text",
          text: plan
            ? `${run.answer}\n\n<proposed_plan>\n${plan}\n</proposed_plan>`
            : run.answer,
        },
      ],
      api: connection.model.api,
      provider: connection.model.provider,
      model: run.settings?.model ?? connection.model.id,
      stopReason: "stop",
      timestamp: Date.parse(run.endedAt ?? run.createdAt),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
  }
  starts.push(messages.length);
  return { messages, starts };
}

async function summarize(
  connection: PiConnection,
  runs: readonly Run[],
  signal: AbortSignal,
  query: string,
  planFor?: (run: Run) => string | undefined,
  countUsage?: (agent: Agent) => () => void,
  beforeSend?: () => Promise<void>,
) {
  signal.throwIfAborted();
  const input = compactionInput(
    runs,
    query,
    connection.model.contextWindow || fallbackContextWindow,
    planFor,
  );
  const summarizer = newAgent(connection, summaryPrompt, [], [], "off");
  const uncount = countUsage?.(summarizer);
  const stop = () => summarizer.abort();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await beforeSend?.();
    signal.throwIfAborted();
    await summarizer.prompt(input.prompt);
    signal.throwIfAborted();
    checkAnswer(summarizer, connection);
    return input.save(lastText(summarizer));
  } finally {
    signal.removeEventListener("abort", stop);
    uncount?.();
  }
}

export type PiCompactOptions = {
  beforeSend?: () => Promise<void>;
  history: readonly Run[];
  /** Authorized originals through the saved boundary, checked again at replay. */
  coveredHistory?: readonly Run[];
  query?: string;
  planFor?: (run: Run) => string | undefined;
  /** The thread's latest compaction summary, which covers the runs before history. */
  summary?: string;
  signal: AbortSignal;
};

/** Compact context from the composer's Context menu summarizes every earlier run (04 4-16). */
export async function piCompact(connection: PiConnection, o: PiCompactOptions) {
  return summarize(
    connection,
    [...(o.coveredHistory ?? []), ...o.history],
    o.signal,
    o.query ?? "",
    o.planFor,
    undefined,
    o.beforeSend,
  );
}

/** Estimated size of the compacted context, before observed usage is available. */
export function compactedTokens(summary: string) {
  return savedTokens(summary);
}

const choice = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 160 }),
  description: Type.String({ maxLength: 500 }),
});
const question = Type.Object({
  header: Type.String({ minLength: 1, maxLength: 80 }),
  question: Type.String({ minLength: 1, maxLength: 1000 }),
  options: Type.Array(choice, { minItems: 2, maxItems: 5 }),
});
type Ask = (questions: Fields[]) => Promise<Fields>;
function questionTool(ask: Ask): AgentTool<typeof question, undefined> {
  return {
    name: "request_user_input",
    label: "Ask a question",
    description:
      "Ask the user to choose an option and wait for their answer before continuing.",
    parameters: question,
    execute: async (_id, input) => {
      if (
        new Set(input.options.map((o) => o.label)).size !== input.options.length
      )
        throw new Error("Each option needs a distinct label.");
      const answer = await ask([
        { ...input, id: "choice", isOther: false, isSecret: false },
      ]);
      return {
        content: [{ type: "text", text: JSON.stringify(answer) }],
        details: undefined,
      };
    },
  };
}

const attachmentInput = Type.Object({ id: Type.String({ format: "uuid" }) });
type LoadedAttachment = {
  lines: string[];
  images: ImageContent[];
  verifyOriginal?: () => Promise<void>;
};
type ReadAttachment = (id: string) => Promise<LoadedAttachment>;
function attachmentTool(
  read: ReadAttachment,
  checks: Set<() => Promise<void>>,
): AgentTool<typeof attachmentInput, undefined> {
  return {
    name: "attachment_get",
    label: "Open attachment",
    description:
      "Read a Work System attachment by ID with your current access. The result includes its local path and, for supported models, the image.",
    parameters: attachmentInput,
    execute: async (_callId, { id }) => {
      const result = await read(z.uuid().parse(id));
      if (result.verifyOriginal) checks.add(result.verifyOriginal);
      return {
        content: [
          { type: "text", text: result.lines.join("\n") },
          ...result.images,
        ],
        details: undefined,
      };
    },
  };
}

const planInput = Type.Object({
  explanation: Type.Optional(Type.String({ maxLength: 4000 })),
  plan: Type.Array(
    Type.Object({
      step: Type.String({ minLength: 1, maxLength: 1000 }),
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("in_progress"),
        Type.Literal("completed"),
      ]),
    }),
    { maxItems: 100 },
  ),
});
// The todo list tool of Codex CLI (update_plan), shown like Codex's turn/plan/updated (04 3-6).
function todoTool(ctx: PiToolContext): AgentTool<typeof planInput, undefined> {
  return {
    name: "update_plan",
    label: "Update plan",
    description:
      "Updates the task plan. Provide an optional explanation and a list of plan items, each with a step and status. At most one step can be in_progress at a time. Use it for work with several steps and keep it current as you go.",
    parameters: planInput,
    execute: async (_id, input) => {
      ctx.record.notify("turn/plan/updated", {
        ...(input.explanation && { explanation: input.explanation }),
        plan: input.plan.map((p) => ({
          step: p.step,
          status: p.status === "in_progress" ? "inProgress" : p.status,
        })),
      });
      return {
        content: [{ type: "text", text: "Plan updated" }],
        details: undefined,
      };
    },
  };
}

const planModeInstructions =
  "Plan mode is on. Use read-only tools and request_user_input for decisions. Never change files or run mutating commands. Return the full Markdown plan inside <proposed_plan> and </proposed_plan>, including the full revision after feedback.";
const proposedPlan = /<proposed_plan>\s*([\s\S]*?)\s*<\/proposed_plan>/;
// Used when the provider's model list gives no context window, as pi coding agent does.
const fallbackContextWindow = 128_000;

export type PiTurnOptions = {
  beforeSend?: () => Promise<void>;
  prompt: string;
  images: ImageContent[];
  ask: Ask;
  readAttachment?: ReadAttachment;
  instructions: string;
  sideHistory?: string;
  importedHistory?: string;
  history: readonly Run[];
  /** Authorized originals through the saved boundary, checked again at replay. */
  coveredHistory?: readonly Run[];
  query?: string;
  /** The thread's latest compaction summary, which covers the runs before history. */
  summary?: string;
  /**
   * Saves a new summary. through is the last earlier run it covers, or null
   * when it covers no earlier run beyond the previous summary.
   */
  onCompacted?: (summary: string, through: string | null) => void;
  /** The plan a Plan mode run proposed, which the next run implements (04 5-10). */
  planFor?: (run: Run) => string | undefined;
  signal: AbortSignal;
  /** The text of the message the model is writing now. */
  onText: (text: string) => void;
  /** The AI thread, whose "Allow for this session" grants apply. */
  threadId: string;
  tools: Omit<PiToolContext, "signal">;
  planMode: boolean;
  /**
   * A Review run: Codex's reviewer rubric with read-only tools and no earlier
   * conversation, answering with the formatted findings (04 4-15).
   */
  review?: boolean;
  effort?: string | null;
  /** Tools that Work System adds to this turn, such as its MCP tools. */
  extraTools?: (ctx: PiToolContext) => AgentTool[];
  /** Receives the function that delivers an additional instruction at the next tool boundary (04 3-9). */
  onSteer?: (steer: (promptId: string, text: string) => boolean) => void;
  steered?: (promptId: string) => void;
  /**
   * The tokens this run has used so far, and after each main model call the
   * size of its context (04 3-6, Agent 실행 경험 기준 6).
   */
  onUsage?: (usage: PiUsage) => void;
  /** The account's usage limits a ChatGPT plan response reported, in Codex's rateLimits shape. */
  onAccountLimits?: (snapshot: unknown) => void;
};

type Tokens = { inputTokens: number; outputTokens: number };
export type PiUsage = Tokens & {
  context?: Tokens & { totalTokens: number; window: number | null };
};

const thinkingLevels = new Map<string, ThinkingLevel>([
  ["minimal", "minimal"],
  ["low", "low"],
  ["medium", "medium"],
  ["high", "high"],
  ["xhigh", "xhigh"],
  ["max", "xhigh"],
]);
function thinkingLevel(
  connection: PiConnection,
  effort?: string | null,
): ThinkingLevel {
  if (!connection.model.reasoning || !effort) return "off";
  return thinkingLevels.get(effort) ?? "off";
}

// The patched pi-ai stream reports hosted web_search_call items with these events.
const webSearchEvent = z.object({
  type: z.enum(["web_search_start", "web_search_end"]),
  item: z
    .object({
      id: z.string(),
      action: z.object({ type: z.string() }).passthrough().optional(),
    })
    .passthrough(),
});
const webSearchActions = new Map([
  ["search", "search"],
  ["open_page", "openPage"],
  ["find", "findInPage"],
  ["find_in_page", "findInPage"],
]);

/** A hosted web search as the webSearch item Codex records in the work log (04 3-6). */
function webSearchItem({ id, action }: z.infer<typeof webSearchEvent>["item"]) {
  const query = action && "query" in action ? action.query : "";
  return {
    id,
    type: "webSearch",
    query: typeof query === "string" ? query : "",
    action: {
      ...action,
      type: webSearchActions.get(action?.type ?? "") ?? "other",
    },
  };
}

type LimitWindow = {
  usedPercent?: number;
  windowDurationMins?: number;
  resetsAt?: number;
};
const limitFields = new Map<string, keyof LimitWindow>([
  ["used-percent", "usedPercent"],
  ["window-minutes", "windowDurationMins"],
  ["reset-at", "resetsAt"],
]);

/**
 * Codex's rateLimits snapshot from the usage headers of a ChatGPT plan
 * response, such as x-codex-primary-used-percent and x-codex-secondary-reset-at.
 */
function rateLimitHeaders(headers: Record<string, string>) {
  const buckets: Record<
    string,
    {
      limitId: string;
      limitName: string | null;
      primary?: LimitWindow;
      secondary?: LimitWindow;
    }
  > = {};
  for (const [name, value] of Object.entries(headers)) {
    const [, limit, window, field] =
      /^x-(.+)-(primary|secondary)-([a-z-]+)$/.exec(name.toLowerCase()) ?? [];
    const key = limitFields.get(field ?? "");
    const number = Number(value);
    if (!limit || !key || !Number.isFinite(number)) continue;
    const limitId = limit.replaceAll("-", "_");
    buckets[limitId] ??= {
      limitId,
      limitName: headers[`x-${limit}-limit-name`] ?? null,
    };
    const side = window === "primary" ? "primary" : "secondary";
    buckets[limitId][side] = { ...buckets[limitId][side], [key]: number };
  }
  return Object.keys(buckets).length
    ? { rateLimitsByLimitId: buckets }
    : undefined;
}

/** What the agents of one turn share. Without record there is no web search. */
type AgentTurn = Pick<PiToolContext, "permission"> & {
  record?: PiRecorder;
  onAccountLimits?: (snapshot: unknown) => void;
  threadId?: string;
  extraCount?: number;
};

function newAgent(
  connection: PiConnection,
  systemPrompt: string,
  tools: AgentTool[],
  messages: Message[],
  level: ThinkingLevel,
  // A ChatGPT plan model also gets the hosted web search, whose searches go to
  // the work log, and reports the account's usage limits.
  turn?: AgentTurn,
  transformContext?: (messages: AgentMessage[]) => Promise<AgentMessage[]>,
  /** The tools each model request carries, when the run holds back some of its tools. */
  discovery?: ReturnType<typeof discoverTools>,
) {
  const plan = connection.chatGPTPlan ? turn : undefined;
  const searches = plan?.record;
  return new Agent({
    initialState: {
      model: connection.model,
      systemPrompt,
      tools,
      messages,
      thinkingLevel: level,
    },
    ...(transformContext && { transformContext }),
    ...((searches || discovery) && {
      streamFn: (model, context, options) => {
        const source = streamSimple(
          model,
          discovery
            ? { ...context, tools: discovery.offered(context.tools ?? []) }
            : context,
          options,
        );
        if (!searches) return source;
        const relay = createAssistantMessageEventStream();
        void (async () => {
          for await (const event of source) {
            const search = webSearchEvent.safeParse(event);
            if (!search.success) {
              relay.push(event);
              continue;
            }
            const item = webSearchItem(search.data.item);
            if (search.data.type === "web_search_start") searches.started(item);
            else searches.completed(item);
          }
          relay.end();
        })();
        return relay;
      },
    }),
    getApiKey: () => connection.apiKey,
    onPayload: piPayload(connection, {
      threadId: turn?.threadId,
      extraCount: turn?.extraCount,
      evictDiscovery: discovery?.evict,
      webSearch: searches ? plan?.permission : undefined,
    }),
    ...(connection.chatGPTPlan
      ? {
          onResponse: ({ headers }) => {
            const snapshot = rateLimitHeaders(headers);
            if (snapshot) plan?.onAccountLimits?.(snapshot);
          },
        }
      : {}),
  });
}

function lastText(agent: Agent) {
  const answer = agent.state.messages.at(-1);
  return answer?.role === "assistant"
    ? answer.content
        .flatMap((c) => (c.type === "text" ? [c.text] : []))
        .join("")
    : "";
}

function checkAnswer(agent: Agent, connection: PiConnection) {
  const answer = agent.state.messages.at(-1);
  if (
    answer?.role !== "assistant" ||
    (answer.stopReason !== "stop" &&
      (connection.chatGPTPlan || answer.stopReason !== "length"))
  )
    throw new LocalError(
      "provider_error",
      piFailure(
        answer?.role === "assistant" ? answer.errorMessage : undefined,
        connection,
      ),
      502,
    );
}

// Retries of a model call that failed on the way, from pi coding agent's
// auto-retry (pi-mono packages/coding-agent/src/core/agent-session.ts, MIT).
const maxRetries = 3;
const retryDelayMs = 2000;
const transientFailure =
  /overloaded|provider.?returned.?error|rate.?limit|too many requests|429|500|502|503|504|service.?unavailable|server.?error|internal.?error|network.?error|connection.?error|connection.?refused|connection.?lost|websocket.?closed|websocket.?error|other side closed|fetch failed|upstream.?connect|reset before headers|socket hang up|ended without|stream ended before message_stop|http2 request did not get a response|timed? out|timeout|terminated|retry delay/i;
// An exhausted usage limit or quota stays failed until the account's reset.
const accountLimit = /usage.?limit|insufficient.?quota|quota.?exceeded/i;

/** Whether the last model call failed in a way that another call may get past. */
function retryable(agent: Agent) {
  const answer = agent.state.messages.at(-1);
  return (
    answer?.role === "assistant" &&
    answer.stopReason === "error" &&
    !!answer.errorMessage &&
    transientFailure.test(answer.errorMessage) &&
    !accountLimit.test(answer.errorMessage)
  );
}

/** Records the model's visible reasoning and its messages between tool calls (04 3-6). */
function follow(
  agent: Agent,
  record: PiRecorder,
  onText?: (text: string) => void,
) {
  let reasoning = "";
  let reasoningId = "";
  return agent.subscribe((event) => {
    if (event.type === "message_update") {
      const e = event.assistantMessageEvent;
      if (e.type === "thinking_delta") {
        if (!reasoningId) {
          reasoningId = randomUUID();
          reasoning = "";
          record.started({ id: reasoningId, type: "reasoning", summary: [] });
        }
        reasoning += e.delta;
        record.notify(
          "item/reasoning/summaryTextDelta",
          { itemId: reasoningId, delta: e.delta },
          reasoningId,
        );
      }
      if (e.type === "text_delta" && event.message.role === "assistant")
        onText?.(
          event.message.content
            .flatMap((c) => (c.type === "text" ? [c.text] : []))
            .join(""),
        );
    }
    if (event.type !== "message_end" || event.message.role !== "assistant")
      return;
    if (reasoningId) {
      record.completed({
        id: reasoningId,
        type: "reasoning",
        summary: [reasoning],
      });
      reasoningId = "";
    }
    const message = event.message;
    if (!message.content.some((c) => c.type === "toolCall")) return;
    // A message before tool calls is commentary in the work log, and the reply starts over.
    const text = message.content
      .flatMap((c) => (c.type === "text" ? [c.text] : []))
      .join("")
      .trim();
    if (text)
      record.completed({ id: randomUUID(), type: "agentMessage", text });
    onText?.("");
  });
}

export async function piTurn(connection: PiConnection, o: PiTurnOptions) {
  o.signal.throwIfAborted();
  const level = thinkingLevel(connection, o.effort);
  const ctx: PiToolContext = {
    ...o.tools,
    signal: o.signal,
    planMode: o.planMode,
  };
  const turn: AgentTurn = { ...ctx, onAccountLimits: o.onAccountLimits };
  // Every model call of the run counts, including subagents and compaction.
  // Only the main agent's calls tell the context size.
  const used: Tokens = { inputTokens: 0, outputTokens: 0 };
  const countUsage = (counted: Agent, main = false) =>
    counted.subscribe((event) => {
      if (event.type !== "message_end" || event.message.role !== "assistant")
        return;
      const { input, output, cacheRead, cacheWrite } = event.message.usage;
      const inputTokens = input + cacheRead + cacheWrite;
      if (!inputTokens && !output) return;
      used.inputTokens += inputTokens;
      used.outputTokens += output;
      o.onUsage?.({
        ...used,
        ...(main && {
          context: {
            inputTokens,
            outputTokens: output,
            totalTokens: inputTokens + output,
            window: connection.model.contextWindow || null,
          },
        }),
      });
    });
  const toolOptions: ToolOptions = {
    readOnly: o.review ? "review" : o.planMode ? "plan" : false,
    threadId: o.threadId,
    images: connection.model.input.includes("image"),
    patches: connection.model.api === "openai-responses",
  };
  // The shared instructions already cover history and approval. Keep the
  // standalone history policy for callers supplying their own instructions.
  const instructions = o.review
    ? [reviewRubric, "Use read-only tools for files and Git commands."]
    : [
        o.instructions,
        !o.instructions.startsWith(writeWithAiInstructions) && memoryPolicy,
        "Use tools for files, search and commands. For choices call request_user_input and wait. Respect approval cards. Never work around a denial.",
        o.planMode && planModeInstructions,
      ];
  const systemPrompt =
    [...instructions, `Working directory: ${JSON.stringify(ctx.cwd)}`]
      .filter(Boolean)
      .join("\n\n") + (await projectContext(ctx.cwd));

  // A subagent works on its own task with the same tools and returns its report (04 3-6).
  const subagentInput = Type.Object({
    name: Type.String({
      minLength: 1,
      maxLength: 60,
      description: "A short name for the subagent's task",
    }),
    task: Type.String({
      minLength: 1,
      maxLength: 20000,
      description:
        "The complete task. The subagent does not see this conversation, so include every detail it needs.",
    }),
  });
  const subagentTool: AgentTool<typeof subagentInput, undefined> = {
    name: "spawn_agent",
    label: "Subagent",
    description:
      "Start a subagent that works on a self-contained task with its own context and the same tools, then returns its final report. Several calls in one response run at the same time. A subagent can't ask the user questions or start subagents.",
    parameters: subagentInput,
    executionMode: "parallel",
    execute: async (_id, input, signal) => {
      const childId = randomUUID();
      const record = ctx.record.subagent(childId, {
        name: input.name,
        status: "running",
        prompt: input.task,
      });
      const child = newAgent(
        connection,
        systemPrompt +
          "\n\nYou are a subagent. Do the task you are given and reply with a concise report of what you found or changed.",
        [
          ...codingTools(
            { ...ctx, record, signal: signal ?? o.signal },
            toolOptions,
          ),
          webFetchTool({ ...ctx, record, signal: signal ?? o.signal }),
        ],
        [],
        level,
        { ...turn, record },
      );
      const stop = () => child.abort();
      o.signal.addEventListener("abort", stop, { once: true });
      const unsubscribe = follow(child, record);
      const uncount = countUsage(child);
      try {
        await child.prompt(input.task);
        checkAnswer(child, connection);
        const result = lastText(child);
        ctx.record.subagent(childId, { status: "completed", result });
        return {
          content: [{ type: "text", text: result }],
          details: undefined,
        };
      } catch (e) {
        const result = e instanceof Error ? e.message : String(e);
        ctx.record.subagent(childId, { status: "failed", result });
        throw e;
      } finally {
        o.signal.removeEventListener("abort", stop);
        unsubscribe();
        uncount();
      }
    },
  };

  const checks = new Set<() => Promise<void>>();
  // Codex's reviewer has no approvals, web search, plan or subagents.
  const builtIn: AgentTool[] = o.review
    ? codingTools(ctx, toolOptions)
    : [
        questionTool(o.ask),
        ...(o.readAttachment ? [attachmentTool(o.readAttachment, checks)] : []),
        ...codingTools(ctx, toolOptions),
        webFetchTool(ctx),
        todoTool(ctx),
        subagentTool,
      ];
  const extra = o.review ? [] : (o.extraTools?.(ctx) ?? []);
  // A ChatGPT plan request also carries the hosted web_search.
  const hosted = connection.chatGPTPlan && !o.review ? 1 : 0;
  // Only whole prior runs enter durable compaction. Live messages (the
  // expanded current request, attachments, steering and tool exchanges) stay
  // outside it, so a later turn cannot inherit stale external instructions.
  const runs = o.review ? [] : o.history;
  const prior = priorMessages(runs, connection, o.planFor);
  const covered = o.review ? [] : [...(o.coveredHistory ?? [])];
  const query = o.query ?? o.prompt;
  const window = connection.model.contextWindow || fallbackContextWindow;
  const limitTokens = inputLimit(window);
  const priorCosts = [0];
  for (const m of prior.messages)
    priorCosts.push((priorCosts.at(-1) ?? 0) + messageTokens(m));
  let cut = 0;
  let summary = o.summary;
  // Reuse quotations only within this turn and for this exact covered
  // prefix. A smaller budget always forces selection from the originals.
  let grounded: { cut: number; message: Message; tokens: number } | undefined;
  const suffixCost = (from: number) =>
    (priorCosts.at(-1) ?? 0) - (priorCosts[prior.starts[from] ?? 0] ?? 0);
  const fitInput = (
    live: AgentMessage[],
    visible: Tool[],
    margin = 0,
    pressure = false,
  ) => {
    const available =
      limitTokens - margin - instructionTokens(systemPrompt, visible);
    const userTokens = live.reduce(
      (n, m) => (m.role === "user" ? n + messageTokens(m) : n),
      0,
    );
    if (available < userTokens) throw tooLarge();
    const spare = available - userTokens;
    const needsSummary = covered.length > 0 || (pressure && cut < runs.length);
    const historyShare =
      runs.length || covered.length ? Math.min(4200, Math.floor(spare / 3)) : 0;
    const reserve = needsSummary
      ? Math.max(minimumGroundedTokens, historyShare)
      : historyShare;
    if (reserve > spare) throw tooLarge();
    const references = o.review
      ? []
      : referenceMessages(
          o.sideHistory,
          o.importedHistory,
          Math.floor((spare - reserve) * (live.length > 1 ? 0.5 : 1)),
          query,
        );
    const afterRefs =
      available - references.reduce((n, m) => n + messageTokens(m), 0);
    const frame = margin ? 32 : 0;
    const fitted = fitLive(live, afterRefs - reserve, query, frame);
    const room =
      afterRefs - fitted.reduce((n, m) => n + messageTokens(m) + frame, 0);
    // Plan the whole-run cut before discovery commits a page or compaction
    // starts a model call. Only the space after the retained suffix is free.
    let nextCut = cut;
    if (
      cut < runs.length &&
      (pressure || suffixCost(cut) + (covered.length ? reserve : 0) > room)
    ) {
      const keptBudget = Math.min(
        DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
        Math.floor(room * 0.4),
        room - minimumGroundedTokens,
      );
      do {
        nextCut++;
      } while (nextCut < runs.length && suffixCost(nextCut) > keptBudget);
    }
    const summaryRoom = Math.min(16000, room - suffixCost(nextCut));
    if (
      (covered.length || nextCut > cut) &&
      (summaryRoom < minimumGroundedTokens ||
        (margin && historyShare < minimumGroundedTokens))
    )
      throw tooLarge();
    // In a tight window, prove a real excerpt and its identifiers fit
    // before starting compaction. Avoid a second history scan when we have
    // ample space or can reuse an already grounded selection.
    if (
      summaryRoom < minimumGroundedTokens + 1024 &&
      (nextCut > cut ||
        (covered.length && (!grounded || grounded.tokens > summaryRoom)))
    )
      groundedSummary(
        undefined,
        [...covered, ...runs.slice(cut, nextCut)],
        query,
        summaryRoom,
        o.planFor,
      );
    return { references, fitted, nextCut, summaryRoom };
  };
  const search = discoverTools(
    extra,
    connection.model.provider,
    builtIn.length + hosted,
    // Only the initial inline decision counts the original images.
    () =>
      fitInput(
        [
          {
            role: "user",
            content: [{ type: "text", text: o.prompt }, ...o.images],
            timestamp: 0,
          },
        ],
        [...builtIn, ...extra],
        512,
      ),
  );
  const tools: AgentTool[] = [
    ...builtIn,
    ...(search ? [search.tool] : []),
    ...extra,
  ];
  const compact = async (live: AgentMessage[]) => {
    const measured = estimateContextTokens(live);
    const pressure = measured.usageTokens > 0 && measured.tokens > limitTokens;
    const { references, fitted, nextCut, summaryRoom } = search
      ? search.fit(live, (batch, margin) =>
          fitInput(batch, search.offered(tools), margin, pressure),
        )
      : fitInput(live, tools, 0, pressure);
    if (nextCut > cut) {
      const newlyCovered = runs.slice(cut, nextCut);
      cut = nextCut;
      covered.push(...newlyCovered);
      const id = randomUUID();
      ctx.record.started({ id, type: "contextCompaction" });
      summary = await summarize(
        connection,
        covered,
        o.signal,
        query,
        o.planFor,
        countUsage,
        o.beforeSend,
      );
      o.onCompacted?.(summary, newlyCovered.at(-1)?.id ?? null);
      ctx.record.completed({ id, type: "contextCompaction" });
    }
    if (
      covered.length &&
      (grounded?.cut !== cut || grounded.tokens > summaryRoom)
    ) {
      const message = groundedSummary(
        summary,
        covered,
        query,
        summaryRoom,
        o.planFor,
      );
      if (message) grounded = { cut, message, tokens: messageTokens(message) };
    }
    return [
      ...references,
      ...(grounded ? [grounded.message] : []),
      ...prior.messages.slice(prior.starts[cut]),
      ...fitted,
    ];
  };
  const agent = newAgent(
    connection,
    systemPrompt,
    tools,
    [],
    level,
    // Codex's reviewer runs without web search.
    o.review
      ? { permission: turn.permission, onAccountLimits: turn.onAccountLimits }
      : {
          ...turn,
          threadId: o.threadId,
          // Discovery already keeps a stable load order across tool calls.
          extraCount: search ? 0 : extra.length,
        },
    // Attach each original only to the model request that first consumes it.
    // Later tool continuations retain the text and answers without replaying bytes.
    async (messages) => {
      const prepare = async (batch: typeof messages) => {
        const result = await compact(batch);
        await o.beforeSend?.();
        o.signal.throwIfAborted();
        return result;
      };
      if (!messages.some((m) => m.role === "toolResult"))
        return prepare(messages);
      // A separate question may have held this batch after the read finished.
      for (const verify of checks) await verify();
      checks.clear();
      const lastAssistant = messages.findLastIndex(
        (m) => m.role === "assistant",
      );
      return prepare(
        messages.map((m, i) => {
          if (i >= lastAssistant) return m;
          if (m.role === "toolResult")
            return {
              ...m,
              content: m.content.filter((c) => c.type !== "image"),
            };
          if (m.role === "user" && Array.isArray(m.content))
            return {
              ...m,
              content: m.content.filter((c) => c.type !== "image"),
            };
          return m;
        }),
      );
    },
    search,
  );
  const abort = () => agent.abort();
  o.signal.addEventListener("abort", abort, { once: true });
  // The reviewer's JSON shows only once it is formatted.
  const unsubscribe = follow(
    agent,
    ctx.record,
    o.review ? undefined : o.onText,
  );
  const uncount = countUsage(agent, true);
  // Additional instructions reach the model after the current tools finish (04 3-9).
  const steering = new Map<AgentMessage, string>();
  let accepting = true;
  o.onSteer?.((promptId, text) => {
    if (!accepting || !agent.state.isStreaming) return false;
    const message: AgentMessage = {
      role: "user",
      content: text,
      timestamp: Date.now(),
    };
    steering.set(message, promptId);
    agent.steer(message);
    return true;
  });
  const unsteer = agent.subscribe((event) => {
    if (event.type === "agent_end") accepting = false;
    if (event.type !== "message_start") return;
    const promptId = steering.get(event.message);
    if (promptId) o.steered?.(promptId);
  });
  try {
    await agent.prompt(o.prompt, o.images);
    // A dropped connection or an overloaded server is tried again, as pi coding
    // agent does, and the work log tells the retry from the final failure (04 3-6).
    const retryId = randomUUID();
    for (
      let attempt = 1;
      attempt <= maxRetries && retryable(agent);
      attempt++
    ) {
      ctx.record.notify(
        "error",
        {
          error: { message: `Reconnecting… ${attempt}/${maxRetries}` },
          willRetry: true,
        },
        retryId,
      );
      agent.state.messages = agent.state.messages.slice(0, -1);
      await delay(retryDelayMs * 2 ** (attempt - 1), undefined, {
        signal: o.signal,
      });
      await agent.continue();
    }
    accepting = false;
    o.signal.throwIfAborted();
    checkAnswer(agent, connection);
    const answer = lastText(agent);
    if (o.review) return { answer: renderReview(answer) };
    const plan = o.planMode ? proposedPlan.exec(answer)?.[1] : undefined;
    if (!plan) return { answer };
    const id = randomUUID();
    ctx.record.started({ id, type: "plan", text: "" });
    ctx.record.completed({ id, type: "plan", text: plan });
    return { answer: answer.replace(proposedPlan, "").trim() || plan, plan };
  } finally {
    accepting = false;
    o.signal.removeEventListener("abort", abort);
    unsubscribe();
    uncount();
    unsteer();
  }
}
