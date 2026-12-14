import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { subagentItemId } from "@work-system/protocol/agent-runs";
import { isWorkspaceRowTool } from "@work-system/protocol/run-row-tools";
import { z } from "zod";
import type { NativeChange } from "./claude-file-changes.ts";
import type { Fields } from "./codex.ts";
import { requestCard } from "./codex-requests.ts";
import { LocalError } from "./http.ts";
import { expired, type responseInput } from "./native-requests.ts";
import type { PrivateStore, PrivateThread, Run } from "./private-store.ts";

export const claudeApprovalMethod = "claude/canUseTool";
const choices = ["allow", "deny"] as const;
const decisionInput = z.strictObject({ decision: z.unknown() });
const answersInput = z.strictObject({
  answers: z.record(
    z.string(),
    z.strictObject({ answers: z.array(z.string()).min(1) }),
  ),
});
// AskUserQuestion's input as Claude Code 2.1.330 sends it.
const askedQuestions = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1),
        header: z.string().optional(),
        options: z
          .array(
            z.object({ label: z.string(), description: z.string().optional() }),
          )
          .optional(),
        multiSelect: z.boolean().optional(),
      }),
    )
    .min(1),
});
/** allow, deny, or one of the permission rules Claude Code suggested (04 5-11). */
type Decision = (typeof choices)[number] | Fields;
export type ClaudeAnswer = (
  allow: boolean,
  message?: string,
  updatedInput?: Fields,
  updatedPermissions?: Fields[],
) => void;
export type ClaudePermission = {
  id: string;
  tool: string;
  input: Fields;
  toolUseId?: string;
  /** The tool use ID of the subagent whose tool call this is. */
  parent?: string;
  reason?: string;
  /** permission_suggestions as Claude Code sent them. */
  suggestions?: Fields[];
  /** suppress_always_allow_rule: the card offers no rule kept in a settings file. */
  suppressAlwaysAllow?: boolean;
};
/** An MCP server's request for input that Claude Code forwards as elicitation (04 5-8, 5-11). */
export type ClaudeElicitation = {
  id: string;
  serverName: string;
  message: string;
  mode: "form" | "url";
  url?: string;
  elicitationId?: string;
  requestedSchema?: Fields;
};
type Suggestion = { value: Fields; update: Fields };
type Entry = {
  key: string;
  target: string;
  kind: "command" | "file_change" | "question" | "tool" | "elicitation";
  params: Fields;
  input: Fields;
  itemId: string | null;
  parent?: string;
  answer: ClaudeAnswer;
  /** The elicitation answer, {action, content?}. */
  reply?: (response: Fields) => void;
  suggestions: Suggestion[];
  decision?: Decision;
  /** Claude Code withdrew the request with control_cancel_request. */
  withdrawn?: boolean;
  responseId?: string;
  answers?: string;
};

const invalidChoice = () =>
  new LocalError(
    "invalid_response",
    "This response is not offered by the harness.",
    400,
  );

/** A question card is answered, not allowed or denied, and an MCP input card is accepted, declined or canceled. */
const approvalChoices = (e: Entry): Decision[] => [
  ...choices,
  ...e.suggestions.map((s) => s.value),
];
const offeredChoices = (e: Entry): unknown[] =>
  e.kind === "question"
    ? []
    : e.kind === "elicitation"
      ? ["accept", "decline", "cancel"]
      : approvalChoices(e);

// The scope each settings destination gives a rule (04 5-11).
const scopes: Record<string, string> = {
  session: "for this session",
  cliArg: "for this session",
  localSettings: "in this project on this device",
  projectSettings: "in this project for everyone",
  userSettings: "in all your projects",
};
const lasting = ["localSettings", "projectSettings", "userSettings"];
const modes: Record<string, string> = {
  acceptEdits: "Allow file edits",
  bypassPermissions: "Allow every tool",
  default: "Ask before tools run",
  plan: "Switch to Plan mode",
};
const rule = z.object({
  toolName: z.string().min(1),
  ruleContent: z.string().optional(),
});
const suggestion = z.discriminatedUnion("type", [
  z.object({
    type: z.enum(["addRules", "replaceRules"]),
    rules: z.array(rule).min(1),
    behavior: z.literal("allow"),
    destination: z.string(),
  }),
  z.object({
    type: z.literal("setMode"),
    mode: z.string(),
    destination: z.string(),
  }),
  z.object({
    type: z.literal("addDirectories"),
    directories: z.array(z.string().min(1)).min(1),
    destination: z.string(),
  }),
]);

