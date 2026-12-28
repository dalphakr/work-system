import { isDeepStrictEqual } from "node:util";
import type {
  localRunJournal,
  RunLogItem,
  RunResolution,
} from "@work-system/protocol/agent-runs";
import {
  approvalScope,
  subagentItemId,
} from "@work-system/protocol/agent-runs";
import {
  isRowToolName,
  publicRunResolution,
  publicRunRowItem,
} from "@work-system/protocol/run-row-tools";
import { isTrackedTool } from "@work-system/protocol/tracked-tools";
import { z } from "zod";
import { claudeApprovalMethod } from "./claude-requests.ts";
import type { Fields } from "./codex.ts";
import { itemFiles, turnFiles } from "./run-diff.ts";

export const newSessionNoticeMethod = "workSystem/session/started";
// 04 8-11: the context composition recorded when the run starts.
export const contextAssembledMethod = "workSystem/context/assembled";
export const newSessionNoticeMessage = "Started a new session from the thread.";

export const eventSchema = z.object({
  seq: z.number().int(),
  kind: z.enum(["notification", "request", "response", "resolved", "expired"]),
  method: z.string(),
  nativeThreadId: z.string().nullable(),
  nativeTurnId: z.string().nullable(),
  nativeRequestId: z.union([z.string(), z.number()]).nullable(),
  itemId: z.string().nullable(),
  parentItemId: z.string().optional(),
  subagentRecord: z.enum(["control", "summary"]).optional(),
  createdAt: z.string(),
  generatedAttachmentId: z.uuid().optional(),
  payload: z.record(z.string(), z.unknown()),
});
export type RunEvent = z.infer<typeof eventSchema> & {
  // Supplied only to this projection, never part of the persisted event.
  registered?: ReadonlySet<string>;
};
type Row = {
  entry: RunLogItem;
  cursor: number;
  resolution: RunResolution | null;
  /** Filled only by an explicit owner-authorized local journal read. */
  contextReceipt?: z.output<
    typeof localRunJournal
  >["items"][number]["contextReceipt"];
  contextText?: string;
};
const obj = (v: unknown): Fields =>
  z.record(z.string(), z.unknown()).safeParse(v).data ?? {};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const json = (v: unknown) => z.json().parse(v === undefined ? null : v);
const text = (v: unknown) =>
  typeof v === "string" ? v : (JSON.stringify(v) ?? "");
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
function webSearchDetail(item: Fields) {
  const action = obj(item.action);
  const pages: { url: string; title?: string }[] = [];
  // Standalone search results are opaque JSON. Index only their public link fields.
  for (const result of Array.isArray(item.results) ? item.results : []) {
    const { url, title } = obj(result);
    if (typeof url === "string" && url.length)
      pages.push({ url, ...(typeof title === "string" && title && { title }) });
  }
  let query = str(item.query);
  let openedPage: (typeof pages)[number] | undefined;
  if (action.type === "search") {
    // For multi-query searches item.query is a shortened display label.
    const queries = strings(action.queries).filter(Boolean);
    const single = str(action.query);
    if (single && !queries.includes(single)) queries.unshift(single);
    query = queries.join("\n") || query;
  } else if (action.type === "openPage" || action.type === "findInPage") {
    query = action.type === "findInPage" ? str(action.pattern) : "";
    const url = str(action.url);
    if (url)
      openedPage = pages.find((page) => page.url === url && page.title) ?? {
        url,
      };
  }
  return {
    ...(query && { query }),
    ...(openedPage && { openedPages: [openedPage] }),
    ...(pages.length > 0 && { sources: pages }),
  };
}

