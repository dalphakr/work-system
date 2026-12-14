import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { Run } from "./private-store.ts";

export const reviewInput = z.object({
  threadId: z.uuid(),
  runId: z.uuid(),
  itemId: z.string().min(1),
  revision: z.number().int().positive(),
  requestId: z.uuid(),
  action: z.enum(["implement", "continue"]),
  feedback: z.string().trim().max(80000).default(""),
  mcpToken: z.string().min(1).max(8192).optional(),
});
export type PlanReview = z.infer<typeof reviewInput>;
const decision = z.object({
  action: z.enum(["implement", "continue"]),
  feedback: z.string(),
  nextRunId: z.uuid(),
});
const todo = z.object({
  step: z.string(),
  status: z.enum(["pending", "inProgress", "completed"]),
});
const planItem = z.object({
  type: z.literal("plan"),
  id: z.string(),
  text: z.string(),
});
const delta = z.object({ itemId: z.string(), delta: z.string() });
const stale = () =>
  new LocalError(
    "plan_changed",
    "This plan is no longer available for review.",
    409,
  );

export class RunPlans {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS plan_reviews(run_id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, item_id TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, feedback TEXT NOT NULL, next_run_id TEXT NOT NULL)",
    );
  }
  read(run: Run, latest: boolean) {
    const events = this.db
      .prepare(`SELECT seq,json_extract(data,'$.method') AS method,json_extract(data,'$.payload') AS payload FROM run_events
      WHERE run_id=? AND json_extract(data,'$.parentItemId') IS NULL AND (json_extract(data,'$.method') IN ('turn/plan/updated','item/plan/delta') OR json_extract(data,'$.payload.item.type')='plan') ORDER BY seq`)
      .iterate(run.id);
    let plan: {
      itemId: string;
      revision: number;
      text: string;
      complete: boolean;
    } | null = null;
    const bodies = new Map<string, string>();
    let todos: z.infer<typeof todo>[] = [];
    for (const e of events) {
      const payload: unknown = JSON.parse(String(e.payload));
      if (e.method === "turn/plan/updated") {
        const update = z.object({ plan: z.array(todo) }).safeParse(payload);
        if (update.success) todos = update.data.plan;
      } else if (e.method === "item/plan/delta") {
        const update = delta.safeParse(payload).data;
        if (update)
          plan = {
            itemId: update.itemId,
            revision: Number(e.seq),
            text: (bodies.get(update.itemId) ?? "") + update.delta,
            complete: false,
          };
      } else {
        const item = z.object({ item: planItem }).safeParse(payload).data?.item;
        if (item)
          plan = {
            itemId: item.id,
            revision: Number(e.seq),
            text: item.text,
            complete: e.method === "item/completed",
          };
      }
      if (plan) bodies.set(plan.itemId, plan.text);
    }
    if (!plan) return { plan: null, todos };
    const row = this.db
      .prepare(
        "SELECT action,feedback,next_run_id AS nextRunId FROM plan_reviews WHERE run_id=?",
      )
      .get(run.id);
    const selected = row ? decision.parse(row) : null;
    return {
      plan: {
        ...plan,
        decision: selected,
        canReview:
          latest &&
          !!run.planMode &&
          run.state === "completed" &&
          plan.complete &&
          !!plan.text.trim() &&
          !selected,
      },
      todos,
    };
  }
  receipt(input: PlanReview) {
    const row = this.db
      .prepare(
        "SELECT p.*,r.thread_id FROM plan_reviews p JOIN runs r ON r.id=p.run_id WHERE request_id=?",
      )
      .get(input.requestId);
    if (!row) return;
    if (
      row.thread_id !== input.threadId ||
      row.run_id !== input.runId ||
      row.item_id !== input.itemId ||
      row.revision !== input.revision ||
      row.action !== input.action ||
      row.feedback !== input.feedback
    )
      throw stale();
    return { threadId: input.threadId, runId: String(row.next_run_id) };
  }
  verify(input: PlanReview, latest: Run | undefined) {
    if (
      !latest ||
      latest.id !== input.runId ||
      latest.threadId !== input.threadId
    )
      throw stale();
    const { plan } = this.read(latest, true);
    if (
      !plan?.canReview ||
      plan.itemId !== input.itemId ||
      plan.revision !== input.revision
    )
      throw stale();
  }
  record(input: PlanReview, next: Run) {
    this.db
      .prepare("INSERT INTO plan_reviews VALUES(?,?,?,?,?,?,?)")
      .run(
        input.runId,
        input.requestId,
        input.itemId,
        input.revision,
        input.action,
        input.feedback,
        next.id,
      );
  }
}