/** What a suggestion grants and where it is kept, or nothing when the card can't say (04 5-11). */
function suggestionLabel(raw: Fields) {
  const s = suggestion.safeParse(raw).data;
  const scope = s && scopes[s.destination];
  if (!s || !scope) return undefined;
  if (s.type === "setMode") {
    const mode = modes[s.mode];
    return mode && `${mode} ${scope}`;
  }
  if (s.type === "addDirectories")
    return `Allow access to ${s.directories.join(", ")} ${scope}`;
  const rules = s.rules.map((r) =>
    r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName,
  );
  return `Always allow ${rules.join(", ")} ${scope}`;
}

/** The suggestions a card offers as choices, each answered with its own updatedPermissions (04 5-11). */
function offeredSuggestions(request: ClaudePermission): Suggestion[] {
  return (request.suggestions ?? []).flatMap((update, index) => {
    const label = suggestionLabel(update);
    const destination = update.destination;
    if (
      !label ||
      (request.suppressAlwaysAllow &&
        typeof destination === "string" &&
        lasting.includes(destination))
    )
      return [];
    return [{ value: { permissionRule: { index, label } }, update }];
  });
}

/** The plan Claude Code asks to start with ExitPlanMode (04 5-11). */
const proposedPlan = (request: ClaudePermission) =>
  request.tool === "ExitPlanMode" && typeof request.input.plan === "string"
    ? request.input.plan
    : undefined;

function card(
  request: ClaudePermission,
  cwd: string,
  planVersion: number,
  changes?: NativeChange[],
) {
  const reason = request.reason ?? request.input.description;
  // Review plan: Start implementation allows, Continue planning denies with the feedback (04 5-10, 5-11).
  const plan = proposedPlan(request);
  if (plan !== undefined)
    return {
      kind: "tool" as const,
      params: {
        serverName: "Claude Code",
        tool: request.tool,
        plan,
        version: planVersion,
      },
    };
  // AskUserQuestion opens the 5-7 question card, keyed by question text like Claude's answers (04 4-17).
  const asked = askedQuestions.safeParse(request.input).data?.questions;
  if (
    request.tool === "AskUserQuestion" &&
    asked &&
    new Set(asked.map((q) => q.question)).size === asked.length
  )
    return {
      kind: "question" as const,
      params: {
        questions: asked.map((q) => ({
          id: q.question,
          header: q.header ?? "",
          question: q.question,
          options: q.options?.length
            ? q.options.map((o) => ({
                label: o.label,
                description: o.description ?? "",
              }))
            : null,
          multiSelect: q.multiSelect === true,
          // Claude Code always lets the person type their own answer.
          isOther: true,
          isSecret: false,
        })),
      },
    };
  // The file card reads its diff from the fileChange item with the same turn and item ID (04 3-7).
  if (changes && request.toolUseId)
    return {
      kind: "file_change" as const,
      params: { ...(typeof reason === "string" && { reason }) },
    };
  if (request.tool === "Bash" && typeof request.input.command === "string")
    return {
      kind: "command" as const,
      params: {
        command: request.input.command,
        cwd,
        ...(typeof reason === "string" && { reason }),
      },
    };
  return {
    kind: "tool" as const,
    params: {
      serverName: "Claude Code",
      tool: request.tool,
      ...(!isWorkspaceRowTool(request.tool) && {
        argumentsSummary: JSON.stringify(request.input, null, 2),
        ...(request.reason && { reason: request.reason }),
      }),
    },
  };
}

