import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { PrivateStore, Run } from "./private-store.ts";

export const steerInput = z.object({
  threadId: z.uuid(),
  runId: z.uuid(),
  promptId: z.uuid(),
  prompt: z.string().trim().min(1).max(80000),
});
type Input = z.infer<typeof steerInput>;
export const cannotSteer = () =>
  new LocalError("steer_unavailable", "This run can’t accept more input.", 409);
const receipt = (p: Input) => ({
  threadId: p.threadId,
  runId: p.runId,
  promptId: p.promptId,
});
type Target = {
  run: Run;
  turnId: string;
  /** Codex confirms with its steer response. Claude Code has no response and confirms when it reads the instruction. */
  session?: string;
  send: (p: Input) => Promise<unknown>;
};
export class RunSteering {
  private db: DatabaseSync;
  private store: PrivateStore;
  closed = false;
  private pending = new Map<string, Promise<ReturnType<typeof receipt>>>();
  constructor(store: PrivateStore) {
    this.store = store;
    this.db = store.db;
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS steer_requests(prompt_id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,run_id TEXT NOT NULL,prompt TEXT NOT NULL,turn_id TEXT NOT NULL,state TEXT NOT NULL)",
    );
    // Runs from an earlier process have ended, so an unconfirmed instruction can no longer arrive.
    this.db
      .prepare(
        "UPDATE steer_requests SET state='not_delivered' WHERE state IN ('sending','queued') AND run_id IN (SELECT id FROM runs WHERE json_extract(data,'$.endedAt') IS NOT NULL)",
      )
      .run();
  }
  async submit(p: Input, target?: Target) {
    const old = this.db
      .prepare("SELECT * FROM steer_requests WHERE prompt_id=?")
      .get(p.promptId);
    if (old) {
      if (
        old.run_id !== p.runId ||
        old.thread_id !== p.threadId ||
        old.prompt !== p.prompt
      )
        throw new LocalError(
          "steer_conflict",
          "This instruction ID is already in use.",
          409,
        );
      // A queued instruction already reached the harness, so the retry gets the same receipt.
      if (old.state === "accepted" || old.state === "queued") return receipt(p);
      const live = this.pending.get(p.promptId);
      if (live) return live;
      if (old.state !== "sending") throw cannotSteer();
      throw new LocalError(
        "steer_unconfirmed",
        "The harness has not confirmed this instruction.",
        409,
      );
    }
    if (
      !target ||
      target.run.id !== p.runId ||
      target.run.threadId !== p.threadId
    )
      throw cannotSteer();
    this.db
      .prepare("INSERT INTO steer_requests VALUES(?,?,?,?,?,'sending')")
      .run(p.promptId, p.threadId, p.runId, p.prompt, target.turnId);
    const send = this.deliver(p, target);
    this.pending.set(p.promptId, send);
    try {
      return await send;
    } finally {
      this.pending.delete(p.promptId);
    }
  }
  private async deliver(p: Input, target: Target) {
    try {
      const response = z
        .object({ turnId: z.string() })
        .parse(await target.send(p));
      if (response.turnId !== target.turnId || this.closed) throw cannotSteer();
      if (
        this.db
          .prepare(
            "SELECT 1 FROM steer_requests WHERE prompt_id=? AND state IN ('not_delivered','dismissed')",
          )
          .get(p.promptId)
      )
        throw cannotSteer();
      if (target.session)
        this.confirm(p.promptId, target.run, target.session, target.turnId);
      else
        this.db
          .prepare(
            "UPDATE steer_requests SET state='queued' WHERE prompt_id=? AND state='sending'",
          )
          .run(p.promptId);
    } catch (e) {
      if (this.closed) throw cannotSteer();
      const row = this.db
        .prepare("SELECT state FROM steer_requests WHERE prompt_id=?")
        .get(p.promptId);
      if (row?.state === "accepted") return receipt(p);
      // Stop may have returned this text to Not delivered (or the owner
      // may already have dismissed it). A late rejection must not erase it.
      if (
        row?.state === "sending" &&
        e instanceof LocalError &&
        e.code === "harness_error"
      ) {
        this.db
          .prepare(
            "UPDATE steer_requests SET state='refused' WHERE prompt_id=?",
          )
          .run(p.promptId);
        throw cannotSteer();
      }
      throw new LocalError(
        "steer_unconfirmed",
        "The harness has not confirmed this instruction.",
        409,
      );
    }
    return receipt(p);
  }
  /** Instructions the harness never confirmed before the run ended. They are shown again without being re-sent. */
  notDelivered(threadId: string) {
    return this.db
      .prepare(
        "SELECT prompt_id,run_id,prompt FROM steer_requests WHERE thread_id=? AND state='not_delivered' ORDER BY rowid",
      )
      .all(threadId)
      .map((r) => ({
        promptId: String(r.prompt_id),
        runId: String(r.run_id),
        prompt: String(r.prompt),
        state: "not_delivered" as const,
      }));
  }
  /** Called inside the transaction that ends the run. A queued instruction Claude Code never read is not delivered (04 3-9). */
  settle(runId: string) {
    this.db
      .prepare(
        "UPDATE steer_requests SET state='not_delivered' WHERE run_id=? AND state IN ('sending','queued')",
      )
      .run(runId);
  }
  dismiss(threadId: string, promptId: string) {
    // The row stays so the same prompt ID can never be sent again.
    const row = this.db
      .prepare(
        "UPDATE steer_requests SET state='dismissed' WHERE prompt_id=? AND thread_id=? AND state IN ('not_delivered','dismissed') RETURNING 1",
      )
      .get(promptId, threadId);
    if (!row) throw new LocalError("not_found", "Instruction not found.", 404);
    this.store.onChange?.();
    return { threadId, promptId };
  }
  confirm(promptId: string, run: Run, session: string, turnId: string) {
    this.store.transaction(() => {
      const row = this.db
        .prepare(
          "UPDATE steer_requests SET state='accepted' WHERE prompt_id=? AND run_id=? AND thread_id=? AND turn_id=? AND state IN ('sending','queued') RETURNING prompt",
        )
        .get(promptId, run.id, run.threadId, turnId);
      if (!row) return;
      this.store.events.append(
        run,
        "notification",
        "workSystem/turn/steered",
        { itemId: promptId, text: String(row.prompt) },
        { threadId: session, turnId, itemId: promptId },
      );
      this.store.onChange?.();
    });
  }
}
