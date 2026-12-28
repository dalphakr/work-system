import type { DatabaseSync } from "node:sqlite";
import {
  agentRunCommands,
  localRunJournal,
} from "@work-system/protocol/agent-runs";
import { contextComposition } from "@work-system/protocol/context";
import { z } from "zod";
import type { ConversationCache } from "./conversation-cache.ts";
import { LocalError } from "./http.ts";
import type { Run } from "./private-store.ts";
import { contextAssembledMethod } from "./run-log.ts";

const receipt =
  localRunJournal.shape.items.element.shape.contextReceipt.unwrap();
type JournalRow = z.output<typeof localRunJournal>["items"][number];
const counts = receipt.pick({
  mode: true,
  parts: true,
  sharedOriginals: true,
  leftOutCount: true,
  threadCount: true,
  summarizedCount: true,
  omittedCount: true,
});
const empty = { threadCount: 0, summarizedCount: 0, omittedCount: 0 };
const check = agentRunCommands.get.input.shape.checkContextAccess.unwrap();
type Anchor = Pick<z.output<typeof check>, "channelId" | "threadId">;
const proof = agentRunCommands.get.output.extend({
  run: z.null(),
  items: z.tuple([]),
  nextCursor: z.literal(0),
  hasMore: z.literal(false),
  contextAccessAllowed: z.boolean(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown) {
  if (typeof value !== "string") return;
  try {
    return schema.safeParse(JSON.parse(value)).data;
  } catch {
    return;
  }
}

/**
 * Private local receipt. Counts are stored separately so journal list reads
 * never load the context, never touch a provider, and never advance a cursor.
 * A legacy row without a recorded destination cannot authorize expansion.
 */
export class ContextJournal {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS context_receipts(
      run_id TEXT PRIMARY KEY, counts TEXT NOT NULL, channel_id TEXT, anchor_id TEXT
    )`);
  }
  record(
    run: Run,
    destination: Anchor | undefined,
    composition: z.output<typeof contextComposition>,
  ) {
    const {
      threadIds,
      summarizedThreadIds,
      omitted,
      mode,
      parts,
      sharedOriginals,
      leftOutCount,
    } = composition;
    const metadata: z.output<typeof counts> = {
      mode,
      parts,
      sharedOriginals,
      leftOutCount,
      threadCount: threadIds.length,
      summarizedCount: summarizedThreadIds?.length ?? 0,
      omittedCount: omitted.length,
    };
    this.db
      .prepare("INSERT OR REPLACE INTO context_receipts VALUES(?,?,?,?)")
      .run(
        run.id,
        JSON.stringify(metadata),
        destination?.channelId ?? null,
        destination?.threadId ?? null,
      );
  }
  private lookup(threadId: string, answerId: string, runId: string) {
    return this.db
      .prepare(`SELECT j.counts,j.channel_id,j.anchor_id,a.access_id
      FROM context_receipts j JOIN runs r ON r.id=j.run_id
      JOIN run_delivery d ON d.run_id=r.id
      LEFT JOIN run_context_access a ON a.run_id=r.id
      WHERE r.id=? AND r.thread_id=? AND d.answer_id=? AND d.retired=0
      AND d.bound=1 AND d.done=1 AND d.rejection IS NULL AND d.last_state='completed'
      AND json_extract(r.data,'$.state')='completed'
      AND EXISTS(SELECT 1 FROM context_log l WHERE l.run_id=r.id)
      AND EXISTS(SELECT 1 FROM threads t WHERE t.id=r.thread_id AND json_extract(t.data,'$.channelId')=j.channel_id)
      AND NOT EXISTS(SELECT 1 FROM context_redactions s WHERE s.thread_id=r.thread_id AND s.post_id=d.answer_id)`)
      .get(runId, threadId, answerId);
  }
  async describe(
    row: JournalRow,
    run: {
      runId: string;
      threadId: string;
      answerId: string;
      state: Run["state"];
    },
    include: boolean,
    cache: ConversationCache | undefined,
    current: () => boolean,
  ) {
    if (
      row.entry.kind !== "context" ||
      row.entry.method !== contextAssembledMethod
    )
      return;
    const { runId, threadId, answerId } = run;
    const local = this.db
      .prepare("SELECT counts FROM context_receipts WHERE run_id=?")
      .get(runId);
    const metadata = parse(counts, local?.counts);
    if (!metadata) {
      if (run.state !== "completed")
        row.contextReceipt = {
          ...empty,
          state:
            run.state === "failed" || run.state === "interrupted"
              ? "unavailable"
              : "pending",
        };
      return;
    }
    row.contextReceipt = { ...metadata, state: "unavailable" };
    if (
      run.state !== "completed" ||
      row.entry.detail.offline ||
      !cache ||
      cache.closed ||
      !current()
    )
      return;
    const saved = this.lookup(threadId, answerId, runId);
    if (!saved) return;
    const checkContextAccess = check.safeParse({
      runId,
      accessId: saved.access_id,
      channelId: saved.channel_id,
      threadId: saved.anchor_id ?? undefined,
    }).data;
    if (!checkContextAccess) return;
    if (!include) {
      row.contextReceipt.state = "available";
      return;
    }
    // Only an explicit read may load IDs. Keep the sent text on disk until
    // the server has checked this run, including its own tool dependencies.
    const savedLog = this.db
      .prepare(`SELECT composition FROM context_log
      WHERE run_id=? AND length(composition)<=1048576`)
      .get(runId);
    const details = parse(contextComposition, savedLog?.composition);
    if (
      !details ||
      details.threadIds.length !== metadata.threadCount ||
      (details.summarizedThreadIds?.length ?? 0) !== metadata.summarizedCount ||
      details.omitted.length !== metadata.omittedCount ||
      details.leftOutCount !== metadata.leftOutCount ||
      details.threadIds.some((id) => id.length > 256 || id.includes("\0")) ||
      details.omitted.some((text) => text.length > 4000)
    )
      return;
    const delivered = new Set(details.threadIds);
    if (
      details.summarizedThreadIds?.some((id) => !delivered.has(id)) ||
      details.abridgedThreadIds?.some((id) => !delivered.has(id))
    )
      return;
    if (delivered.size) checkContextAccess.sourceThreadIds = [...delivered];
    let response: unknown;
    try {
      response = await cache.call(agentRunCommands.get.name, {
        answerId,
        checkContextAccess,
      });
    } catch (error) {
      if (
        current() &&
        !cache.closed &&
        (!(error instanceof LocalError) ||
          error.status >= 500 ||
          error.status === 408 ||
          error.status === 429)
      )
        row.contextReceipt.retryable = true;
      return;
    }
    if (!current() || cache.closed) return;
    const result = proof.safeParse(response).data;
    if (!result?.contextAccessAllowed) return;
    // Old servers can provide just the proof. Never accept unsolicited or
    // duplicate source metadata, even when the rest of the proof is valid.
    const byId = new Map(result.contextSources?.map((p) => [p.threadId, p]));
    if (
      byId.size !== (result.contextSources?.length ?? 0) ||
      result.contextSources?.some((p) => !delivered.has(p.threadId))
    )
      return;
    const fresh = this.lookup(threadId, answerId, runId);
    if (
      !fresh ||
      fresh.access_id !== saved.access_id ||
      fresh.channel_id !== saved.channel_id ||
      fresh.anchor_id !== saved.anchor_id ||
      fresh.counts !== saved.counts
    )
      return;
    const raw = this.db
      .prepare(`SELECT i.context,l.composition FROM run_inputs i
      JOIN context_log l ON l.run_id=i.run_id WHERE i.run_id=? AND i.offline=0
      AND length(i.context)<=130000 AND length(l.composition)<=1048576`)
      .get(runId);
    if (
      raw?.composition !== savedLog?.composition ||
      typeof raw?.context !== "string" ||
      raw.context.length > 130000
    )
      return;
    row.contextReceipt = {
      ...metadata,
      state: "included",
      ...(result.contextSources && {
        sources: [...delivered].flatMap((id) => byId.get(id) ?? []),
      }),
      summarizedThreadIds: details.summarizedThreadIds ?? [],
      ...(details.abridgedThreadIds && {
        abridgedThreadIds: details.abridgedThreadIds,
      }),
    };
    row.entry.detail.threadIds = details.threadIds;
    row.entry.detail.omitted = details.omitted;
    row.contextText = raw.context;
  }
}