/** Claude Code can_use_tool requests, journaled like Codex requests so every run view renders their cards. */
export class ClaudeRequests {
  private readonly entries = new Map<string, Entry>();
  private readonly store: PrivateStore;
  private readonly thread: PrivateThread;
  private readonly run: Run;
  private readonly changed: () => void;
  private closed = false;
  // Each ExitPlanMode of this run is the next version of its plan.
  private plans = 0;
  constructor(
    store: PrivateStore,
    thread: PrivateThread,
    run: Run,
    changed: () => void,
  ) {
    this.store = store;
    this.thread = thread;
    this.run = run;
    this.changed = changed;
  }
  private pending() {
    return [...this.entries].filter(([, e]) => !e.decision && !e.withdrawn);
  }
  private append(
    id: string,
    e: Entry,
    kind: "request" | "response",
    payload: Fields,
  ) {
    this.store.events.append(
      this.run,
      kind,
      claudeApprovalMethod,
      { key: e.key, ...payload },
      {
        threadId: this.thread.sessionId,
        turnId: this.turnId(),
        itemId: e.itemId,
        requestId: id,
      },
    );
  }
  /** Claude Code has no turn ID, so one run's cards and file items share the run ID. */
  turnId() {
    return this.run.id;
  }
  /** The work-log item of a file card, in Codex's fileChange shape. */
  private fileItem(
    e: Entry,
    method: "item/started" | "item/completed",
    status: "inProgress" | "declined",
    changes: NativeChange[],
  ) {
    // A subagent's file item stays in its thread, where its completion arrives (04 3-6).
    this.store.events.append(
      this.run,
      "notification",
      method,
      { item: { id: e.itemId, type: "fileChange", status, changes } },
      {
        threadId: e.parent ?? this.thread.sessionId,
        ...(e.parent && { parentItemId: subagentItemId(e.parent) }),
        turnId: this.turnId(),
        itemId: e.itemId,
      },
    );
  }
  receive(
    request: ClaudePermission,
    answer: ClaudeAnswer,
    changes?: NativeChange[],
  ) {
    if (this.closed || this.entries.has(request.id)) return;
    if (proposedPlan(request) !== undefined) this.plans += 1;
    const offered = card(request, this.thread.cwd, this.plans, changes);
    const e: Entry = {
      key: randomUUID(),
      target: isWorkspaceRowTool(request.tool)
        ? request.tool
        : `${request.tool}\n${JSON.stringify(request.input)}`,
      ...offered,
      input: request.input,
      itemId: request.toolUseId ?? null,
      parent: request.parent,
      answer,
      // A plan or question card has its own answers.
      suggestions:
        offered.kind === "question" || proposedPlan(request) !== undefined
          ? []
          : offeredSuggestions(request),
    };
    this.entries.set(request.id, e);
    this.store.transaction(() => {
      if (e.kind === "file_change" && changes)
        this.fileItem(e, "item/started", "inProgress", changes);
      this.append(request.id, e, "request", {
        params: e.params,
        kind: e.kind,
        choices: offeredChoices(e),
        blocking: true,
      });
      this.changed();
    });
  }
  /** An MCP input card in the 5-8 shape Codex's elicitation uses (04 5-11). */
  receiveInput(request: ClaudeElicitation, reply: (response: Fields) => void) {
    if (this.closed || this.entries.has(request.id)) return;
    const e: Entry = {
      key: randomUUID(),
      target: `${request.serverName}\nelicitation`,
      kind: "elicitation",
      params: {
        serverName: request.serverName,
        message: request.message,
        mode: request.mode,
        ...(request.url && { url: request.url }),
        ...(request.elicitationId && { elicitationId: request.elicitationId }),
        ...(request.requestedSchema && {
          requestedSchema: request.requestedSchema,
        }),
      },
      input: {},
      itemId: null,
      answer: () => {},
      reply,
      suggestions: [],
    };
    this.entries.set(request.id, e);
    this.store.transaction(() => {
      this.append(request.id, e, "request", {
        params: e.params,
        kind: e.kind,
        choices: offeredChoices(e),
        blocking: true,
      });
      this.changed();
    });
  }
  /** control_cancel_request closes only the card with the same request ID (04 5-11). */
  cancel(id: string) {
    const e = this.entries.get(id);
    if (!e || e.decision !== undefined || e.withdrawn) return;
    e.withdrawn = true;
    this.store.transaction(() => {
      this.store.events.append(
        this.run,
        "resolved",
        claudeApprovalMethod,
        { key: e.key, status: "withdrawn" },
        {
          threadId: this.thread.sessionId,
          turnId: this.turnId(),
          itemId: e.itemId,
          requestId: id,
        },
      );
      this.changed();
    });
  }
  /** A pending approval keeps the run waiting for approval, and only questions and MCP input wait for input (04 4-17). */
  waiting() {
    const kinds = this.pending().map(([, e]) => e.kind);
    if (kinds.some((kind) => kind !== "question" && kind !== "elicitation"))
      return "approval";
    return kinds.length ? "input" : undefined;
  }
  cards() {
    return this.pending().map(([requestId, e]) => ({
      requestId,
      method: claudeApprovalMethod,
      params: e.params,
      kind: e.kind,
      choices: offeredChoices(e),
      blocking: true,
    }));
  }
  /** The original approval list, kept for clients that still call local.agent.approve. */
  approvals() {
    return this.pending()
      .filter(([, e]) => e.kind !== "question" && e.kind !== "elicitation")
      .map(([, e]) => ({
        id: e.key,
        target: e.target,
        decisions: ["deny", "allow"],
        turnScoped: false,
      }));
  }
  owns(requestId: unknown) {
    return typeof requestId === "string" && this.entries.has(requestId);
  }
  /** The card opened for this tool call, which decides how its outcome is recorded. */
  toolCard(itemId: string) {
    const e = [...this.entries.values()].find((x) => x.itemId === itemId);
    return e && { kind: e.kind, declined: e.decision === "deny" };
  }
  respond(r: z.infer<typeof responseInput>) {
    const id = typeof r.requestId === "string" ? r.requestId : "";
    const e = this.entries.get(id);
    if (!e || e.withdrawn || this.closed || r.runId !== this.run.id)
      throw expired();
    if (e.kind === "question") return this.answerQuestions(id, e, r);
    if (e.kind === "elicitation") return this.answerInput(id, e, r);
    const { decision: picked } = decisionInput.parse(r.result);
    const decision = approvalChoices(e).find((choice) => equal(choice, picked));
    if (decision === undefined) throw invalidChoice();
    if (e.decision) {
      if (e.responseId === r.responseId && equal(e.decision, decision))
        return { ok: true };
      throw expired();
    }
    if ([...this.entries.values()].some((x) => x.responseId === r.responseId))
      throw expired();
    this.decide(id, e, decision, r.responseId, r.feedback);
    return decision === "deny" && r.feedback
      ? { ok: true, feedback: "sent" }
      : { ok: true };
  }
  compatibility(key: string, decision: "allow" | "deny" | "session") {
    // A question needs answers, so the old approve call can't settle it.
    const found = this.pending().find(
      ([, e]) =>
        e.key === key && e.kind !== "question" && e.kind !== "elicitation",
    );
    if (!found) return false;
    if (decision === "session")
      throw new LocalError(
        "invalid_decision",
        "This decision is not available for this request.",
      );
    this.decide(found[0], found[1], decision, randomUUID());
    return true;
  }
  private decide(
    id: string,
    e: Entry,
    decision: Decision,
    responseId: string,
    feedback?: string,
  ) {
    e.decision = decision;
    e.responseId = responseId;
    this.store.transaction(() => {
      this.append(id, e, "response", {
        responseId,
        result: { decision },
        ...(feedback && { feedback }),
      });
      // A declined change is not applied, so the run's changed files leave it out.
      if (e.kind === "file_change" && decision === "deny")
        this.fileItem(e, "item/completed", "declined", []);
      this.changed();
    });
    // A suggested rule allows the call and keeps the rule where Claude Code proposed it (04 5-11).
    const update = e.suggestions.find((s) => equal(s.value, decision))?.update;
    e.answer(
      decision !== "deny",
      feedback,
      undefined,
      update ? [update] : undefined,
    );
  }
  /** The MCP input answer, checked like Codex's elicitation, then sent as {action, content?} (04 5-8, 5-11). */
  private answerInput(id: string, e: Entry, r: z.infer<typeof responseInput>) {
    const reply = requestCard("mcpServer/elicitation/request", {
      mode: e.params.mode,
      requestedSchema: e.params.requestedSchema,
    }).respond(z.record(z.string(), z.unknown()).parse(r.result));
    if (!("result" in reply)) throw invalidChoice();
    const given = JSON.stringify(reply.result);
    if (e.decision) {
      if (e.responseId === r.responseId && e.answers === given)
        return { ok: true };
      throw expired();
    }
    if ([...this.entries.values()].some((x) => x.responseId === r.responseId))
      throw expired();
    const { action, content } = reply.result;
    e.decision = "allow";
    e.responseId = r.responseId;
    e.answers = given;
    this.store.transaction(() => {
      this.append(id, e, "response", {
        responseId: r.responseId,
        result: reply.log,
      });
      this.changed();
    });
    e.reply?.({
      action,
      ...(action === "accept" && content != null && { content }),
    });
    return { ok: true };
  }
  /** Claude reads answers keyed by question text, with several choices joined by commas (04 4-17). */
  private answerQuestions(
    id: string,
    e: Entry,
    r: z.infer<typeof responseInput>,
  ) {
    const { answers } = answersInput.parse(r.result);
    const asked = askedQuestions.parse(e.input).questions;
    // A single-choice question takes one answer, and every question needs one.
    const replies = asked.flatMap((q) => {
      const value = Object.hasOwn(answers, q.question)
        ? answers[q.question]
        : undefined;
      return value && (q.multiSelect === true || value.answers.length === 1)
        ? [[q.question, value.answers.join(", ")] as const]
        : [];
    });
    if (
      Object.keys(answers).length !== asked.length ||
      replies.length !== asked.length
    )
      throw new LocalError(
        "invalid_response",
        "Answer each question with the choices it allows.",
      );
    const given = JSON.stringify(answers);
    if (e.decision) {
      if (e.responseId === r.responseId && e.answers === given)
        return { ok: true };
      throw expired();
    }
    if ([...this.entries.values()].some((x) => x.responseId === r.responseId))
      throw expired();
    e.decision = "allow";
    e.responseId = r.responseId;
    e.answers = given;
    this.store.transaction(() => {
      this.append(id, e, "response", {
        responseId: r.responseId,
        result: { answers },
      });
      this.changed();
    });
    e.answer(true, undefined, {
      ...e.input,
      answers: Object.fromEntries(replies),
    });
    return { ok: true };
  }
  close() {
    this.closed = true;
  }
}