function choices(kind: string, raw: unknown) {
  const values: unknown[] = Array.isArray(raw) ? raw : [];
  const list = kind === "permissions" ? ["allow", "deny"] : values;
  return list.map((v, i) => ({
    id: typeof v === "string" ? v : `choice-${i}`,
    // A Claude Code rule suggestion carries its own label (04 5-11).
    label:
      typeof v === "string"
        ? v
        : str(obj(obj(v).permissionRule).label) || text(v),
    value: json(v),
  }));
}
function request(
  e: RunEvent,
  base: Omit<RunLogItem, "kind" | "detail">,
): RunLogItem {
  const p = e.payload,
    params = obj(p.params),
    k = str(p.kind);
  const kind =
    k === "dynamic_tool"
      ? "tool"
      : k === "elicitation"
        ? "mcp_input"
        : k === "legacy_approval"
          ? "command"
          : z
              .enum([
                "tool",
                "permissions",
                "question",
                "command",
                "file_change",
                "unknown",
              ])
              .catch("unknown")
              .parse(k);
  return {
    ...base,
    kind: "request",
    detail: {},
    request: {
      id: str(p.key),
      kind,
      params: json(params),
      reason: str(params.reason) || null,
      permissions: json(params.permissions),
      // A Work System card offers its approval scopes as choices (04 9-5), and its answer names the scope.
      // A plugin tool's card also offers the thread scope (04 15-2).
      scopes:
        kind === "permissions"
          ? ["turn", "session"]
          : base.method === "workSystem/action/requestApproval"
            ? strings(p.choices).filter(
                (choice) =>
                  approvalScope.safeParse(choice).success ||
                  choice === "thread",
              )
            : [],
      choices: choices(kind, p.choices),
      blocking: p.blocking !== false,
      secret:
        Array.isArray(params.questions) &&
        params.questions.some((q) => obj(q).isSecret === true),
    },
  };
}
export class RunLog {
  private readonly cwd?: string;
  /** The run's Context was assembled on this device without the server (04 13-5). */
  private readonly offline: boolean;
  constructor(cwd?: string, offline = false) {
    this.cwd = cwd;
    this.offline = offline;
  }
  readonly rows: Row[] = [];
  private byItem = new Map<string, Row>();
  private byRequest = new Map<string, Row>();
  // The harness item that carried the assembled context joins its entry.
  private composition?: { itemId?: string | null };
  apply(e: RunEvent): Row | undefined {
    if (e.subagentRecord === "control") return;
    const p = e.payload,
      m = e.method,
      i = obj(p.item),
      type = str(i.type);
    const rpcKey = JSON.stringify(e.nativeRequestId);
    if (
      e.kind === "response" ||
      e.kind === "resolved" ||
      e.kind === "expired"
    ) {
      const row = this.byRequest.get(rpcKey);
      if (row?.entry.kind !== "request" || row.resolution?.status !== "pending")
        return;
      const req = row.entry.request;
      if (e.kind === "response") {
        const r = obj(p.result),
          v = r.decision ?? r.action;
        const granted = obj(r.permissions);
        const permission = req.kind === "permissions";
        // A Work System card answers allow with the scope the member chose
        // (04 9-5). A plugin tool's card names the thread scope (04 15-2).
        const workSystem =
          row.entry.method === "workSystem/action/requestApproval";
        const scoped =
          workSystem &&
          v === "allow" &&
          (r.scope === "thread" ||
            !req.choices.some((c) => c.value === "allow"));
        const choiceValue = permission
          ? Object.keys(granted).length
            ? "allow"
            : "deny"
          : scoped
            ? str(r.scope) || "call"
            : v;
        const choiceId = req.choices.find((c) =>
          isDeepStrictEqual(c.value, choiceValue),
        )?.id;
        const outcome =
          choiceValue === "cancel" || choiceValue === "abort"
            ? "canceled"
            : choiceValue === "decline" ||
                choiceValue === "deny" ||
                obj(choiceValue).denied !== undefined
              ? "denied"
              : permission ||
                  ([
                    "workSystem/action/requestApproval",
                    claudeApprovalMethod,
                  ].includes(row.entry.method) &&
                    (v === "allow" || obj(v).permissionRule !== undefined)) ||
                  req.kind === "command" ||
                  req.kind === "file_change"
                ? "allowed"
                : "answered";
        const answers = Object.fromEntries(
          Object.entries(obj(r.answers)).filter(([, v]) =>
            Array.isArray(obj(v).answers),
          ),
        );
        row.resolution = {
          status: "resolved",
          at: e.createdAt,
          responseId: str(p.responseId),
          outcome,
          ...(choiceId ? { choiceId } : {}),
          ...(permission
            ? { granted: json(granted), scope: str(r.scope) }
            : {}),
          ...(workSystem && str(r.scope) ? { scope: str(r.scope) } : {}),
          ...(Object.keys(answers).length
            ? { answer: json({ answers }) }
            : r.content && Object.keys(obj(r.content)).length
              ? { answer: json(r.content) }
              : {}),
          ...(p.feedback ? { feedback: str(p.feedback) } : {}),
        };
        row.resolution = publicRunResolution(row.entry, row.resolution);
      } else row.resolution = { status: "expired", at: e.createdAt };
      row.cursor = e.seq;
      return row;
    }
    let group: string;
    // Codex reports one compaction as a contextCompaction item and the older
    // thread/compacted notification; Claude's compact_boundary arrives as the item (04 4-16).
    const compaction = type === "contextCompaction" || m === "thread/compacted";
    if (e.kind === "request") group = "request";
    else if (e.subagentRecord === "summary") group = "subagent";
    else if (
      m === contextAssembledMethod ||
      type === "userMessage" ||
      type === "hookPrompt"
    )
      group = "context";
    else if (
      m === "workSystem/turn/steered" ||
      type === "agentMessage" ||
      m === "item/agentMessage/delta" ||
      type === "plan" ||
      m === "item/plan/delta"
    )
      group = "message";
    else if (type === "reasoning" || m.startsWith("item/reasoning/summary"))
      group = "reasoning";
    else if (type === "imageGeneration" || type === "imageView")
      group = "image";
    else if (type === "webSearch") group = "web_search";
    else if (
      type === "commandExecution" ||
      m.startsWith("item/commandExecution/")
    )
      group = "command";
    else if (
      type === "fileChange" ||
      m.startsWith("item/fileChange/") ||
      m === "turn/diff/updated"
    )
      group = "file_change";
    else if (
      ["mcpToolCall", "dynamicToolCall", "functionCallOutput"].includes(type) ||
      m === "item/mcpToolCall/progress"
    )
      group = "tool_call";
    else if (
      compaction ||
      [
        "error",
        "warning",
        "configWarning",
        "deprecationNotice",
        "guardianWarning",
        "model/rerouted",
        "turn/completed",
        "turn/started",
        // Claude Code's hook and API retry system events (04 3-18).
        "workSystem/hook",
        "workSystem/retry",
        newSessionNoticeMethod,
      ].includes(m)
    )
      group = "notice";
    else group = "unknown";
    if (m === contextAssembledMethod) this.composition ??= {};
    else if (
      type === "userMessage" &&
      this.composition &&
      (this.composition.itemId ?? e.itemId) === e.itemId
    )
      this.composition.itemId = e.itemId;
    const composed =
      m === contextAssembledMethod ||
      (type === "userMessage" && this.composition?.itemId === e.itemId);
    const key = composed
      ? "context:assembled"
      : group === "request"
        ? `rpc:${rpcKey}`
        : JSON.stringify([
            group,
            e.parentItemId,
            group === "subagent" ? null : e.nativeTurnId,
            compaction
              ? "contextCompaction"
              : (e.itemId ?? (m === "turn/diff/updated" ? m : e.seq)),
          ]);
    let row = this.byItem.get(key);
    const prior = row?.entry;
    const base = {
      seq: prior?.seq ?? this.rows.length + 1,
      revision: (prior?.revision ?? 0) + 1,
      itemId: e.itemId,
      ...(e.parentItemId && { parentItemId: e.parentItemId }),
      nativeThreadId: e.nativeThreadId,
      nativeTurnId: e.nativeTurnId,
      nativeRequestId: e.nativeRequestId,
      at: prior?.at ?? e.createdAt,
      method: prior?.method ?? m,
      ...(m === "item/completed"
        ? { finishedAt: e.createdAt, status: "completed" }
        : {}),
    };
    let entry: RunLogItem;
    if (group === "request") entry = request(e, base);
    else if (group === "subagent")
      entry = {
        ...base,
        kind: "subagent",
        itemId: subagentItemId(str(p.agentThreadId)),
        detail: {
          ...(prior?.kind === "subagent" && prior.detail),
          agentThreadId: str(p.agentThreadId),
          ...(typeof p.name === "string" && { name: p.name }),
          ...(typeof p.status === "string" && { status: p.status }),
          ...(typeof p.prompt === "string" && { prompt: p.prompt }),
          ...(typeof p.result === "string" && { result: p.result }),
          ...(typeof p.progress === "string" && {
            progress: [
              ...(prior?.kind === "subagent"
                ? (prior.detail.progress ?? [])
                : []),
              p.progress,
            ],
          }),
        },
      };
    else if (group === "context")
      entry = {
        ...base,
        kind: "context",
        // The assembled row can reach the server before its native input.
        // Its published identity (including a null ID) must survive revisions.
        itemId: composed && prior ? prior.itemId : e.itemId,
        detail: {
          ...(m === contextAssembledMethod
            ? {
                characters: Number(p.characters) || 0,
                eventCount: Number(p.eventCount) || 0,
                coveredAt: typeof p.coveredAt === "string" ? p.coveredAt : null,
                threadIds: [],
                omitted: [],
              }
            : composed && prior?.kind === "context"
              ? prior.detail
              : {
                  characters: Array.from(text(i.content ?? i.fragments)).length,
                  eventCount: 1,
                  threadIds: [],
                  omitted: [],
                }),
          ...(this.offline && { offline: true }),
        },
      };
    else if (group === "message" || group === "reasoning") {
      const before = prior?.kind === group ? prior.detail.text : "";
      const value =
        type === "reasoning"
          ? strings(i.summary).join("\n")
          : m === "workSystem/turn/steered"
            ? str(p.text)
            : str(i.text);
      entry = {
        ...base,
        kind: group,
        detail: { text: value || before + str(p.delta) },
      };
    } else if (group === "image") {
      entry = {
        ...base,
        kind: "image",
        detail: {
          kind: type === "imageGeneration" ? "generation" : "view",
          ...(e.generatedAttachmentId && {
            attachmentId: e.generatedAttachmentId,
          }),
        },
      };
    } else if (group === "web_search") {
      entry = { ...base, kind: "web_search", detail: webSearchDetail(i) };
    } else if (group === "command") {
      const d = prior?.kind === "command" ? prior.detail : { command: "" };
      entry = {
        ...base,
        kind: "command",
        detail: {
          ...d,
          command: str(i.command) || d.command,
          ...(typeof i.cwd === "string" ? { cwd: i.cwd } : {}),
          output:
            typeof i.aggregatedOutput === "string"
              ? i.aggregatedOutput
              : (d.output ?? "") + str(p.delta),
          ...(typeof i.exitCode === "number" ? { exitCode: i.exitCode } : {}),
          ...(typeof i.durationMs === "number"
            ? { durationMs: i.durationMs }
            : {}),
          ...(i.status ? { status: str(i.status) } : {}),
        },
      };
    } else if (group === "file_change") {
      const changed =
        m === "turn/diff/updated"
          ? turnFiles(str(p.diff), this.cwd)
          : itemFiles(i.changes ?? p.changes, this.cwd);
      entry = {
        ...base,
        // Declined and failed changes were not applied (04 3-7).
        ...(m === "item/completed" &&
          str(i.status) && { status: str(i.status) }),
        kind: "file_change",
        detail: {
          files:
            m === "turn/diff/updated" || changed.length
              ? changed
              : prior?.kind === "file_change"
                ? prior.detail.files
                : [],
        },
      };
    } else if (group === "tool_call") {
      const d =
        prior?.kind === "tool_call"
          ? prior.detail
          : { name: "Tool", status: "running" };
      const bare = str(i.tool) || str(i.name);
      // A sparse completion can repeat a bare name without its server.
      const name =
        !i.server && d.name.startsWith("mcp__") && d.name.endsWith(`__${bare}`)
          ? d.name
          : bare || d.name;
      const qualify =
        typeof i.server === "string" &&
        (isRowToolName(name) ||
          (isTrackedTool(name, undefined, e.registered) &&
            i.server !== "work_system"));
      entry = {
        ...base,
        kind: "tool_call",
        detail: {
          ...d,
          name: qualify ? `mcp__${i.server}__${name}` : name,
          status:
            str(i.status) || (m === "item/completed" ? "completed" : d.status),
          ...(i.arguments !== undefined
            ? { argumentsSummary: text(i.arguments) }
            : {}),
          ...(i.result || i.output || i.error
            ? { resultSummary: text(i.result ?? i.output ?? i.error) }
            : {}),
          ...(typeof p.message === "string"
            ? { progress: [...(d.progress ?? []), p.message] }
            : {}),
        },
      };
    } else if (compaction)
      entry = {
        ...base,
        method: "contextCompaction",
        kind: "notice",
        detail: {
          // Several compactions in one turn share the row, which shows the latest.
          text:
            m === "item/started" ? "Compacting context…" : "Context compacted",
        },
      };
    else if (group === "notice")
      entry = {
        ...base,
        kind: "notice",
        detail: {
          text:
            str(p.message) ||
            str(obj(p.error).message) ||
            str(obj(p.turn).status) ||
            m,
        },
      };
    else
      entry = {
        ...base,
        kind: "unknown",
        detail: m === "account/rateLimits/updated" ? {} : json(p),
      };
    entry = publicRunRowItem(entry);
    if (row) {
      row.entry = entry;
      row.cursor = e.seq;
    } else {
      row = {
        entry,
        cursor: e.seq,
        resolution: entry.kind === "request" ? { status: "pending" } : null,
      };
      this.rows.push(row);
      this.byItem.set(key, row);
    }
    if (entry.kind === "request") this.byRequest.set(rpcKey, row);
    return row;
  }
}
