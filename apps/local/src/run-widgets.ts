import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  agentRunCommands,
  resultBodyUpdate,
} from "@work-system/protocol/agent-runs";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import {
  offeredTool,
  pluginCommands,
  toolCatalogProof,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";

const answerLimit = resultBodyUpdate.shape.body.maxLength ?? 100_000;
const trailingWidgets = /(?:\n\n\{% ws_widget [^\n]* \/%\})+$/;
/** The server keeps an answer up to its limit with a pointer to the device, which keeps the full text. */
export function serverAnswer(body: string, deviceName: string) {
  if (body.length <= answerLimit) return body;
  const widgets = trailingWidgets.exec(body)?.[0] ?? "";
  const notice = `\n\nThis reply was shortened. Open it on ${deviceName} to read all of it.`;
  const kept = body.slice(0, answerLimit - notice.length - widgets.length);
  // Do not leave half of a surrogate pair at the cut.
  return kept.replace(/[\uD800-\uDBFF]$/, "") + notice + widgets;
}

const snapshot = z.object({
  proof: toolCatalogProof,
  tools: z.array(offeredTool),
});
export type RunOffer = z.infer<typeof snapshot>;
type Tool = z.infer<typeof offeredTool>;
type Capture = z.output<typeof pluginCommands.createResult.input>;
const resultInput = pluginCommands.createResult.input;
type Call = (token: string, name: string, input: unknown) => Promise<unknown>;
export const modelToolName = (t: Tool) =>
  `plugin_${t.pluginName.replaceAll("-", "_")}_${t.toolName}`;

export class RunWidgets {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS run_widget_offers(run_id TEXT PRIMARY KEY,agent_id TEXT NOT NULL,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS run_widget_calls(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,call_key TEXT NOT NULL,ordinal INTEGER NOT NULL,tool TEXT NOT NULL,data TEXT NOT NULL,invalid INTEGER NOT NULL DEFAULT 0,sent INTEGER NOT NULL DEFAULT 0,UNIQUE(run_id,call_key));`);
  }
  freeze(runId: string, agentId: string, offer: RunOffer | undefined) {
    if (!offer?.tools.length) return;
    this.db
      .prepare("INSERT INTO run_widget_offers VALUES(?,?,?)")
      .run(runId, agentId, JSON.stringify(offer));
  }
  offer(runId: string) {
    const row = this.db
      .prepare("SELECT agent_id,data FROM run_widget_offers WHERE run_id=?")
      .get(runId);
    if (row)
      return {
        agentId: String(row.agent_id),
        ...snapshot.parse(JSON.parse(String(row.data))),
      };
  }
  delegation(runId: string) {
    const offer = this.offer(runId);
    if (offer)
      return {
        agentId: offer.agentId,
        catalog: offer.proof,
        tools: offer.tools.map(({ pluginId, toolName, releaseId }) => ({
          pluginId,
          releaseId,
          toolName,
        })),
      };
  }
  record(
    runId: string,
    callKey: string,
    ordinal: number,
    name: string,
    input: Record<string, unknown>,
    result: unknown,
  ) {
    const tool = this.offer(runId)?.tools.find(
      (t) => modelToolName(t) === name,
    );
    if (!tool?.resource) return;
    if (
      !this.db
        .prepare(
          `SELECT 1 FROM runs r JOIN run_delivery d ON d.run_id=r.id WHERE r.id=? AND d.retired=0 AND json_extract(r.data,'$.endedAt') IS NULL`,
        )
        .get(runId)
    )
      throw new LocalError("run_ended", "This run has ended.", 409);
    const previous = this.db
      .prepare(
        "SELECT data FROM run_widget_calls WHERE run_id=? AND call_key=?",
      )
      .get(runId, callKey);
    const saved = previous
      ? resultInput.parse(JSON.parse(String(previous.data)))
      : undefined;
    const record = resultInput.parse({
      id: saved?.id ?? postId(),
      pluginId: tool.pluginId,
      toolName: tool.toolName,
      input,
      result,
    });
    const data = canonicalJson(record);
    if (saved) {
      if (data !== previous?.data)
        throw new LocalError("conflict", "A tool call receipt changed.", 409);
    } else
      this.db
        .prepare(
          "INSERT INTO run_widget_calls(id,run_id,call_key,ordinal,tool,data) VALUES(?,?,?,?,?,?)",
        )
        .run(record.id, runId, callKey, ordinal, JSON.stringify(tool), data);
    return record;
  }
  async send(
    data: Capture,
    post: (name: string, input: unknown) => Promise<unknown>,
    closed: () => boolean,
    recheck = false,
  ) {
    const row = this.db
      .prepare("SELECT sent,invalid FROM run_widget_calls WHERE id=?")
      .get(data.id);
    if (!row || (row.sent && !recheck) || row.invalid) return;
    try {
      const ack = pluginCommands.createResult.output.parse(
        await post(pluginCommands.createResult.name, data),
      );
      if (closed()) return;
      if (ack.id !== data.id)
        throw Error("Incorrect widget result acknowledgment.");
      this.db
        .prepare("UPDATE run_widget_calls SET sent=1 WHERE id=?")
        .run(data.id);
    } catch (e) {
      if (closed()) return;
      if (!(e instanceof LocalError && e.code === "invalid_input")) throw e;
      this.db
        .prepare("UPDATE run_widget_calls SET invalid=1 WHERE id=?")
        .run(data.id);
    }
  }
  private rows(runId: string) {
    return this.db
      .prepare(
        "SELECT tool,data,invalid,sent FROM run_widget_calls WHERE run_id=? ORDER BY ordinal",
      )
      .all(runId)
      .map((row) => ({
        tool: offeredTool.parse(JSON.parse(String(row.tool))),
        data: resultInput.parse(JSON.parse(String(row.data))),
        invalid: row.invalid === 1,
        sent: row.sent === 1,
      }));
  }
  pending(runId: string, seq: number) {
    const rows = this.rows(runId).filter((row) => !row.sent && !row.invalid);
    if (!rows.length) return;
    const offer = this.offer(runId);
    if (!offer) throw Error("Missing tool catalog for this run.");
    return {
      catalog: offer.proof,
      pendingUpdateSeq: seq + 1,
      pendingResults: rows.map(({ data }) => ({
        id: data.id,
        pluginId: data.pluginId,
        toolName: data.toolName,
        payloadHash: createHash("sha256")
          .update(canonicalJson([data.input, data.result]), "utf8")
          .digest("hex"),
      })),
    };
  }
  body(runId: string, base: string) {
    const last = new Map<
      string,
      { tool: Tool; data: Capture; invalid: boolean }
    >();
    for (const row of this.rows(runId)) last.set(modelToolName(row.tool), row);
    const blocks = [];
    for (const { tool, data, invalid } of last.values()) {
      if (invalid) continue;
      const resource = tool.resource;
      if (!resource) continue;
      const quote = resource.includes('"') ? "'" : '"';
      if (resource.includes(quote) || /[\r\n]/.test(resource)) continue;
      blocks.push(
        `{% ws_widget plugin="${tool.pluginName}" resource=${quote}${resource}${quote} result="${data.id}" /%}`,
      );
    }
    return [base, ...blocks].filter(Boolean).join("\n\n");
  }
  async deliver(
    run: Pick<import("./private-store.ts").Run, "id" | "answerId" | "answer">,
    terminal: z.output<typeof agentRunCommands.update.input>,
    ack: z.output<typeof agentRunCommands.update.output>,
    call: Call,
    closed: () => boolean,
    deviceName: string,
  ) {
    const runId = run.id,
      answerId = run.answerId,
      seq = terminal.pendingUpdateSeq;
    if (!seq || !terminal.pendingResults)
      throw Error("Missing terminal result manifest.");
    const pendingIds = new Set(terminal.pendingResults.map((r) => r.id));
    if (ack.currentAnswer) {
      const full = this.body(runId, run.answer);
      const shared = serverAnswer(full, deviceName);
      if (ack.currentAnswer.id !== answerId)
        throw Error("Incorrect answer acknowledgment.");
      return {
        body: ack.currentAnswer.body === shared ? full : ack.currentAnswer.body,
        seq: ack.updateSeq,
      };
    }
    const token = ack.resultSyncToken;
    if (!token) throw Error("Missing result sync credential.");
    for (const row of this.rows(runId)) {
      if (closed()) return;
      if (!pendingIds.has(row.data.id)) continue;
      await this.send(
        row.data,
        (name, input) => call(token, name, input),
        closed,
        true,
      );
    }
    if (closed()) return;
    const full = this.body(runId, run.answer);
    const shared = serverAnswer(full, deviceName);
    const input = resultBodyUpdate.parse({
      runId,
      updateSeq: seq,
      body: shared,
    });
    const out = agentRunCommands.update.output.parse(
      await call(token, agentRunCommands.update.name, input),
    );
    if (
      out.runId !== runId ||
      (out.currentAnswer
        ? out.currentAnswer.id !== answerId
        : out.updateSeq !== seq)
    )
      throw Error("Incorrect final answer acknowledgment.");
    return {
      body:
        out.currentAnswer && out.currentAnswer.body !== shared
          ? out.currentAnswer.body
          : full,
      seq: out.updateSeq,
    };
  }
  display(run: import("./private-store.ts").Run) {
    if (!run.endedAt) return run;
    const delivery = this.db
      .prepare("SELECT done,retired FROM run_delivery WHERE run_id=?")
      .get(run.id);
    const answer =
      delivery && !delivery.done && !delivery.retired
        ? this.body(run.id, run.answer)
        : run.answer;
    const error = this.invalid(run.id)
      ? [run.error, "Widget result couldn't be synced."]
          .filter(Boolean)
          .join("\n")
      : run.error;
    return { ...run, answer, error };
  }
  private invalid(runId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM run_widget_calls WHERE run_id=? AND invalid=1 LIMIT 1",
      )
      .get(runId);
  }
}
