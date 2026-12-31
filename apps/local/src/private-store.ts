import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  agentModelUsage,
  agentRunCommands,
} from "@work-system/protocol/agent-runs";
import {
  conversationChannel,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { z } from "zod";
import { AgentAttachments } from "./agent-attachments.ts";
import { codexReviewTarget } from "./codex-review.ts";
import type { CacheMessage } from "./conversation-cache.ts";
import { initializeDataReads } from "./data-read-access.ts";
import { LocalError } from "./http.ts";
import { postId } from "./post-id.ts";
import { type PromptSettings, promptSettings } from "./prompt-settings.ts";
import { RunDelivery } from "./run-delivery.ts";
import { RunEvents } from "./run-events.ts";
import { RunPlans } from "./run-plans.ts";
import { RunQueue } from "./run-queue.ts";
import { RunRetries } from "./run-retry.ts";
import { accountWindow, contextUsage } from "./run-usage.ts";
import { serverAnswer } from "./run-widgets.ts";
import { SessionRequests } from "./session-requests.ts";
import { sideBoundary, sideManifest } from "./side-conversation.ts";

export const installedHarness = z.enum(["codex", "claude"]);
export const harnessName = z.enum(["codex", "claude", "work-system"]);
export const channelDisplay = z.object({
  name: z.string().max(300),
  type: conversationChannel.shape.type,
  folderPath: z.string().max(4096),
});
const threadSchema = z.object({
  id: z.uuid(),
  channelId: z.string(),
  channelDisplay: channelDisplay.optional(),
  projectId: z.string().nullable(),
  parentThreadId: z.string().nullable(),
  connectionId: z.string(),
  harness: harnessName,
  model: z.string().nullable(),
  planMode: z.boolean().optional(),
  settings: promptSettings.optional(),
  cwd: z.string(),
  sessionId: z.string().nullable(),
  side: sideBoundary.optional(),
  imported: z.boolean().default(false),
  body: z.string(),
  createdAt: z.string(),
  /** Set once another device's publication reaches this store (04 13-8). */
  visibility: z.enum(["private", "public"]).optional(),
});
const runSchema = z.object({
  // Missing on runs from before the answer kept its Agent's name.
  agentName: z.string().optional(),
  projectId: z.string().optional(),
  aiModelId: z.uuid().optional(),
  modelUsage: agentModelUsage.optional(),
  worktreeKey: z.string().optional(),
  /** The Claude Code session and prompt message Undo file changes rewinds to (04 4-14). */
  fileCheckpoint: z
    .object({ sessionId: z.string(), userMessageId: z.string() })
    .optional(),
  contextUsage: contextUsage.optional(),
  accountLimits: z.array(accountWindow).optional(),
  id: z.uuid(),
  threadId: z.uuid(),
  parentThreadId: z.uuid().optional(),
  endedAt: z.string().nullable().default(null),
  planMode: z.boolean().optional(),
  // Codex review/start target of a Review run (04 4-15).
  reviewTarget: codexReviewTarget.optional(),
  settings: promptSettings.optional(),
  settingsRevision: z.int().nonnegative().optional(),
  postCreatedAt: z.string().optional(),
  nativeBoundaryId: z.string().optional(),
  pluginMessageRequestId:
    agentRunCommands.bind.input.shape.pluginMessageRequestId,
  promptId: z.uuid(),
  answerId: z.uuid(),
  prompt: z.string(),
  answer: z.string(),
  summary: z.string(),
  state: z.enum([
    "running",
    "waiting_approval",
    "waiting_input",
    "completed",
    "failed",
    "interrupted",
  ]),
  error: z.string().nullable(),
  createdAt: z.string(),
});
export type PrivateThread = z.infer<typeof threadSchema>;
export type Run = z.infer<typeof runSchema>;
const syncBody = z.object({
  id: z.uuid(),
  channelId: z.string(),
  parentThreadId: z.string().optional(),
  body: z.string(),
  aiThreadId: z.uuid().optional(),
  kind: z.enum(["thread", "prompt", "answer"]),
  fillEmptyBody: conversationCommands.syncPrivate.input.shape.fillEmptyBody,
  agentName: z.string().optional(),
  side: sideManifest.optional(),
  pluginMessageRequestId:
    conversationCommands.syncPrivate.input.shape.pluginMessageRequestId,
  pluginMessageTurn:
    conversationCommands.syncPrivate.input.shape.pluginMessageTurn,
  createdAt: z.string().optional(),
  changedAt: z.string().optional(),
  revision: z.number().int(),
});
export type PrivateChange = z.infer<typeof syncBody>;
/** A post of an uploaded AI thread as the session cache has it (04 13-8). */
export type RemotePost = {
  body: string;
  deleted: boolean;
  parentId: string | null;
  author: string;
  agent: string | null;
  visibility: "private" | "public";
  postedAt: string;
  editedAt?: string | null;
};
/** A reply in an uploaded AI thread that this device did not write (04 13-8). */
export type RemoteReply = Omit<RemotePost, "deleted"> & { id: string };
const workSummary =
  /^<details><summary>Work summary<\/summary>\n\n([\s\S]*?)\n\n<\/details>(?:\n\n|$)/;
export class PrivateStore {
  db: DatabaseSync;
  attachments: AgentAttachments;
  events: RunEvents;
  plans: RunPlans;
  queue: RunQueue;
  delivery: RunDelivery;
  retries: RunRetries;
  sessions: SessionRequests;
  onChange?: () => void;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "private.sqlite");
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS data_apply_requests(request_id TEXT PRIMARY KEY,rdb_id TEXT NOT NULL,fingerprint TEXT NOT NULL,targets TEXT NOT NULL,payload TEXT NOT NULL,state TEXT);
      CREATE INDEX IF NOT EXISTS pending_data_applies ON data_apply_requests(rdb_id) WHERE state IS NULL;
      CREATE TABLE IF NOT EXISTS private_pull_origins(thread_id TEXT PRIMARY KEY, issue_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transcription_connections(recording TEXT PRIMARY KEY NOT NULL, version TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS data_pull_uploads(fingerprint TEXT PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,payload TEXT,receipt TEXT);
      CREATE TABLE IF NOT EXISTS mixed_data_pull_attempts(attempt_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS data_pull_recording_proofs(request_id TEXT PRIMARY KEY,proofs TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS data_record_receipts(request_id TEXT PRIMARY KEY,digest TEXT NOT NULL,change_count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS working_data_changes(id TEXT PRIMARY KEY, branch TEXT NOT NULL,data TEXT NOT NULL,
        rdb_id TEXT GENERATED ALWAYS AS (json_extract(data,'$.rdbId')) STORED NOT NULL,
        recorded_at TEXT GENERATED ALWAYS AS (json_extract(data,'$.recordedAt')) STORED NOT NULL);
      CREATE TABLE IF NOT EXISTS data_original_conflicts(change_id TEXT PRIMARY KEY,version INTEGER NOT NULL,request_id TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS remove_working_original_conflict AFTER DELETE ON working_data_changes BEGIN
        DELETE FROM data_original_conflicts WHERE change_id=OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS run_row_log(request_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, rdb_id TEXT NOT NULL, branch TEXT NOT NULL, schema_name TEXT NOT NULL, table_name TEXT NOT NULL, row_count INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS run_row_log_run ON run_row_log(run_id);
      CREATE TABLE IF NOT EXISTS data_recording_proofs(change_id TEXT PRIMARY KEY,version INTEGER NOT NULL,proof TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS remove_working_recording_proof AFTER DELETE ON working_data_changes BEGIN
        DELETE FROM data_recording_proofs WHERE change_id=OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS data_apply_recording_proofs(request_id TEXT PRIMARY KEY,proofs TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_replies(id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS remote_replies_thread ON remote_replies(thread_id);
      CREATE TABLE IF NOT EXISTS agent_registrations(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_folder(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS edited_prompts(request_id TEXT PRIMARY KEY,digest TEXT NOT NULL,result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plugin_prompt_receipts(request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE, prompt_id TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS rejections(id TEXT PRIMARY KEY,reason TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,revision INTEGER NOT NULL,data TEXT NOT NULL,synced INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS cache_chosen_channels(channel_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS cache_used_channels(channel_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS cache_state(id INTEGER PRIMARY KEY CHECK(id=1), cursor INTEGER NOT NULL DEFAULT 0, updated_at TEXT, migrated INTEGER NOT NULL DEFAULT 0);`);
    // Plugin tools the member let run without a card for the rest of an AI
    // thread (04 15-2).
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS thread_allowed_plugin_tools(thread_id TEXT NOT NULL, plugin_id TEXT NOT NULL, tool_name TEXT NOT NULL, PRIMARY KEY(thread_id, plugin_id, tool_name))",
    );
    this.db.exec(`CREATE TABLE IF NOT EXISTS acknowledged_roots(id TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO acknowledged_roots SELECT id FROM outbox WHERE synced=1 AND json_extract(data,'$.kind')='thread';
      INSERT OR IGNORE INTO cache_used_channels SELECT DISTINCT json_extract(data,'$.channelId') FROM threads WHERE json_extract(data,'$.channelId') IS NOT NULL`);
    this.attachments = new AgentAttachments(this.db, dir);
    this.transaction(() => {
      initializeDataReads(this.db);
      if (
        !this.db
          .prepare(
            "SELECT 1 FROM pragma_table_info('data_apply_requests') WHERE name='redelivered'",
          )
          .get()
      )
        this.db.exec(
          "ALTER TABLE data_apply_requests ADD COLUMN redelivered INTEGER NOT NULL DEFAULT 0",
        );
    });
    this.sessions = new SessionRequests(this.db, () => this.onChange?.());
    this.delivery = new RunDelivery(this.db);
    this.retries = new RunRetries(this);
    this.events = new RunEvents(this.db);
    this.plans = new RunPlans(this.db);
    this.queue = new RunQueue(this);
    for (const { data } of this.db
      .prepare(
        "SELECT data FROM runs WHERE json_extract(data,'$.state') IN ('running','waiting_approval','waiting_input')",
      )
      .all()) {
      const run = runSchema.parse(JSON.parse(String(data)));
      run.state = "interrupted";
      this.transaction(() => {
        run.endedAt = new Date().toISOString();
        this.events.expire(run);
        this.saveRun(run);
        if (this.hasThread(run.threadId)) this.fillRootBody(run.threadId, run);
      });
    }
  }
  transaction<T>(work: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw e;
    }
  }
  hasPrivatePullOrigin(threadId: string, issueId: string) {
    if (
      this.db
        .prepare(
          "SELECT 1 FROM private_pull_origins WHERE thread_id=? AND issue_id=?",
        )
        .get(threadId, issueId)
    )
      return true;
    // Conversion keeps the AI root's ID and parent. Imported conversations
    // belong to another registration and cannot establish device origin.
    if (!this.hasThread(threadId)) return false;
    const root = this.thread(threadId);
    return !root.imported && root.parentThreadId === issueId;
  }
  hasPrivatePullTargets(issueId: string, ids: string[]) {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT json_extract(data,'$.targetId') AS target FROM working_data_changes WHERE branch=?",
      )
      .all(issueId);
    const present = new Set(rows.map((row) => row.target));
    return ids.length > 0 && ids.every((id) => present.has(id));
  }
  rememberPrivatePull(threadId: string, issueId: string) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO private_pull_origins(thread_id,issue_id) VALUES(?,?)",
      )
      .run(threadId, issueId);
  }
  allowPluginToolInThread(
    threadId: string,
    tool: { pluginId: string; toolName: string },
  ) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO thread_allowed_plugin_tools(thread_id,plugin_id,tool_name) VALUES(?,?,?)",
      )
      .run(threadId, tool.pluginId, tool.toolName);
  }
  pluginToolAllowedInThread(
    threadId: string,
    tool: { pluginId: string; toolName: string },
  ) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM thread_allowed_plugin_tools WHERE thread_id=? AND plugin_id=? AND tool_name=?",
      )
      .get(threadId, tool.pluginId, tool.toolName);
  }
  enqueue(change: Omit<PrivateChange, "revision">) {
    this.db
      .prepare(
        `INSERT INTO outbox(id,revision,data) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET revision=revision+1,data=excluded.data,synced=CASE WHEN outbox.synced=-1 THEN -1 ELSE 0 END`,
      )
      .run(
        change.id,
        JSON.stringify({ ...change, changedAt: new Date().toISOString() }),
      );
    this.onChange?.();
  }
  pending() {
    return this.db
      .prepare(
        "SELECT revision,data FROM outbox WHERE synced=0 ORDER BY seq LIMIT 50",
      )
      .all()
      .map((r) =>
        syncBody.parse({ ...JSON.parse(String(r.data)), revision: r.revision }),
      );
  }
  deleteThread(threadId: string) {
    // 04 4-12, 13-6: remove the device's session link and local records without
    // touching the harness's own session files.
    const runs = this.runs(threadId);
    this.transaction(() => {
      for (const run of runs) {
        this.db.prepare("DELETE FROM run_events WHERE run_id=?").run(run.id);
        this.db.prepare("DELETE FROM plan_reviews WHERE run_id=?").run(run.id);
      }
      // Include retired attempts, which runs() intentionally omits.
      this.db
        .prepare(
          "DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE thread_id=?)",
        )
        .run(threadId);
      this.retries.forgetThread(threadId);
      this.db.prepare("DELETE FROM runs WHERE thread_id=?").run(threadId);
      this.db
        .prepare("DELETE FROM remote_replies WHERE thread_id=?")
        .run(threadId);
      this.db
        .prepare(
          "DELETE FROM outbox WHERE id=? OR json_extract(data,'$.parentThreadId')=? OR json_extract(data,'$.aiThreadId')=?",
        )
        .run(threadId, threadId, threadId);
      this.db.prepare("DELETE FROM rejections WHERE id=?").run(threadId);
      this.db
        .prepare("DELETE FROM thread_allowed_plugin_tools WHERE thread_id=?")
        .run(threadId);
      this.db
        .prepare("DELETE FROM acknowledged_roots WHERE id=?")
        .run(threadId);
      this.db.prepare("DELETE FROM threads WHERE id=?").run(threadId);
    });
    this.onChange?.();
  }
  reject(id: string, revision: number, reason: string) {
    this.transaction(() => {
      const changed = this.db
        .prepare("UPDATE outbox SET synced=-1 WHERE id=? AND revision=?")
        .run(id, revision);
      if (changed.changes)
        this.db
          .prepare("INSERT OR REPLACE INTO rejections VALUES(?,?)")
          .run(id, reason);
    });
  }
  syncState(threadId: string) {
    const rows = this.db
      .prepare(
        "SELECT synced,reason FROM outbox LEFT JOIN rejections USING(id) WHERE outbox.id=? OR COALESCE(json_extract(data,'$.aiThreadId'),json_extract(data,'$.parentThreadId'))=?",
      )
      .all(threadId, threadId);
    const relay = this.delivery.threadStatus(threadId);
    const refusal = relay.find((r) => r.rejection);
    if (refusal)
      return { state: "rejected", reason: String(refusal.rejection) };
    const rejected = rows.find((r) => r.synced === -1);
    return rejected
      ? { state: "rejected", reason: String(rejected.reason) }
      : {
          state:
            rows.some((r) => r.synced === 0) ||
            relay.some(
              (r) =>
                Number(r.tail) > Number(r.position) || r.last_state !== r.state,
            )
              ? "pending"
              : "synced",
        };
  }
  pendingReplyIds(threadId: string) {
    return this.db
      .prepare(
        "SELECT id FROM outbox WHERE synced=0 AND COALESCE(json_extract(data,'$.aiThreadId'),json_extract(data,'$.parentThreadId'))=?",
      )
      .all(threadId)
      .map((r) => String(r.id));
  }
  parentSyncState(id?: string) {
    if (!id) return "synced";
    const row = this.db.prepare("SELECT synced FROM outbox WHERE id=?").get(id);
    // A parent restored from the server has no local outbox entry.
    return row?.synced === 0
      ? "pending"
      : row?.synced === -1
        ? "rejected"
        : "synced";
  }
  rootSynced(t: PrivateThread) {
    return (
      t.imported ||
      !!this.db.prepare("SELECT 1 FROM acknowledged_roots WHERE id=?").get(t.id)
    );
  }
  private uploadPending(id: string) {
    return !!this.db
      .prepare("SELECT 1 FROM outbox WHERE id=? AND synced=0")
      .get(id);
  }
  /** Keep the device text when the cache echoes its exact shortened server copy. */
  remoteAnswer(run: Run, body: string) {
    // Binding creates an empty server reply before delivery. A member edit cannot be empty.
    if (!body) return run.answer;
    if (body.length >= run.answer.length) return body;
    const row = this.db
      .prepare("SELECT device_name FROM run_delivery WHERE run_id=?")
      .get(run.id);
    return typeof row?.device_name === "string" &&
      serverAnswer(run.answer, row.device_name) === body
      ? run.answer
      : body;
  }
  /**
   * 04 13-8: take the server's text for posts changed on another device.
   * A running answer and a post with an unsent local change stay as they are.
   */
  mirrorRemote(threadId: string, posts: ReadonlyMap<string, RemotePost>) {
    const root = posts.get(threadId);
    if (root?.deleted) {
      this.deleteThread(threadId);
      return;
    }
    const take = (id: string) => {
      const post = posts.get(id);
      return post && !this.uploadPending(id) ? post : undefined;
    };
    let changed = false;
    this.transaction(() => {
      const thread = this.thread(threadId);
      const rootText = take(threadId);
      if (rootText && rootText.body !== thread.body) {
        this.db
          .prepare(
            "UPDATE threads SET data=json_set(data,'$.body',?) WHERE id=?",
          )
          .run(rootText.body, threadId);
        changed = true;
      }
      if (root && root.visibility !== (thread.visibility ?? "private")) {
        this.db
          .prepare(
            "UPDATE threads SET data=json_set(data,'$.visibility',?) WHERE id=?",
          )
          .run(root.visibility, threadId);
        changed = true;
      }
      const own = new Set([threadId]);
      for (const { data } of this.db
        .prepare("SELECT data FROM runs WHERE thread_id=?")
        .all(threadId)) {
        const run = runSchema.parse(JSON.parse(String(data)));
        own.add(run.promptId).add(run.answerId);
      }
      // Replies written elsewhere, such as other members' replies after publication.
      const replies = [...posts]
        .filter(([id, post]) => !own.has(id) && !post.deleted)
        .map(([id, { deleted: _, ...post }]) => ({ id, ...post }));
      const before = JSON.stringify(this.remoteReplies(threadId));
      this.db
        .prepare("DELETE FROM remote_replies WHERE thread_id=?")
        .run(threadId);
      const insert = this.db.prepare(
        "INSERT INTO remote_replies(id,thread_id,data) VALUES(?,?,?)",
      );
      for (const reply of replies)
        insert.run(reply.id, threadId, JSON.stringify(reply));
      if (JSON.stringify(this.remoteReplies(threadId)) !== before)
        changed = true;
      if (this.reconcilePosts(threadId, posts)) changed = true;
    });
    if (changed) this.onChange?.();
  }
  // Called transactionally by both background mirroring and the synchronous
  // pre-dispatch barrier. Never write a cache correction back to the outbox.
  reconcilePosts(
    threadId: string,
    posts: ReadonlyMap<
      string,
      Pick<RemotePost, "body" | "deleted" | "editedAt">
    >,
    authoritative = false,
  ) {
    let changed = false;
    const state = this.retries.checkpoints;
    const hidden = state.redacted(threadId);
    const take = (id: string) =>
      this.parentSyncState(id) === "synced" ? posts.get(id) : undefined;
    for (const run of this.harnessHistory(threadId).runs) {
      if (!run.endedAt) continue;
      const prompt = take(run.promptId);
      const finished = this.delivery.finished(run.id);
      const answer =
        !authoritative || finished ? take(run.answerId) : undefined;
      let lost = false;
      const hide = (id: string) => {
        if (hidden.has(id)) return;
        state.hide(threadId, id);
        lost = true;
      };
      if (
        prompt?.deleted ||
        (authoritative &&
          !prompt &&
          this.parentSyncState(run.promptId) === "synced")
      )
        hide(run.promptId);
      if (
        answer?.deleted ||
        (authoritative &&
          finished &&
          run.answer &&
          !answer?.body &&
          this.parentSyncState(run.answerId) === "synced")
      )
        hide(run.answerId);
      const promptText = prompt && !prompt.deleted ? prompt.body : run.prompt;
      const answerText = answer
        ? answer.deleted
          ? ""
          : this.remoteAnswer(run, answer.body)
        : run.answer;
      const revised = state.observe(
        run,
        prompt?.editedAt,
        answer?.editedAt,
        promptText !== run.prompt,
        answerText !== run.answer,
        changed || lost,
      );
      if (promptText !== run.prompt || answerText !== run.answer)
        this.saveRun({
          ...run,
          prompt: promptText,
          answer: answerText,
          summary: answer?.deleted ? "" : run.summary,
        });
      if (lost || revised) changed = true;
    }
    if (changed) this.invalidateHistory(threadId);
    return changed;
  }
  private invalidateHistory(threadId: string) {
    this.db
      .prepare(
        "UPDATE threads SET data=json_set(data,'$.sessionId',NULL) WHERE id=?",
      )
      .run(threadId);
    const checkpoints = this.retries.checkpoints;
    if (checkpoints.read(threadId)) checkpoints.invalidate(threadId);
    checkpoints.discardMemory(threadId);
  }
  // In the import transaction, seed the same reply mirror that a background
  // refresh will replace. A side can open before that refresh ever runs.
  // The mirror freezes candidates only. Consumption still checks live access.
  seedImportedReplies(
    thread: PrivateThread,
    messages: readonly CacheMessage[],
  ) {
    if (!thread.imported) return;
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO remote_replies(id,thread_id,data) VALUES(?,?,?)",
    );
    for (const { metadata: m, content } of messages) {
      if (m.thread_id === thread.id || !m.author) continue;
      const reply: RemoteReply = {
        id: m.thread_id,
        parentId: m.parent_id,
        author: m.author,
        agent: m.agent,
        visibility: m.visibility,
        postedAt: m.posted_at,
        editedAt: m.edited_at,
        body: content.map((c) => c.text).join("\n"),
      };
      insert.run(reply.id, thread.id, JSON.stringify(reply));
    }
  }
  /** Replies of an uploaded AI thread that this device did not write, oldest first. */
  remoteReplies(threadId: string): RemoteReply[] {
    return this.db
      .prepare("SELECT data FROM remote_replies WHERE thread_id=?")
      .all(threadId)
      .map((row) => JSON.parse(String(row.data)) as RemoteReply)
      .sort(
        (a, b) =>
          a.postedAt.localeCompare(b.postedAt) || a.id.localeCompare(b.id),
      );
  }
  /**
   * 04 13-8: the server kept a member edit made after this device wrote the
   * text, so the run takes the edited prompt or answer.
   */
  private keepReplyBody(id: string, body: string) {
    for (const { data } of this.db
      .prepare(
        "SELECT data FROM runs WHERE (json_extract(data,'$.promptId')=? OR json_extract(data,'$.answerId')=?) AND NOT EXISTS(SELECT 1 FROM run_retries WHERE previous_id=runs.id)",
      )
      .all(id, id)) {
      const run = runSchema.parse(JSON.parse(String(data)));
      if (
        run.promptId === id &&
        run.promptId !== run.threadId &&
        body !== run.prompt
      ) {
        this.retries.checkpoints.observe(
          run,
          undefined,
          undefined,
          true,
          false,
          false,
        );
        this.invalidateHistory(run.threadId);
        this.saveRun({ ...run, prompt: body });
      }
      if (run.answerId === id) {
        const summary = workSummary.exec(body);
        if (
          this.remoteAnswer(
            run,
            summary ? body.slice(summary[0].length) : body,
          ) !== run.answer
        ) {
          this.retries.checkpoints.observe(
            run,
            undefined,
            undefined,
            false,
            true,
            false,
          );
          this.invalidateHistory(run.threadId);
        }
        this.saveRun({
          ...run,
          summary: summary?.[1] ?? run.summary,
          answer: this.remoteAnswer(
            run,
            summary ? body.slice(summary[0].length) : body,
          ),
        });
      }
    }
  }
  acknowledge(id: string, revision: number, body?: string) {
    this.transaction(() => {
      this.db
        .prepare(`INSERT OR IGNORE INTO acknowledged_roots
        SELECT id FROM outbox WHERE id=? AND revision>=? AND json_extract(data,'$.kind')='thread'`)
        .run(id, revision);
      const ack = this.db
        .prepare("UPDATE outbox SET synced=1 WHERE id=? AND revision=?")
        .run(id, revision);
      if (!ack.changes || body === undefined) return;
      if (this.hasThread(id)) this.keepRootBody(id, body);
      else this.keepReplyBody(id, body);
    });
    if (body !== undefined) this.onChange?.();
  }
  list() {
    return this.db
      .prepare("SELECT data FROM threads ORDER BY rowid DESC")
      .all()
      .map((r) => threadSchema.parse(JSON.parse(String(r.data))));
  }
  claudeSessionFolders() {
    const rows = this.db
      .prepare(`
      SELECT DISTINCT json_extract(data, '$.cwd') AS path FROM threads
      WHERE json_extract(data, '$.harness')='claude'
        AND json_extract(data, '$.sessionId') IS NOT NULL
    `)
      .all();
    return new Set(
      rows.flatMap(({ path }) => (typeof path === "string" ? [path] : [])),
    );
  }
  hasThread(id: string) {
    return !!this.db.prepare("SELECT 1 FROM threads WHERE id=?").get(id);
  }
  thread(id: string) {
    const row = this.db.prepare("SELECT data FROM threads WHERE id=?").get(id);
    if (!row)
      throw new LocalError("not_found", "Private thread not found.", 404);
    return threadSchema.parse(JSON.parse(String(row.data)));
  }
  /** Model history excludes posts that are only part of the visible queue. */
  harnessHistory(id: string) {
    const unstarted = this.queue.unstartedPosts(id);
    return {
      unstarted,
      runs: this.runs(id).filter((r) => !unstarted.has(r.promptId)),
    };
  }
  runs(id: string) {
    return this.db
      .prepare(
        "SELECT data FROM runs WHERE thread_id=? AND NOT EXISTS(SELECT 1 FROM run_retries WHERE previous_id=runs.id) ORDER BY rowid",
      )
      .all(id)
      .map((r) => runSchema.parse(JSON.parse(String(r.data))));
  }
  /** A null project counts every unfinished run on this device (04 3-11). */
  unfinishedProjectRunCount(projectId: string | null, excludeRunId?: string) {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM runs r
         LEFT JOIN threads t ON t.id = r.thread_id
         WHERE json_extract(r.data, '$.state') IN ('running', 'waiting_approval', 'waiting_input')
           AND (? IS NULL OR COALESCE(json_extract(r.data, '$.projectId'), json_extract(t.data, '$.projectId')) = ?)
           AND (? IS NULL OR r.id != ?)`,
      )
      .get(projectId, projectId, excludeRunId ?? null, excludeRunId ?? null);
    return (
      Number(row?.count ?? 0) + this.queue.countProject(projectId, excludeRunId)
    );
  }
  interruptUnfinishedProjectRuns(
    projectId: string | null,
    excludeIds: Set<string>,
  ) {
    const rows = this.db
      .prepare(
        `SELECT r.data
         FROM runs r
         LEFT JOIN threads t ON t.id = r.thread_id
         WHERE json_extract(r.data, '$.state') IN ('running', 'waiting_approval', 'waiting_input')
           AND (? IS NULL OR COALESCE(json_extract(r.data, '$.projectId'), json_extract(t.data, '$.projectId')) = ?)`,
      )
      .all(projectId, projectId);
    let stopped = 0;
    for (const { data } of rows) {
      const run = runSchema.parse(JSON.parse(String(data)));
      if (excludeIds.has(run.id)) continue;
      run.state = "interrupted";
      this.transaction(() => {
        run.endedAt = new Date().toISOString();
        this.events.expire(run);
        if (this.hasThread(run.threadId))
          this.checkpointFree(this.thread(run.threadId), run);
        else this.saveRun(run);
      });
      stopped++;
    }
    return stopped;
  }
  saveThread(t: PrivateThread, syncBody: boolean) {
    this.db
      .prepare(
        "INSERT INTO threads VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(t.id, JSON.stringify(t));
    if (t.channelId)
      this.db
        .prepare(
          "INSERT OR IGNORE INTO cache_used_channels(channel_id) VALUES(?)",
        )
        .run(t.channelId);
    if (syncBody)
      this.enqueue({
        id: t.id,
        channelId: t.channelId,
        parentThreadId: t.parentThreadId ?? undefined,
        kind: "thread",
        side: t.side?.manifest,
        body: t.body,
      });
  }
  keepRootBody(id: string, body: string) {
    this.db
      .prepare("UPDATE threads SET data=json_set(data,'$.body',?) WHERE id=?")
      .run(body, id);
    this.onChange?.();
  }
  private fillRootBody(id: string, run: Run) {
    if (!run.endedAt || this.runs(id)[0]?.id !== run.id) return;
    const thread = this.thread(id);
    if (thread.imported || thread.side || thread.body.trim()) return;
    const firstLine = run.prompt.split(/\r?\n/, 1)[0] ?? "";
    const body = [...firstLine].slice(0, 80).join("");
    if (!body.trim()) return;
    this.keepRootBody(id, body);
    this.enqueue({
      id,
      channelId: thread.channelId,
      parentThreadId: thread.parentThreadId ?? undefined,
      kind: "thread",
      body,
      fillEmptyBody: true,
    });
  }
  newRun(
    t: PrivateThread,
    prompt: string,
    rootIsPrompt = false,
    settings?: PromptSettings,
    parentThreadId?: string,
    settingsRevision?: number,
    aiModelId?: string,
    pluginPrompt?: { requestId: string; promptId: string },
    agentName?: string,
  ) {
    if (
      pluginPrompt &&
      this.db
        .prepare("SELECT 1 FROM outbox WHERE id=?")
        .get(pluginPrompt.promptId)
    )
      throw new LocalError(
        "conflict",
        "This plugin prompt ID already belongs to a post.",
        409,
      );
    const run: Run = {
      id: postId(),
      agentName,
      projectId: t.projectId ?? undefined,
      aiModelId,
      threadId: t.id,
      ...(parentThreadId && parentThreadId !== t.id && { parentThreadId }),
      endedAt: null,
      planMode: t.planMode,
      settings,
      ...(settings && {
        settingsRevision:
          settingsRevision ?? this.delivery.choiceRevision(t.id),
      }),
      ...(pluginPrompt && { pluginMessageRequestId: pluginPrompt.requestId }),
      promptId: pluginPrompt?.promptId ?? (rootIsPrompt ? t.id : postId()),
      answerId: postId(),
      prompt,
      answer: "",
      summary: "",
      state: "running",
      error: null,
      createdAt: new Date().toISOString(),
    };
    this.delivery.create(run, t);
    if (!rootIsPrompt)
      this.enqueue({
        id: run.promptId,
        channelId: t.channelId,
        parentThreadId: run.parentThreadId ?? t.id,
        aiThreadId: t.id,
        body: prompt,
        kind: "prompt",
        ...(pluginPrompt && {
          pluginMessageRequestId: pluginPrompt.requestId,
          pluginMessageTurn: { runId: run.id, answerId: run.answerId },
          createdAt: run.createdAt,
        }),
      });
    this.enqueue({
      id: run.answerId,
      parentThreadId: run.parentThreadId ?? t.id,
      aiThreadId: t.id,
      channelId: t.channelId,
      body: "",
      kind: "answer",
      agentName: run.agentName ?? t.harness,
    });
    this.saveRun(run);
    return run;
  }
  saveRun(run: Run) {
    this.db
      .prepare(
        "INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(run.id, run.threadId, JSON.stringify(run));
  }
  checkpoint(t: PrivateThread, r: Run) {
    this.transaction(() => this.checkpointFree(t, r));
  }
  checkpointFree(t: PrivateThread, r: Run) {
    this.saveRun(r);
    if (r.endedAt) this.fillRootBody(t.id, r);
    if (this.delivery.managed(r.answerId)) {
      this.onChange?.();
      return;
    }
    if (r.answer || r.summary)
      this.enqueue({
        id: r.answerId,
        parentThreadId: r.parentThreadId ?? t.id,
        aiThreadId: t.id,
        channelId: t.channelId,
        body: [
          r.summary &&
            `<details><summary>Work summary</summary>\n\n${r.summary}\n\n</details>`,
          r.answer,
        ]
          .filter(Boolean)
          .join("\n\n"),
        kind: "answer",
        agentName: r.agentName ?? t.harness,
      });
  }
}
