import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Codex, Fields, RpcId } from "./codex.ts";
import { codexApproval, type Decision } from "./codex-approval.ts";
import { requestCard } from "./codex-requests.ts";
import { LocalError } from "./http.ts";
import type { PrivateStore, Run } from "./private-store.ts";
import { requestJournal } from "./run-privacy.ts";

export const responseInput = z.object({
  runId: z.uuid(),
  requestId: z.union([z.string(), z.number().int()]),
  responseId: z.uuid(),
  feedback: z.string().trim().min(1).max(10000).optional(),
  result: z.record(z.string(), z.unknown()),
});
export const expired = () =>
  new LocalError("request_expired", "This request is no longer pending.", 409);
type Entry = {
  id: RpcId;
  key: string;
  method: string;
  params: Fields;
  native: {
    threadId: string;
    turnId: string | null;
    itemId: string | null;
    requestId: RpcId;
  };
  card: ReturnType<typeof requestCard>;
  legacy?: ReturnType<typeof codexApproval>;
  status: "pending" | "answered" | "withdrawn";
  resolved: boolean;
  answer?: (result: Fields, feedback?: string) => void;
  responseId?: string;
  feedback?: string;
  delivery?: "sending" | "failed" | "sent";
};
export class NativeRequests {
  private readonly hiddenItems = new Set<string>();
  private readonly entries = new Map<RpcId, Entry>();
  private readonly db: PrivateStore;
  private readonly run: Run;
  private readonly rpc?: Codex;
  private readonly externalApproval: () => boolean;
  constructor(
    db: PrivateStore,
    run: Run,
    rpc: Codex | undefined,
    externalApproval: () => boolean = () => false,
  ) {
    this.externalApproval = externalApproval;
    this.db = db;
    this.run = run;
    this.rpc = rpc;
  }
  currentTurn?: string;
  display(params: Fields): Fields {
    const item = z.record(z.string(), z.unknown()).safeParse(params.item).data;
    if (
      item?.type === "functionCallOutput" &&
      (item.name === "request_user_input" ||
        this.hiddenItems.has(String(item.id)))
    )
      return {
        ...params,
        item: {
          type: item.type,
          id: item.id,
          name: item.name,
          output: "[Hidden answer]",
        },
      };
    if (
      item &&
      this.hiddenItems.has(String(item.id)) &&
      item.type === "mcpToolCall"
    )
      return { ...params, item: { ...item, result: null } };
    return params;
  }
  pending() {
    return [...this.entries.values()].filter((e) => e.status === "pending");
  }
  cards() {
    return this.pending().map((e) => ({
      requestId: e.id,
      method: e.method,
      // A device verification challenge is single-use proof material (04 5-8).
      params:
        e.params.mode === "openai/userVerification"
          ? { ...e.params, challenge: undefined }
          : e.params,
      kind: e.card.kind,
      choices: e.card.choices,
      blocking: e.card.blocking,
    }));
  }
  approvals() {
    return this.pending().flatMap((e) =>
      e.legacy
        ? [
            {
              id: e.key,
              target: e.legacy.target,
              decisions: e.legacy.decisions,
              turnScoped: e.legacy.turnScoped,
            },
          ]
        : [],
    );
  }
  state() {
    const blocking = this.pending().filter(
      (e) =>
        e.card.blocking &&
        (e.method !== "mcpServer/elicitation/request" ||
          e.params.turnId !== null),
    );
    const hasBlockingApproval = blocking.some(
      (e) => e.card.kind !== "question" && e.card.kind !== "elicitation",
    );
    this.run.state =
      hasBlockingApproval || this.externalApproval()
        ? "waiting_approval"
        : blocking.length
          ? "waiting_input"
          : "running";
    this.db.saveRun(this.run);
  }
  receive(
    method: string,
    params: Fields,
    id: RpcId,
    session: string | null,
    turn: string | undefined,
    answer?: (result: Fields, feedback?: string) => void,
  ) {
    if (
      ["account/chatgptAuthTokens/refresh", "attestation/generate"].includes(
        method,
      )
    ) {
      this.rpc?.write({
        id,
        error: { code: -32601, message: "No credential provider configured." },
      });
      return;
    }
    const threadId = params.threadId ?? params.conversationId;
    const legacy =
      method === "execCommandApproval" || method === "applyPatchApproval";
    if (
      !session ||
      threadId !== session ||
      (typeof params.turnId === "string" && turn && params.turnId !== turn) ||
      (!legacy &&
        [
          "item/commandExecution/requestApproval",
          "item/fileChange/requestApproval",
          "item/tool/requestUserInput",
          "item/permissions/requestApproval",
          "item/tool/call",
        ].includes(method) &&
        typeof params.turnId !== "string")
    ) {
      this.rpc?.write({
        id,
        error: {
          code: -32602,
          message: "Request does not belong to this run.",
        },
      });
      return;
    }
    if (this.entries.has(id)) return;
    const card = requestCard(method, params);
    const entry: Entry = {
      id,
      key: randomUUID(),
      method,
      params,
      card,
      status: "pending",
      resolved: false,
      answer,
      native: {
        threadId: session,
        turnId:
          typeof params.turnId === "string"
            ? params.turnId
            : params.turnId === null
              ? null
              : (turn ?? null),
        itemId:
          typeof params.itemId === "string"
            ? params.itemId
            : typeof params.callId === "string"
              ? params.callId
              : null,
        requestId: id,
      },
    };
    if (["command", "file_change", "permissions"].includes(card.kind)) {
      try {
        entry.legacy = codexApproval(method, params);
      } catch {
        /* An older card may not represent the offered choices. */
      }
    }
    this.entries.set(id, entry);
    this.db.transaction(() => {
      this.db.events.append(
        this.run,
        "request",
        method,
        {
          key: entry.key,
          params: requestJournal(method, params),
          kind: card.kind,
          choices: card.choices,
          blocking: card.blocking,
        },
        entry.native,
      );
      this.state();
    });
    // This app-server starts with no client-side dynamic tools. Work System tools
    // are registered on its scoped MCP server instead.
    if (method === "item/tool/call")
      this.respond(id, {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: "This session did not register the requested dynamic tool.",
          },
        ],
      });
  }
  respond(
    id: RpcId,
    result: Fields,
    responseId: string = randomUUID(),
    feedback?: string,
  ) {
    const e = this.entries.get(id);
    if (e?.responseId === responseId) return;
    if (
      e?.status !== "pending" ||
      (this.currentTurn &&
        e.native.turnId &&
        e.native.turnId !== this.currentTurn)
    )
      throw expired();
    if (
      [...this.entries.values()].some(
        (entry) => entry.responseId === responseId,
      )
    )
      throw expired();
    const reply = e.card.respond(result);
    this.db.transaction(() => {
      this.db.events.append(
        this.run,
        "response",
        e.method,
        {
          key: e.key,
          responseId,
          result: reply.log,
          ...(feedback ? { feedback } : {}),
        },
        e.native,
      );
      e.status = "answered";
      e.responseId = responseId;
      e.feedback = feedback;
      this.state();
    });
    if (
      e.native.itemId &&
      (e.card.kind === "elicitation" ||
        (e.card.kind === "question" &&
          Array.isArray(e.params.questions) &&
          e.params.questions.some((q) => q?.isSecret === true)))
    )
      this.hiddenItems.add(e.native.itemId);
    if (e.answer && "result" in reply) {
      e.answer(reply.result, feedback);
      this.resolved(id);
      return;
    }
    this.rpc?.write(
      "result" in reply
        ? { id, result: reply.result }
        : { id, error: reply.error },
    );
  }
  async ask(questions: Fields[], signal: AbortSignal) {
    return (
      await this.request("item/tool/requestUserInput", { questions }, signal)
    ).result;
  }
  /** A request from the Work System harness, answered with the same card as Codex's (04 5-3, 5-7). */
  async request(method: string, params: Fields, signal: AbortSignal) {
    signal.throwIfAborted();
    const id = randomUUID();
    const turnId = this.run.id;
    const threadId = this.run.threadId;
    let abort = () => {};
    try {
      return await new Promise<{ result: Fields; feedback?: string }>(
        (resolve, reject) => {
          abort = () => reject(expired());
          signal.addEventListener("abort", abort, { once: true });
          this.receive(
            method,
            { ...params, threadId, turnId },
            id,
            threadId,
            turnId,
            (result, feedback) => resolve({ result, feedback }),
          );
        },
      );
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  async sendFeedback(responseId: string) {
    const e = [...this.entries.values()].find(
      (entry) => entry.responseId === responseId,
    );
    // The Work System harness received the feedback with the decision.
    if (e?.answer && e.feedback) return { ok: true, feedback: "sent" };
    if (
      !this.rpc ||
      !e?.feedback ||
      !e.native.turnId ||
      e.native.turnId !== this.currentTurn
    )
      throw expired();
    if (e.delivery === "sent") return { ok: true, feedback: "sent" };
    if (e.delivery === "sending") return { ok: true, feedback: "sending" };
    e.delivery = "sending";
    try {
      await this.rpc.rpc("turn/steer", {
        threadId: e.native.threadId,
        expectedTurnId: e.native.turnId,
        input: [{ type: "text", text: e.feedback, text_elements: [] }],
      });
      e.delivery = "sent";
    } catch {
      e.delivery = "failed";
    }
    return { ok: true, feedback: e.delivery };
  }
  compatibility(key: string, decision: Decision) {
    const e = this.pending().find((e) => e.key === key);
    if (!e?.legacy) return false;
    if (!e.legacy.decisions.includes(decision))
      throw new LocalError(
        "invalid_decision",
        "This decision is not available.",
        400,
      );
    this.respond(e.id, e.legacy.response(decision));
    return true;
  }
  resolved(id: RpcId) {
    const e = this.entries.get(id);
    if (!e || e.resolved) return;
    e.resolved = true;
    if (e.status === "pending") e.status = "withdrawn";
    this.db.transaction(() => {
      this.db.events.append(
        this.run,
        "resolved",
        "serverRequest/resolved",
        { key: e.key, status: e.status },
        e.native,
      );
      this.state();
    });
  }
}
