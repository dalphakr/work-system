import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { Codex, type Fields, type PersonalFeature } from "./codex.ts";
import type { HarnessExecutable } from "./harness-executable.ts";
import { LocalError } from "./http.ts";

export const compactInput = z.object({
  threadId: z.uuid(),
  requestId: z.uuid(),
});
type Input = z.infer<typeof compactInput>;

const compaction = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  /** The latest run when compaction started; its work log shows the row (04 4-16). */
  runId: z.uuid().nullable(),
  state: z.enum(["running", "completed", "failed"]),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type Compaction = z.infer<typeof compaction>;

// Compaction asks the model to summarize the conversation, which can take a while.
const compactionTimeoutMs = 10 * 60 * 1000;

/** Compact context requests for this device's threads (04 4-16, 4-17). */
export class RunCompactions {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS compactions(id TEXT PRIMARY KEY,thread_id TEXT NOT NULL,data TEXT NOT NULL)",
    );
    // A compaction from an earlier process ended without a result.
    for (const row of this.db
      .prepare(
        "SELECT data FROM compactions WHERE json_extract(data,'$.state')='running'",
      )
      .all())
      this.save({
        ...compaction.parse(JSON.parse(String(row.data))),
        state: "failed",
        error: "Context compaction stopped before it finished.",
        finishedAt: new Date().toISOString(),
      });
  }
  list(threadId: string) {
    return this.db
      .prepare("SELECT data FROM compactions WHERE thread_id=? ORDER BY rowid")
      .all(threadId)
      .map((row) => compaction.parse(JSON.parse(String(row.data))));
  }
  running(threadId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM compactions WHERE thread_id=? AND json_extract(data,'$.state')='running'",
      )
      .get(threadId);
  }
  /** The earlier request with this ID, so a resent request gets the same receipt. */
  receipt(p: Input) {
    const row = this.db
      .prepare("SELECT data FROM compactions WHERE id=?")
      .get(p.requestId);
    if (!row) return;
    const prior = compaction.parse(JSON.parse(String(row.data)));
    if (prior.threadId !== p.threadId)
      throw new LocalError(
        "conflict",
        "This request ID is already in use.",
        409,
      );
    return prior;
  }
  start(p: Input, runId: string | null) {
    const started: Compaction = {
      id: p.requestId,
      threadId: p.threadId,
      runId,
      state: "running",
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.save(started);
    return started;
  }
  finish(c: Compaction, error?: string) {
    const finished: Compaction = {
      ...c,
      state: error === undefined ? "completed" : "failed",
      error: error ?? null,
      finishedAt: new Date().toISOString(),
    };
    this.save(finished);
    return finished;
  }
  private save(c: Compaction) {
    this.db
      .prepare(
        "INSERT INTO compactions(id,thread_id,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(c.id, c.threadId, JSON.stringify(c));
  }
}

/**
 * Compacts a Codex session with thread/compact/start and waits for the
 * compaction turn to end (04 4-16). resume carries the same thread settings
 * as a run so Codex keeps the session's instructions and policy.
 */
export async function compactCodex(
  binary: HarnessExecutable,
  cwd: string,
  sessionId: string,
  resume: Fields,
  overrides: readonly PersonalFeature[],
  onStop: (stop: () => void) => void,
  provider?: ConstructorParameters<typeof Codex>[4],
  beforeSend?: () => Promise<void>,
) {
  const rpc = new Codex(binary, cwd, undefined, overrides, provider);
  onStop(() => rpc.close());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("Context compaction timed out.")),
      compactionTimeoutMs,
    );
    rpc.onExit = () => reject(new Error("Codex stopped unexpectedly."));
    rpc.handle = (method, params, id) => {
      // Nothing runs in this session, so a request cannot be answered.
      if (id !== undefined) {
        rpc.write({
          id,
          error: { code: -32601, message: "Context compaction is running." },
        });
        return;
      }
      if (method !== "turn/completed" || params.threadId !== sessionId) return;
      const turn = z
        .object({
          status: z.string(),
          error: z.object({ message: z.string() }).nullish(),
        })
        .safeParse(params.turn).data;
      if (turn?.status === "completed") resolve();
      else
        reject(new Error(turn?.error?.message || "Context compaction failed."));
    };
  });
  // The outcome is read after the requests below; a failure meanwhile is not unhandled.
  done.catch(() => {});
  try {
    await rpc.initialize();
    const opened = await rpc.rpc("thread/resume", {
      ...resume,
      threadId: sessionId,
    });
    if (
      z.object({ id: z.string() }).safeParse(opened.thread).data?.id !==
      sessionId
    )
      throw new Error("Codex did not resume the requested session.");
    await beforeSend?.();
    await rpc.rpc("thread/compact/start", { threadId: sessionId });
    await done;
  } finally {
    clearTimeout(timer);
    rpc.close();
  }
}
