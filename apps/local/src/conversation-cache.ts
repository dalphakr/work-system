import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  type CacheChannelContext,
  type CacheChannelMeta,
  type CacheExportEntry,
  type CachePostLine,
  cacheChannelMeta,
  cacheCommands,
  cachePostLine,
} from "@work-system/protocol/cache";
import {
  contextCommands,
  type DataContextLocation,
  dataContextLocation,
} from "@work-system/protocol/context";
import { dataChannelIdPrefixes } from "@work-system/protocol/data-channels";
import { z } from "zod";
import {
  conversationLines,
  hasCacheAddress,
  offlineMarkdown,
} from "./cache-conversation.ts";
import { LocalError } from "./http.ts";
import { hash } from "./projects.ts";
import type { RealtimeEvent } from "./realtime-events.ts";
import type { ReplayOrder } from "./replay-order.ts";

const post = z.object({
  id: z.string(),
  channelId: z.string(),
  parentThreadId: z.string().nullable(),
  rootId: z.string().optional(),
  authorId: z.string().nullable(),
  authorName: z.string().optional(),
  authorAgent: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  publishedAt: z.string().nullish(),
  editedAt: z.string().nullish(),
  deletedAt: z.string().nullable(),
  isPrivate: z.boolean(),
  replyCount: z.number(),
  type: z.enum(["thread", "pr", "activity"]).optional(),
  agentPostKind: z.string().nullish(),
  shared: z.boolean().optional(),
  source: z.object({ id: z.string(), channelId: z.string() }).nullish(),
});
type Post = z.infer<typeof post>;

const root = z.object({
  id: z.uuid(),
  channelId: z.string(),
  projectId: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
});
export type RemoteRoot = z.infer<typeof root>;

// Root discovery is a raw member read. Only the subsequent, authenticated
// channel export can authorize link labels in the actual replay.
function discoveryRoot(item: RemoteRoot): RemoteRoot {
  return { ...item, body: offlineMarkdown(item.body) };
}

const legacyRecord = z.object({
  type: z.literal("message"),
  role: z.enum(["user", "assistant"]),
  content: z.array(
    z.object({ type: z.enum(["input_text", "output_text"]), text: z.string() }),
  ),
  metadata: z.object({
    thread_id: z.string(),
    parent_id: z.string().nullable(),
    author: z.string(),
    agent: z.string().nullable(),
    posted_at: z.string(),
    edited_at: z.string().nullable().optional(),
    visibility: z.enum(["private", "public"]),
    kind: z.string(),
    channel_location: dataContextLocation.optional(),
    shared_from: z.string().nullable().optional(),
    shared_from_location: dataContextLocation.optional(),
  }),
});
export type CacheMessage = z.infer<typeof legacyRecord>;

// A readable source need not be among this device's downloaded channels.
// Keep its viewer-specific location alongside channel metadata, never in JSONL.
const storedChannel = cacheChannelMeta.extend({
  // Older projections can contain answers or summaries with no dependency
  // check. Replace them once before applying incremental changes.
  projection: z.literal(1).optional(),
  shared_roots: z.record(z.string(), z.string()).optional(),
  shared_locations: z
    .record(
      z.string(),
      z.object({
        source: z.string(),
        location: dataContextLocation,
      }),
    )
    .optional(),
});
type StoredChannel = z.infer<typeof storedChannel>;
type SharedLocations = NonNullable<StoredChannel["shared_locations"]>;
type Download = {
  byRoot: Map<string, Map<string, CachePostLine>>;
  context: CacheChannelContext | null;
  authors: Map<string, string>;
  replay?: ReplayOrder;
};

type Call = (name: string, input: unknown) => Promise<unknown>;
type Locations = Map<string, Promise<DataContextLocation | undefined>>;
const prefixes = Object.values(dataChannelIdPrefixes);
const channelContext = contextCommands.getChannel.output.pick({
  channelId: true,
  location: true,
});

const cacheReadme = `# Work System Session Cache

This directory is a read-only local mirror of Work System conversations that
this account can read on this device.

- Do not edit files here. Changes are never synced to the server and will be
  overwritten on the next refresh.
- For current authorized context use Work System MCP \`context_get_thread\`
  with \`threadId\` and \`parts\` (\`preceding\`, \`body\`, or \`following\`).
  For the original Markdown use \`excerpt: { query }\` or \`excerpt: { offset }\`.
  For a share keep the destination post as \`threadId\` and set
  \`excerpt.sourceThreadId\` to the original post. Continue with the same IDs,
  \`version\` and \`nextOffset\` as \`offset\`. If access fails or a version changes,
  do not recover the missing text from cached files or raw conversation tools.
- The mirror may lag behind the server. Read only ready channels. For a session,
  restrict lines to the requested \`ai_thread_id\` and its authorized cutoff.

## Layout

\`\`\`text
README.md
channels/
  {channel-name}--{channel-id}/
    channel.json                 Channel id, name, type, project, parent_channel, status, updated_at
    context.md                   Channel Context summary and covered_until timestamp
    threads/
      {root-thread-id}.jsonl     Root post and every nested reply in posted_at order
\`\`\`

Channel folder names replace characters that are invalid in file names with \`-\`,
followed by \`--\` and the channel ID. Direct messages use the other member's
name, self chat uses \`self\`, and file comment panes use the project identifier
and file path. In \`channel.json\`, \`location\` identifies a data channel.
\`shared_locations\` maps a sharing post ID to its readable source ID and data
location, even if the source channel is not downloaded.

## Thread JSONL Format

Each line in \`threads/{root-thread-id}.jsonl\` is one JSON object (no embedded
newlines), ordered by \`posted_at\`, with \`body\` always last:

\`\`\`json
{"id":"th_07","parent_id":"th_01","channel_id":"ch_3","author":"Jinsu Choi","agent":null,"ai_thread_id":null,"posted_at":"2026-11-27T09:40:00Z","edited_at":null,"visibility":"public","type":"thread","issue":{"id":"PRA-001","status":"In progress"},"shared_from":null,"deleted":false,"body":"Markdown body"}
\`\`\`

- \`agent\`: Agent name for posts written by an agent, or \`null\`.
- \`ai_thread_id\`: Enclosing AI thread ID when the post belongs to an AI thread, or \`null\`.
- \`issue\`: \`{"id":"...","status":"..."}\` when the post is an Issue, or \`null\`.
- \`shared_from\`: Original post ID only when this account can read the original, or \`null\`.
- \`deleted\`: Deleted posts with remaining replies stay as placeholders with \`"deleted":true\` and \`"body":""\`. Deleted posts without replies are omitted.
- Agent answers contain only the final answer text (work logs, tool results, and approvals are omitted).
`;

function unavailable() {
  return new LocalError("not_found", "The conversation is unavailable.", 404);
}

function accessLost(error: unknown) {
  return error instanceof LocalError && [403, 404].includes(error.status);
}

function isUnauthenticated(error: unknown) {
  return (
    error instanceof LocalError &&
    (error.status === 401 || error.code === "unauthenticated")
  );
}

function isCommandUnsupported(error: unknown, commandName: string) {
  if (error instanceof LocalError) {
    return (
      error.code === "unknown_command" ||
      error.code === "command_not_found" ||
      (error.status === 404 && error.message.toLowerCase().includes("command"))
    );
  }
  return (
    error instanceof Error &&
    (error.message === commandName ||
      error.message.toLowerCase().includes("unknown command"))
  );
}

function replaceInvalidPathChars(raw: string) {
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f || '\\/:*?"<>|'.includes(ch)) {
      out += "-";
    } else {
      out += ch;
    }
  }
  return out;
}

export function safePathSegment(raw: string) {
  const cleaned = replaceInvalidPathChars(raw)
    .trim()
    .replace(/^\.+/, "")
    .trim();
  return cleaned || "default";
}

export function sanitizeChannelFolderLabel(raw: string) {
  const replaced = replaceInvalidPathChars(raw)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
  const limited = replaced.slice(0, 100).trim();
  return limited || "channel";
}

export function channelFolderName(
  meta: Pick<CacheChannelMeta, "id" | "name" | "type" | "folder_name">,
) {
  const label = meta.folder_name ?? (meta.type === "self" ? "self" : meta.name);
  return `${sanitizeChannelFolderLabel(label)}--${safePathSegment(meta.id)}`;
}

function channelIdFromFolderName(folder: string): string | null {
  const idx = folder.lastIndexOf("--");
  if (idx < 0) return null;
  const id = folder.slice(idx + 2);
  return id || null;
}

export function serializePostLine(post: CachePostLine): string {
  // 04 13-10: fixed field order with `body` strictly last.
  return JSON.stringify({
    id: post.id,
    parent_id: post.parent_id,
    channel_id: post.channel_id,
    author: post.author,
    agent: post.agent,
    ai_thread_id: post.ai_thread_id,
    posted_at: post.posted_at,
    edited_at: post.edited_at,
    visibility: post.visibility,
    type: post.type,
    issue: post.issue,
    shared_from: post.shared_from,
    deleted: post.deleted,
    body: post.body,
  });
}

function comparePostLines(a: CachePostLine, b: CachePostLine) {
  return (
    Date.parse(a.posted_at) - Date.parse(b.posted_at) ||
    a.id.localeCompare(b.id)
  );
}

// Older servers wrote PostgreSQL timestamps to JSONL. Compare instants across formats.
function compareMessages(a: CacheMessage, b: CacheMessage) {
  return (
    Date.parse(a.metadata.posted_at) - Date.parse(b.metadata.posted_at) ||
    a.metadata.thread_id.localeCompare(b.metadata.thread_id)
  );
}

function formatContextMd(context: CacheChannelContext | null): string {
  if (!context?.summary.trim()) {
    return "# Channel context\n\nCovered until: none\n\nNo channel context summary yet.\n";
  }
  return [
    "# Channel context",
    "",
    `Covered until: ${context.coveredUntil ?? "none"}`,
    `Updated at: ${context.updatedAt}`,
    "",
    context.summary.trimEnd(),
    "",
  ].join("\n");
}

function stripLegacyWorkSummary(text: string) {
  return text.replace(
    /^<details><summary>Work summary<\/summary>\n\n[\s\S]*?\n\n<\/details>(?:\n\n)?/,
    "",
  );
}

function isoDate(raw: string): string {
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed)
    ? new Date(0).toISOString()
    : new Date(parsed).toISOString();
}

function postLineFromLegacyPost(
  p: Post,
  aiThreadId: string | null,
  sourceId: string | null,
): CachePostLine {
  const deleted = p.deletedAt !== null;
  const assistant = p.agentPostKind
    ? p.agentPostKind === "answer"
    : !!p.authorAgent;
  const body = deleted
    ? ""
    : assistant
      ? stripLegacyWorkSummary(p.body)
      : p.body;
  return {
    id: p.id,
    parent_id: p.parentThreadId,
    channel_id: p.channelId,
    author: p.authorName ?? p.authorId ?? "Unknown",
    agent: p.authorAgent ?? (assistant ? "Agent" : null),
    ai_thread_id: aiThreadId,
    posted_at: isoDate(p.publishedAt ?? p.createdAt),
    edited_at: p.editedAt ? isoDate(p.editedAt) : null,
    visibility: p.isPrivate ? "private" : "public",
    type: p.type ?? "thread",
    issue: null,
    shared_from: deleted ? null : sourceId,
    deleted,
    body: offlineMarkdown(body),
  };
}

function cacheMessageFromPostLine(
  line: CachePostLine,
  targetAiThreadId: string,
  hasRepliesInThread: boolean,
  channel: StoredChannel | null,
  authorId: string,
): CacheMessage {
  const shared = channel?.shared_locations?.[line.id];
  // 04 13-13: agent replies in this AI thread are assistant; owner's root/prompts
  // and other members' posts are user. Preserve standalone agent-authored root
  // fixtures that have no child replies.
  const assistant =
    line.agent !== null &&
    (line.id !== targetAiThreadId || !hasRepliesInThread);
  return {
    type: "message",
    role: assistant ? "assistant" : "user",
    content: [
      { type: assistant ? "output_text" : "input_text", text: line.body },
    ],
    metadata: {
      thread_id: line.id,
      parent_id: line.parent_id,
      author: authorId,
      agent: line.agent,
      posted_at: line.posted_at,
      edited_at: line.edited_at,
      visibility: line.visibility,
      kind: assistant
        ? "answer"
        : line.id === targetAiThreadId
          ? "thread"
          : "prompt",
      ...(channel?.location?.channelId === line.channel_id && {
        channel_location: channel.location,
      }),
      shared_from: line.shared_from,
      ...(shared &&
        shared.source === line.shared_from && {
          shared_from_location: shared.location,
        }),
    },
  };
}

async function writeAtomic(filePath: string, content: string) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, content, { flag: "wx", mode: 0o600 });
    await rename(temp, filePath);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

async function directorySize(dir: string): Promise<number> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await directorySize(full);
    } else if (entry.isFile()) {
      total += await stat(full).then(
        (s) => s.size,
        () => 0,
      );
    }
  }
  return total;
}

const listChannelIds = z.array(
  z.object({
    id: z.string(),
    name: z.string().optional(),
    type: z.string().optional(),
  }),
);

export class ConversationCache {
  readonly baseDir: string;
  readonly legacyDir: string;
  readonly dir: string;
  readonly channelsDir: string;
  readonly owner: string;
  readonly workspace?: string;
  readonly call: Call;
  private readonly db?: DatabaseSync;
  closed = false;
  work: Promise<void> = Promise.resolve();
  private inMemoryChosen = new Set<string>();
  private inMemoryUsed = new Set<string>();
  private inMemoryCursor = 0;
  private inMemoryUpdatedAt: string | null = null;
  private inMemoryMigrated = false;
  private lastAutomaticIds = new Set<string>();
  private syncingIds = new Set<string>();
  private projectionEpoch = 0;
  private clearing = 0;
  private backgroundExport?: {
    readyRoots: ReadonlySet<string>;
    readers: Set<Promise<unknown>>;
  };
  // IDs for the just-authorized replay only. A JSONL author is a display
  // name and must never establish the identity of an AI session owner.
  private readonly replayAuthors = new Map<
    string,
    { version: string; id: string; tagged: boolean }
  >();
  // Disk alone, including a copied device profile, cannot grant link access.
  // Retain only digests of link-bearing lines from the last successful read.
  private readonly linkedVersions = new Map<string, string>();
  private threadFiles = new Map<string, string>();
  private channelDirs = new Map<string, string>();
  private onProtocolReady?: () => void;
  private protocolReadyNotified = false;

  constructor(
    dir: string,
    owner: string,
    call: Call,
    workspace?: string,
    db?: DatabaseSync,
  ) {
    this.baseDir = dir;
    this.legacyDir = join(dir, "session-cache");
    this.dir = join(
      dir,
      "cache",
      safePathSegment(workspace ?? "default"),
      safePathSegment(owner),
    );
    this.channelsDir = join(this.dir, "channels");
    this.owner = owner;
    this.workspace = workspace;
    this.call = call;
    this.db = db;
  }

  setOnProtocolReady(callback: () => void) {
    this.onProtocolReady = callback;
  }

  // --- Persistent device-local state (SQLite when attached, in-memory for unit tests) ---

  getCursor(): number {
    if (!this.db) return this.inMemoryCursor;
    const row = this.db
      .prepare("SELECT cursor FROM cache_state WHERE id=1")
      .get();
    return row ? Number(row.cursor ?? 0) : 0;
  }

  private saveState(
    cursor: number,
    updatedAt: string | null,
    migrated?: boolean,
  ) {
    this.inMemoryCursor = cursor;
    this.inMemoryUpdatedAt = updatedAt;
    if (migrated !== undefined) this.inMemoryMigrated = migrated;
    if (!this.db) return;
    const prev = this.db
      .prepare("SELECT migrated FROM cache_state WHERE id=1")
      .get();
    const nextMigrated =
      migrated !== undefined ? (migrated ? 1 : 0) : Number(prev?.migrated ?? 0);
    this.db
      .prepare(
        `INSERT INTO cache_state(id, cursor, updated_at, migrated) VALUES(1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor, updated_at=excluded.updated_at, migrated=excluded.migrated`,
      )
      .run(cursor, updatedAt, nextMigrated);
  }

  updatedAt(): string | null {
    if (!this.db) return this.inMemoryUpdatedAt;
    const row = this.db
      .prepare("SELECT updated_at FROM cache_state WHERE id=1")
      .get();
    return typeof row?.updated_at === "string" ? row.updated_at : null;
  }

  private isMigrated(): boolean {
    if (!this.db) return this.inMemoryMigrated;
    const row = this.db
      .prepare("SELECT migrated FROM cache_state WHERE id=1")
      .get();
    return Number(row?.migrated ?? 0) === 1;
  }

  chosenChannelIds(): string[] {
    if (!this.db) return [...this.inMemoryChosen];
    return this.db
      .prepare(
        "SELECT channel_id FROM cache_chosen_channels ORDER BY channel_id",
      )
      .all()
      .map((r) => String(r.channel_id));
  }

  private saveChosenChannelIds(ids: readonly string[]) {
    const unique = [...new Set(ids)];
    this.inMemoryChosen = new Set(unique);
    if (!this.db) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM cache_chosen_channels").run();
      const stmt = this.db.prepare(
        "INSERT OR IGNORE INTO cache_chosen_channels(channel_id) VALUES(?)",
      );
      for (const id of unique) stmt.run(id);
      this.db.exec("COMMIT");
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private removeChosenChannel(channelId: string) {
    this.inMemoryChosen.delete(channelId);
    if (!this.db) return;
    this.db
      .prepare("DELETE FROM cache_chosen_channels WHERE channel_id=?")
      .run(channelId);
  }

  recordUsedChannel(channelId: string) {
    if (!channelId) return;
    this.inMemoryUsed.add(channelId);
    if (!this.db) return;
    this.db
      .prepare(
        "INSERT OR IGNORE INTO cache_used_channels(channel_id) VALUES(?)",
      )
      .run(channelId);
  }

  usedChannelIds(): string[] {
    const result = new Set(this.inMemoryUsed);
    if (this.db) {
      for (const r of this.db
        .prepare("SELECT channel_id FROM cache_used_channels")
        .all()) {
        result.add(String(r.channel_id));
      }
    }
    return [...result];
  }

  automaticChannelIds(): string[] {
    return [...new Set([...this.lastAutomaticIds, ...this.usedChannelIds()])];
  }

  syncingChannelIds(): string[] {
    return [...this.syncingIds];
  }

  // --- Path resolution ---

  file(id: string): string {
    const known = this.threadFiles.get(id);
    if (known) return known;
    return join(this.legacyDir, `${hash(id)}.jsonl`);
  }

  async threadFilePath(threadId: string): Promise<string | null> {
    const known = this.threadFiles.get(threadId);
    if (known && (await stat(known).catch(() => null))?.isFile()) return known;
    const folders = await readdir(this.channelsDir).catch(() => []);
    for (const folder of folders) {
      const threadsDir = join(this.channelsDir, folder, "threads");
      const exact = join(threadsDir, `${safePathSegment(threadId)}.jsonl`);
      if ((await stat(exact).catch(() => null))?.isFile()) {
        this.threadFiles.set(threadId, exact);
        return exact;
      }
      const files = await readdir(threadsDir).catch(() => []);
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const full = join(threadsDir, file);
        const raw = await readFile(full, "utf8").catch(() => "");
        if (
          raw.includes(`"id":${JSON.stringify(threadId)}`) ||
          raw.includes(`"ai_thread_id":${JSON.stringify(threadId)}`)
        ) {
          this.threadFiles.set(threadId, full);
          return full;
        }
      }
    }
    if (this.isMigrated()) return null;
    const legacy = join(this.legacyDir, `${hash(threadId)}.jsonl`);
    if ((await stat(legacy).catch(() => null))?.isFile()) return legacy;
    return null;
  }

  async channelDirPath(channelId: string): Promise<string | null> {
    const cached = this.channelDirs.get(channelId);
    if (cached && (await stat(cached).catch(() => null))?.isDirectory())
      return cached;
    const suffix = `--${safePathSegment(channelId)}`;
    const folders = await readdir(this.channelsDir).catch(() => []);
    const found = folders.find((f) => f.endsWith(suffix));
    if (!found) return null;
    const full = join(this.channelsDir, found);
    this.channelDirs.set(channelId, full);
    return full;
  }

  async readChannelMeta(channelId: string): Promise<StoredChannel | null> {
    const dir = await this.channelDirPath(channelId);
    if (!dir) return null;
    const raw = await readFile(join(dir, "channel.json"), "utf8").catch(
      () => null,
    );
    if (!raw) return null;
    try {
      const meta = storedChannel.parse(JSON.parse(raw));
      return meta.id === channelId ? meta : null;
    } catch {
      return null;
    }
  }

  async isChannelSyncing(channelId: string): Promise<boolean> {
    if (this.syncingIds.has(channelId)) return true;
    const meta = await this.readChannelMeta(channelId);
    return meta?.status === "syncing";
  }

  private checkProjection(epoch: number) {
    if (this.closed || this.clearing || this.projectionEpoch !== epoch)
      throw new LocalError("session_closed", "The desktop session has ended.");
  }

  // Join the writer queue for a consistent JSONL and metadata pair. A full
  // background export can also admit readers of already reconciled roots.
  private readProjection<T>(id: string | undefined, read: () => Promise<T>) {
    const epoch = this.projectionEpoch;
    const checked = async () => {
      this.checkProjection(epoch);
      const value = await read();
      this.checkProjection(epoch);
      return value;
    };
    const active = this.backgroundExport;
    if (!id || !active?.readyRoots.has(id)) return this.serial(checked);
    const task = checked();
    active.readers.add(task);
    return task.finally(() => active.readers.delete(task));
  }

  // The discovery index is one atomically replaced file. Listing it needs
  // no channel download. Legacy discovery also reads JSONL, so serialize it.
  async roots(): Promise<RemoteRoot[]> {
    const epoch = this.projectionEpoch;
    this.checkProjection(epoch);
    const roots = await this.rootIndex();
    this.checkProjection(epoch);
    if (roots) return roots;
    if (
      this.isMigrated() ||
      !(await stat(join(this.legacyDir, "roots.json")).catch(() => null))
    )
      return [];
    this.checkProjection(epoch);
    return this.readProjection(undefined, () => this.readRoots());
  }

  cachedThread(id: string) {
    return this.readProjection(id, async () => {
      const thread = (await this.readRoots()).find((r) => r.id === id);
      if (!thread) return;
      return { thread, messages: await this.readHistory(id, thread.channelId) };
    });
  }

  private async rootIndex() {
    const raw = await readFile(join(this.dir, ".roots.json"), "utf8").catch(
      () => null,
    );
    return raw === null
      ? undefined
      : z.array(root).parse(JSON.parse(raw)).map(discoveryRoot);
  }

  private async readRoots(): Promise<RemoteRoot[]> {
    const roots = await this.rootIndex();
    if (roots) return roots;
    if (this.isMigrated()) return [];
    // Upgrade fallback: before first refresh completes, preserve legacy roots.
    const legacyRaw = await readFile(
      join(this.legacyDir, "roots.json"),
      "utf8",
    ).catch(() => "[]");
    const candidates = z
      .array(root)
      .parse(JSON.parse(legacyRaw))
      .map(discoveryRoot);
    const verified: RemoteRoot[] = [];
    for (const item of candidates) {
      const [first] = await this.readHistory(item.id, item.channelId);
      if (
        first?.metadata.thread_id === item.id &&
        first.content[0]?.text === item.body
      )
        verified.push(item);
    }
    return verified;
  }

  private async listRemoteRoots() {
    const result = z
      .object({
        threads: z.array(root.extend({ authorId: z.string().nullish() })),
      })
      .parse(await this.call("thread.listAgentRoots", {}));
    return result.threads
      .filter((t) => t.authorId === undefined || t.authorId === this.owner)
      .map((t) => discoveryRoot(root.parse(t)));
  }

  async remoteRoot(id: string) {
    return this.serial(async () => {
      await this.authenticated();
      const current = (await this.listRemoteRoots()).find(
        (thread) => thread.id === id,
      );
      if (!current) await this.forgetConversation(id);
      return current;
    });
  }

  history(id: string, channelId?: string) {
    return this.readProjection(id, () => this.readHistory(id, channelId));
  }

  private async readHistory(
    id: string,
    channelId?: string,
    live = false,
  ): Promise<CacheMessage[]> {
    // Trust the scope from this download, never a tag edited on disk.
    const verified = live && this.replayAuthors.get(id)?.tagged;
    const filePath = await this.threadFilePath(id);
    if (!filePath && verified) throw unavailable();
    if (!filePath) return [];
    const raw = await readFile(filePath, "utf8");
    if (!raw.trim())
      throw new LocalError(
        "cache_incomplete",
        "Conversation download is incomplete.",
        409,
      );
    const lines = raw.split("\n").filter(Boolean);

    const parsedNew: CachePostLine[] = [];
    const parsedLegacy: CacheMessage[] = [];
    for (const line of lines) {
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const asNew = cachePostLine.safeParse(obj);
      if (asNew.success) {
        parsedNew.push(asNew.data);
        continue;
      }
      const asLegacy = legacyRecord.safeParse(obj);
      if (asLegacy.success) {
        parsedLegacy.push(asLegacy.data);
      }
    }

    if (parsedNew.length) {
      if (dirname(filePath) === this.legacyDir) return [];
      const selected = conversationLines(parsedNew, id);
      const root = selected.find((line) => line.id === id);
      if (verified && (!root || root.deleted)) throw unavailable();
      if (!root || root.deleted) return [];
      if (channelId && root.channel_id !== channelId) throw unavailable();
      const meta = await this.readChannelMeta(root.channel_id);
      if (
        !meta ||
        dirname(dirname(filePath)) !== (await this.channelDirPath(meta.id))
      )
        throw unavailable();
      if (meta.status !== "ready")
        throw new LocalError(
          "cache_syncing",
          "Conversation download is incomplete.",
          409,
        );
      const relevant = selected
        .filter((line) => !line.deleted)
        .sort(comparePostLines);
      if (verified && relevant.length !== this.replayAuthors.size)
        throw unavailable();
      return relevant.map((line) => {
        const identity = this.replayAuthors.get(line.id);
        const linked = hasCacheAddress(line.body);
        const version = identity || linked ? hash(serializePostLine(line)) : "";
        if (verified && identity?.version !== version) throw unavailable();
        const authorId = identity?.version === version ? identity.id : "";
        if (linked && this.linkedVersions.get(line.id) !== version)
          line.body = offlineMarkdown(line.body);
        return cacheMessageFromPostLine(
          line,
          id,
          relevant.length > 1,
          meta,
          authorId,
        );
      });
    }

    if (verified) throw unavailable();
    // Before migration the per-account store used one file per root. Never
    // replay unverified assistant content or attach an unrelated legacy file.
    const initial = parsedLegacy.find((m) => m.metadata.thread_id === id);
    if (!initial || initial.metadata.parent_id || initial.role !== "user")
      return [];
    const allowed = new Set([id]);
    return parsedLegacy.sort(compareMessages).filter((message) => {
      const m = message.metadata;
      if (
        message.role !== "user" ||
        m.agent ||
        m.shared_from ||
        m.shared_from_location ||
        (m.thread_id !== id &&
          (!m.parent_id || !allowed.has(m.parent_id) || m.kind === "thread"))
      )
        return false;
      // Old account-local records remain available offline for display.
      // Their author field has no authenticated identity semantics.
      m.author = "";
      for (const part of message.content)
        part.text = offlineMarkdown(part.text);
      allowed.add(m.thread_id);
      return true;
    });
  }

  async size(): Promise<number> {
    const current = await directorySize(this.dir);
    if (current > 0 || this.isMigrated()) return current;
    return directorySize(this.legacyDir);
  }

  async listCachedChannelIds(): Promise<string[]> {
    const folders = await readdir(this.channelsDir).catch(() => []);
    const ids: string[] = [];
    for (const folder of folders) {
      const chId = channelIdFromFolderName(folder);
      if (chId) ids.push(chId);
    }
    return ids.sort();
  }

  // Authenticated restores need the export and the subsequent read to be a
  // single operation. Give them the in-queue methods to avoid self-waiting.
  serial<T>(
    fn: (
      view: Pick<ConversationCache, "history"> & {
        cacheThread(id: string, replay?: ReplayOrder): Promise<Post>;
      },
    ) => Promise<T>,
  ): Promise<T> {
    const task = this.work
      .then(() => {
        if (this.closed)
          throw new LocalError(
            "session_closed",
            "The desktop session has ended.",
          );
        return fn({
          cacheThread: (id, replay) =>
            this.downloadThread(id, undefined, replay),
          history: (id, channelId) => this.readHistory(id, channelId, true),
        });
      })
      .catch(async (error: unknown) => {
        this.linkedVersions.clear();
        if (isUnauthenticated(error)) await this.clearProjection();
        throw error;
      });
    this.work = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  async authenticated() {
    try {
      const me = z
        .object({
          member: z.object({ id: z.string() }),
          workspace: z.object({ id: z.string() }).optional(),
        })
        .parse(await this.call("me.get", {}));
      if (
        me.member.id !== this.owner ||
        (this.workspace && me.workspace?.id !== this.workspace)
      ) {
        throw new LocalError(
          "wrong_account",
          "The desktop account changed.",
          403,
        );
      }
    } catch (error) {
      if (
        isUnauthenticated(error) ||
        (error instanceof LocalError && error.code === "wrong_account")
      ) {
        // 04 13-12: remove session cache when signed out or account changed.
        await this.clearProjection();
      }
      throw error;
    }
  }

  private async clearProjection() {
    this.projectionEpoch++;
    this.replayAuthors.clear();
    this.linkedVersions.clear();
    this.threadFiles.clear();
    this.channelDirs.clear();
    this.syncingIds.clear();
    this.lastAutomaticIds.clear();
    this.db?.prepare("DELETE FROM remote_replies").run();
    this.saveState(0, null, true);
    this.clearing++;
    try {
      await rm(this.dir, { recursive: true, force: true });
      await rm(this.legacyDir, { recursive: true, force: true });
    } finally {
      this.clearing--;
    }
  }

  private async forgetRoots(remove: (root: RemoteRoot) => boolean) {
    const roots = await this.readRoots();
    const kept = roots.filter((row) => !remove(row));
    if (kept.length !== roots.length)
      await writeAtomic(join(this.dir, ".roots.json"), JSON.stringify(kept));
  }

  private async forgetConversation(id: string) {
    this.db
      ?.prepare("DELETE FROM remote_replies WHERE thread_id=? OR id=?")
      .run(id, id);
    await this.forgetRoots((row) => row.id === id);
    const file = await this.threadFilePath(id);
    if (!file) return;
    if (dirname(file) === this.legacyDir) {
      await rm(file, { force: true });
      return;
    }
    const lines = await this.readThreadLines(file);
    const scoped = new Set(conversationLines(lines, id).map((line) => line.id));
    const keep = lines.filter(
      (line) =>
        line.id !== id && line.ai_thread_id !== id && !scoped.has(line.id),
    );
    if (keep.length === lines.length) return;
    const dir = dirname(dirname(file));
    const meta = await this.readChannelMeta(lines[0]?.channel_id ?? "");
    if (!meta || (await this.channelDirPath(meta.id)) !== dir) return;
    this.dropDownloadedReplies([...scoped]);
    const keptIds = new Set(keep.map((line) => line.id));
    for (const line of lines)
      if (!keptIds.has(line.id)) {
        delete meta.shared_locations?.[line.id];
        delete meta.shared_roots?.[line.id];
      }
    await this.writeThreadLines(dir, basename(file, ".jsonl"), keep);
    if (meta.status === "ready")
      await this.writeReadyMeta(dir, meta, meta.shared_locations ?? {});
  }

  private async ensureReadme() {
    if (this.closed) return;
    await writeAtomic(join(this.dir, "README.md"), cacheReadme);
  }

  private async ensureChannelDir(meta: CacheChannelMeta): Promise<string> {
    await mkdir(this.channelsDir, { recursive: true, mode: 0o700 });
    const desiredName = channelFolderName(meta);
    const desiredPath = join(this.channelsDir, desiredName);
    const suffix = `--${safePathSegment(meta.id)}`;
    const existingFolders = await readdir(this.channelsDir).catch(() => []);
    const existing = existingFolders.find((f) => f.endsWith(suffix));
    if (existing && existing !== desiredName) {
      const oldPath = join(this.channelsDir, existing);
      if (!(await stat(desiredPath).catch(() => null))) {
        await rename(oldPath, desiredPath);
        // Update threadFiles cache paths after channel folder rename (04 13-10).
        const oldPrefix = `${oldPath}/`;
        const newPrefix = `${desiredPath}/`;
        for (const [tid, filePath] of this.threadFiles) {
          if (filePath.startsWith(oldPrefix)) {
            this.threadFiles.set(
              tid,
              newPrefix + filePath.slice(oldPrefix.length),
            );
          }
        }
      } else {
        await rm(oldPath, { recursive: true, force: true });
      }
    }
    await mkdir(join(desiredPath, "threads"), { recursive: true, mode: 0o700 });
    this.channelDirs.set(meta.id, desiredPath);
    return desiredPath;
  }

  private async removeChannelDir(channelId: string) {
    await this.forgetRoots((row) => row.channelId === channelId);
    this.db
      ?.prepare(
        "DELETE FROM remote_replies WHERE thread_id IN (SELECT id FROM threads WHERE json_extract(data, '$.channelId')=?)",
      )
      .run(channelId);
    const suffix = `--${safePathSegment(channelId)}`;
    const folders = await readdir(this.channelsDir).catch(() => []);
    for (const folder of folders) {
      if (folder.endsWith(suffix)) {
        const full = join(this.channelsDir, folder);
        await rm(full, { recursive: true, force: true });
        for (const [tid, filePath] of this.threadFiles) {
          if (filePath.startsWith(`${full}/`)) this.threadFiles.delete(tid);
        }
      }
    }
    this.channelDirs.delete(channelId);
    this.syncingIds.delete(channelId);
  }

  private async writeThreadLines(
    channelDir: string,
    rootId: string,
    lines: CachePostLine[],
  ) {
    const filePath = join(
      channelDir,
      "threads",
      `${safePathSegment(rootId)}.jsonl`,
    );
    if (!lines.length || this.threadFiles.has(rootId)) {
      for (const [tid, path] of this.threadFiles)
        if (path === filePath) this.threadFiles.delete(tid);
    }
    if (!lines.length) {
      await rm(filePath, { force: true });
      return;
    }
    const sorted = [...lines].sort(comparePostLines);
    const content = `${sorted.map(serializePostLine).join("\n")}\n`;
    await writeAtomic(filePath, content);
    for (const line of sorted) {
      this.threadFiles.set(line.id, filePath);
    }
  }

  private async readThreadLines(filePath: string): Promise<CachePostLine[]> {
    const raw = await readFile(filePath, "utf8").catch(() => "");
    if (!raw.trim()) return [];
    const lines: CachePostLine[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = cachePostLine.safeParse(JSON.parse(line));
        if (parsed.success) lines.push(parsed.data);
      } catch {
        // Ignore corrupted lines; next export/resync will replace.
      }
    }
    return lines;
  }

  private async writeReadyMeta(
    dir: string,
    meta: StoredChannel,
    shared: SharedLocations,
  ) {
    const next: StoredChannel = {
      ...meta,
      status: "ready",
      shared_locations: Object.keys(shared).length ? shared : undefined,
    };
    await writeAtomic(
      join(dir, "channel.json"),
      `${JSON.stringify(next, null, 2)}\n`,
    );
  }

  private validateEntry(entry: CacheExportEntry, channelId: string) {
    const { post, authorId } = entry;
    if (
      post.channel_id !== channelId ||
      (post.visibility === "private" &&
        authorId !== undefined &&
        authorId !== this.owner)
    )
      throw new LocalError(
        "cache_mismatch",
        "Unexpected conversation scope.",
        409,
      );
  }

  private async exportInBackground(
    channelId: string,
    readyRoots: ReadonlySet<string>,
  ) {
    const readers = new Set<Promise<unknown>>();
    this.backgroundExport = { readyRoots, readers };
    try {
      return await this.exportChannelFull(channelId);
    } finally {
      // Close admission before allowing the next writer to change any file.
      this.backgroundExport = undefined;
      await Promise.allSettled(readers);
    }
  }

  private async exportChannelFull(
    channelId: string,
    expected?: Post,
    replay?: ReplayOrder,
  ) {
    if (this.closed) return null;
    this.syncingIds.add(channelId);
    let cursor: { postedAt: string; id: string } | undefined;
    let lastMeta: CacheChannelMeta | undefined;
    let lastContext: CacheChannelContext | null = null;
    let changeCursor: number | null = null;
    const shared: SharedLocations = {};
    const sharedRoots: Record<string, string> = {};
    const byRoot = new Map<string, Map<string, CachePostLine>>();
    const authors = new Map<string, string>();
    const seenCursors = new Set<string>();

    try {
      do {
        if (this.closed) return null;
        const request = cacheCommands.exportChannel;
        const page = request.output.parse(
          await this.call(request.name, {
            channelId,
            ...(cursor ? { cursor } : {}),
            ...(replay && { replayThreadId: replay.threadId }),
            limit: 200,
          }).catch(async (error: unknown) => {
            if (
              accessLost(error) &&
              !isCommandUnsupported(error, request.name)
            ) {
              await this.removeChannelDir(channelId);
              this.removeChosenChannel(channelId);
            }
            throw error;
          }),
        );
        if (page.channel.id !== channelId) throw unavailable();
        if (!lastMeta) {
          lastMeta = page.channel;
          changeCursor = page.cursor;
          const chDir = await this.ensureChannelDir(lastMeta);
          // 04 13-11: mark channel.json as syncing while download is in progress.
          await writeAtomic(
            join(chDir, "channel.json"),
            `${JSON.stringify({ ...lastMeta, status: "syncing" }, null, 2)}\n`,
          );
        } else {
          lastMeta = page.channel;
        }
        lastContext = page.context;
        for (const entry of page.posts) {
          this.validateEntry(entry, channelId);
          replay?.record(entry);
          if (
            expected?.id === entry.post.id &&
            (entry.post.deleted ||
              (entry.authorId !== undefined &&
                entry.authorId !== expected.authorId) ||
              (entry.agentPostKind !== undefined &&
                entry.agentPostKind !== (expected.agentPostKind ?? null)) ||
              (expected.rootId && entry.rootId !== expected.rootId) ||
              (expected.agentPostKind === "thread" &&
                entry.post.ai_thread_id !== expected.id))
          )
            throw unavailable();
          let map = byRoot.get(entry.rootId);
          if (!map) {
            map = new Map();
            byRoot.set(entry.rootId, map);
          }
          map.set(entry.post.id, entry.post);
          if (
            expected &&
            (entry.post.ai_thread_id === expected.id ||
              entry.post.id === expected.id)
          ) {
            const author =
              entry.authorId ??
              (entry.post.id === expected.id ? expected.authorId : null);
            if (author) authors.set(entry.post.id, author);
            else authors.delete(entry.post.id);
          }
          delete shared[entry.post.id];
          if (entry.post.shared_from) sharedRoots[entry.post.id] = entry.rootId;
          else delete sharedRoots[entry.post.id];
          if (entry.post.shared_from && entry.sharedFromLocation) {
            shared[entry.post.id] = {
              source: entry.post.shared_from,
              location: entry.sharedFromLocation,
            };
          }
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor) {
          const key = `${cursor.postedAt}:${cursor.id}`;
          if (seenCursors.has(key)) throw new Error("Invalid export cursor.");
          seenCursors.add(key);
        }
      } while (cursor);

      if (!lastMeta || this.closed || changeCursor === null) return null;
      const meta: StoredChannel = {
        ...lastMeta,
        projection: 1,
        shared_roots: sharedRoots,
        shared_locations: shared,
      };
      const download: Download = {
        byRoot,
        context: lastContext,
        authors,
        replay,
      };
      // An earlier page may already be stale by the time the last arrives.
      // Reconcile dependencies from the start cursor before marking it ready.
      if (seenCursors.size) {
        const applied = await this.applyChanges(
          new Map([[channelId, meta]]),
          changeCursor,
          download,
        );
        if (applied.revoked.includes(channelId)) throw unavailable();
        if (applied.resync.length)
          throw new LocalError(
            "cache_syncing",
            "Conversation changed during download.",
            409,
          );
        changeCursor = applied.cursor;
      } else await this.authenticated();
      const chDir = await this.ensureChannelDir(meta);
      for (const [id, path] of this.threadFiles)
        if (path.startsWith(`${chDir}/`)) this.threadFiles.delete(id);
      await writeAtomic(
        join(chDir, "context.md"),
        formatContextMd(download.context),
      );

      const keepFiles = new Set<string>();
      for (const [rootId, map] of byRoot) {
        if (this.closed) return null;
        const lines = [...map.values()];
        await this.writeThreadLines(chDir, rootId, lines);
        keepFiles.add(`${safePathSegment(rootId)}.jsonl`);
      }

      const existingThreads = await readdir(join(chDir, "threads")).catch(
        () => [],
      );
      for (const file of existingThreads) {
        if (file.endsWith(".jsonl") && !keepFiles.has(file)) {
          await rm(join(chDir, "threads", file), { force: true });
        }
      }

      this.pruneDownloadedReplies(channelId, byRoot);
      await this.writeReadyMeta(chDir, meta, meta.shared_locations ?? {});
      for (const group of byRoot.values())
        for (const line of group.values()) this.acceptLinks(line);
      if (expected) {
        const current = expected.rootId
          ? byRoot.get(expected.rootId)?.get(expected.id)
          : [...byRoot.values()]
              .map((group) => group.get(expected.id))
              .find(Boolean);
        if (
          !current ||
          current.deleted ||
          (expected.agentPostKind === "thread" &&
            current.ai_thread_id !== expected.id)
        )
          throw unavailable();
        const group =
          byRoot.get(expected.rootId ?? expected.id) ??
          [...byRoot.values()].find((group) => group.has(expected.id));
        if (group) this.setReplayAuthors(expected.id, group.values(), authors);
        return { cursor: changeCursor, current };
      }
      return { cursor: changeCursor, current: undefined };
    } finally {
      this.syncingIds.delete(channelId);
    }
  }

  private acceptLinks(line: CachePostLine) {
    if (!line.deleted && hasCacheAddress(line.body))
      this.linkedVersions.set(line.id, hash(serializePostLine(line)));
  }

  private setReplayAuthors(
    id: string,
    lines: Iterable<CachePostLine>,
    authors: ReadonlyMap<string, string>,
  ) {
    for (const line of lines) {
      const author = authors.get(line.id);
      if (!line.deleted && (line.id === id || line.ai_thread_id === id))
        this.replayAuthors.set(line.id, {
          id: author ?? "",
          tagged: line.ai_thread_id === id,
          version: hash(serializePostLine(line)),
        });
    }
  }

  // A direct restore may finish without the background SQLite mirror running.
  // Prune withdrawn copies immediately, without touching local prompts or runs.
  private pruneDownloadedReplies(
    channelId: string,
    byRoot: Download["byRoot"],
  ) {
    if (!this.db) return;
    const replies = this.db
      .prepare(`SELECT id, thread_id, json_extract(data,'$.body') AS body FROM remote_replies WHERE thread_id IN
      (SELECT id FROM threads WHERE json_extract(data, '$.channelId')=?)`)
      .all(channelId);
    if (!replies.length) return;
    const remove = new Map(replies.map((row) => [String(row.id), row]));
    const kept: CachePostLine[] = [];
    for (const group of byRoot.values())
      for (const line of group.values())
        if (
          !line.deleted &&
          remove.get(line.id)?.thread_id === line.ai_thread_id &&
          remove.get(line.id)?.body === line.body &&
          group.has(line.ai_thread_id ?? "")
        ) {
          remove.delete(line.id);
          kept.push(line);
        }
    this.dropDownloadedReplies([...remove.keys()]);
    this.updateDownloadedParents(kept);
  }

  // A withdrawn parent does not withdraw an independently readable reply.
  // Only reconcile existing copies in this exact AI session, never local runs.
  private updateDownloadedParents(lines: CachePostLine[]) {
    if (!this.db || !lines.length) return;
    this.db
      .prepare(`UPDATE remote_replies
      SET data = json_set(data, '$.parentId', json_extract(p.value, '$[2]'))
      FROM json_each(?) AS p
      WHERE remote_replies.id = json_extract(p.value, '$[0]')
      AND remote_replies.thread_id = json_extract(p.value, '$[1]')
      AND json_extract(data, '$.parentId') IS NOT json_extract(p.value, '$[2]')`)
      .run(
        JSON.stringify(lines.map((p) => [p.id, p.ai_thread_id, p.parent_id])),
      );
  }

  private dropDownloadedReplies(ids: string[]) {
    if (!ids.length || !this.db) return;
    this.db
      .prepare(
        "DELETE FROM remote_replies WHERE id IN (SELECT value FROM json_each(?))",
      )
      .run(JSON.stringify(ids));
  }

  private async applyChanges(
    ready: Map<string, StoredChannel>,
    cursor: number,
    download?: Download,
  ): Promise<{ cursor: number; revoked: string[]; resync: string[] }> {
    const result = cacheCommands.listChanges.output.parse(
      await this.call(cacheCommands.listChanges.name, {
        channelIds: [...ready.keys()],
        ...(download?.replay && { replayThreadId: download.replay.threadId }),
        cursor,
      }),
    );

    await this.authenticated();
    for (const chId of result.revokedChannelIds) {
      if (!ready.has(chId)) continue;
      ready.delete(chId);
      await this.removeChannelDir(chId);
      this.removeChosenChannel(chId);
    }

    // sharedChanges is a snapshot of the visible share links, even on an
    // idle poll. Reconcile removed edges as well as explicit nulls.
    const updates = new Set<string>();
    for (const next of result.channels) {
      const meta = ready.get(next.id);
      if (!meta) continue;
      delete meta.location;
      Object.assign(meta, next);
      updates.add(next.id);
    }
    const links = new Map(result.sharedChanges.map((sc) => [sc.id, sc]));
    for (const entry of result.upsertPosts) {
      const { post, rootId, sharedFromLocation } = entry;
      if (!ready.has(post.channel_id)) continue;
      this.validateEntry(entry, post.channel_id);
      if (download) {
        download.replay?.record(entry);
        if (entry.authorId) download.authors.set(post.id, entry.authorId);
        else download.authors.delete(post.id);
      }
      if (!links.has(post.id) && post.shared_from)
        links.set(post.id, {
          id: post.id,
          rootId,
          channelId: post.channel_id,
          sharedFrom: post.shared_from,
          sharedFromLocation,
        });
    }
    for (const meta of ready.values()) {
      if (result.resyncChannelIds.includes(meta.id)) continue;
      for (const [id, rootId] of Object.entries(meta.shared_roots ?? {})) {
        if (!links.has(id))
          links.set(id, { id, channelId: meta.id, rootId, sharedFrom: null });
      }
    }
    for (const {
      channelId,
      rootId,
      id,
      sharedFrom,
      sharedFromLocation,
    } of links.values()) {
      const meta = ready.get(channelId);
      if (!meta) continue;
      const next =
        sharedFrom && sharedFromLocation
          ? { source: sharedFrom, location: sharedFromLocation }
          : undefined;
      if (
        meta.shared_roots?.[id] === (sharedFrom ? rootId : undefined) &&
        isDeepStrictEqual(meta.shared_locations?.[id], next)
      )
        continue;
      if (sharedFrom) {
        meta.shared_roots ??= {};
        meta.shared_roots[id] = rootId;
      } else delete meta.shared_roots?.[id];
      if (next) {
        meta.shared_locations ??= {};
        meta.shared_locations[id] = next;
      } else delete meta.shared_locations?.[id];
      updates.add(channelId);
    }

    for (const item of result.contexts) {
      if (this.closed) break;
      if (!ready.has(item.channelId)) continue;
      if (download) {
        download.context = item.context;
        continue;
      }
      const chDir = await this.channelDirPath(item.channelId);
      if (!chDir) continue;
      const file = join(chDir, "context.md");
      const content = formatContextMd(item.context);
      if ((await readFile(file, "utf8").catch(() => null)) !== content)
        await writeAtomic(file, content);
    }

    // A newly hidden link changes the body, not the ID. A downloaded reply
    // from an earlier grant must not outlive the projected replacement.
    if (this.db && !download) {
      const replies = result.upsertPosts
        .map((entry) => entry.post)
        .filter(
          (p) =>
            !p.deleted &&
            p.ai_thread_id &&
            p.id !== p.ai_thread_id &&
            ready.has(p.channel_id),
        );
      if (replies.length) {
        this.db
          .prepare(`DELETE FROM remote_replies WHERE id IN (
          SELECT r.id FROM json_each(?) p JOIN remote_replies r ON r.id=json_extract(p.value,'$[0]')
          WHERE json_extract(r.data,'$.body') IS NOT json_extract(p.value,'$[1]'))`)
          .run(JSON.stringify(replies.map((p) => [p.id, p.body])));
        this.updateDownloadedParents(replies);
      }
    }

    // Group post mutations by (channelId, rootId).
    const upsertsByGroup = new Map<string, CacheExportEntry[]>();
    for (const entry of result.upsertPosts) {
      const key = `${entry.post.channel_id}\0${entry.rootId}`;
      const list = upsertsByGroup.get(key) ?? [];
      list.push(entry);
      upsertsByGroup.set(key, list);
    }

    this.dropDownloadedReplies([
      ...result.deletedPosts
        .filter((del) => ready.has(del.channelId))
        .map((del) => del.id),
      ...result.upsertPosts
        .filter(({ post }) => ready.has(post.channel_id) && post.deleted)
        .map(({ post }) => post.id),
    ]);
    const deletesByGroup = new Map<string, Set<string>>();
    const deletesWithoutRoot = new Map<string, Set<string>>();
    for (const del of result.deletedPosts) {
      if (del.rootId) {
        const key = `${del.channelId}\0${del.rootId}`;
        const set = deletesByGroup.get(key) ?? new Set();
        set.add(del.id);
        deletesByGroup.set(key, set);
      } else {
        const set = deletesWithoutRoot.get(del.channelId) ?? new Set();
        set.add(del.id);
        deletesWithoutRoot.set(del.channelId, set);
      }
    }

    const sharedByGroup = new Map<string, Map<string, string | null>>();
    for (const sc of links.values()) {
      const key = `${sc.channelId}\0${sc.rootId}`;
      const map = sharedByGroup.get(key) ?? new Map();
      map.set(sc.id, sc.sharedFrom);
      sharedByGroup.set(key, map);
    }

    const touchedGroups = new Set([
      ...upsertsByGroup.keys(),
      ...deletesByGroup.keys(),
      ...sharedByGroup.keys(),
    ]);

    for (const key of touchedGroups) {
      if (this.closed) break;
      const sep = key.indexOf("\0");
      const channelId = key.slice(0, sep);
      const rootId = key.slice(sep + 1);
      if (!ready.has(channelId)) continue;
      const chDir = await this.channelDirPath(channelId);
      if (!chDir) continue;

      const filePath = join(
        chDir,
        "threads",
        `${safePathSegment(rootId)}.jsonl`,
      );
      const byId = download
        ? (download.byRoot.get(rootId) ?? new Map<string, CachePostLine>())
        : new Map((await this.readThreadLines(filePath)).map((l) => [l.id, l]));
      let dirty = false;

      for (const delId of deletesByGroup.get(key) ?? []) {
        if (byId.delete(delId)) dirty = true;
      }

      for (const entry of upsertsByGroup.get(key) ?? []) {
        if (!isDeepStrictEqual(byId.get(entry.post.id), entry.post)) {
          byId.set(entry.post.id, entry.post);
          dirty = true;
        }
      }

      for (const [postId, nextSharedFrom] of sharedByGroup.get(key) ?? []) {
        const current = byId.get(postId);
        if (current && current.shared_from !== nextSharedFrom) {
          byId.set(postId, { ...current, shared_from: nextSharedFrom });
          dirty = true;
        }
      }

      if (dirty) {
        if (download) download.byRoot.set(rootId, byId);
        else await this.writeThreadLines(chDir, rootId, [...byId.values()]);
      }
    }

    // Handle deletes where rootId was unknown (e.g. hard-deleted row).
    for (const [channelId, ids] of deletesWithoutRoot) {
      if (this.closed) break;
      if (!ready.has(channelId)) continue;
      if (download) {
        for (const group of download.byRoot.values())
          for (const id of ids) group.delete(id);
        continue;
      }
      const chDir = await this.channelDirPath(channelId);
      if (!chDir) continue;
      const files = await readdir(join(chDir, "threads")).catch(() => []);
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const full = join(chDir, "threads", file);
        const lines = await this.readThreadLines(full);
        const kept = lines.filter((l) => !ids.has(l.id));
        if (kept.length !== lines.length) {
          const rootId = file.slice(0, -".jsonl".length);
          await this.writeThreadLines(chDir, rootId, kept);
        }
      }
    }

    for (const id of updates) {
      const meta = ready.get(id);
      if (!meta || this.closed || this.syncingIds.has(id)) continue;
      const dir = await this.ensureChannelDir(meta);
      await this.writeReadyMeta(dir, meta, meta.shared_locations ?? {});
    }
    if (!download && !this.closed)
      for (const { post } of result.upsertPosts)
        if (ready.has(post.channel_id)) this.acceptLinks(post);
    return {
      cursor: result.cursor,
      revoked: result.revokedChannelIds,
      resync: result.resyncChannelIds,
    };
  }

  // --- Legacy fallback helpers (for minimal unit-test mocks without cache.* commands) ---

  async page(name: string, input: Record<string, string>) {
    const posts: Post[] = [];
    let before: string | undefined;
    const cursors = new Set<string>();
    do {
      if (this.closed)
        throw new LocalError(
          "session_closed",
          "The desktop session has ended.",
        );
      const page = z
        .object({ threads: z.array(post), nextBefore: z.string().nullable() })
        .parse(await this.call(name, { ...input, before, limit: 100 }));
      posts.push(...page.threads);
      before = page.nextBefore ?? undefined;
      if (before && cursors.has(before))
        throw new Error("Invalid page cursor.");
      if (before) cursors.add(before);
    } while (before);
    return posts;
  }

  private channelLocation(channelId: string, locations: Locations) {
    if (!prefixes.some((prefix) => channelId.startsWith(prefix)))
      return undefined;
    const previous = locations.get(channelId);
    if (previous) return previous;
    const current = this.call("context.getChannel", { channelId }).then(
      (result) => {
        const { channelId: found, location } = channelContext.parse(result);
        if (
          found !== channelId ||
          (location &&
            (location.channelId !== channelId ||
              (this.workspace && location.rdbId !== this.workspace)))
        )
          throw new LocalError("not_found", "The channel is unavailable.", 404);
        return location;
      },
    );
    locations.set(channelId, current);
    return current;
  }

  cacheThread(id: string): Promise<Post> {
    return this.serial(() => this.downloadThread(id));
  }

  private async downloadThread(
    id: string,
    locations?: Locations,
    replay?: ReplayOrder,
  ) {
    this.replayAuthors.clear();
    this.linkedVersions.clear();
    try {
      const { thread } = z
        .object({ thread: post })
        .parse(await this.call("thread.get", { threadId: id }));
      // Reading a public discussion is independent of who posted it. Only
      // its author can restore an AI session or read a private post.
      const mine = thread.authorId === this.owner;
      if (
        thread.id !== id ||
        thread.deletedAt ||
        (thread.isPrivate && !mine) ||
        (!locations &&
          (thread.agentPostKind
            ? thread.agentPostKind !== "thread" || !mine
            : thread.authorAgent && !mine))
      )
        throw unavailable();

      // A side can live in another root's JSONL. The export, not thread.get
      // or a raw reply list, authorizes projected answers.
      if (!locations && (this.workspace || thread.rootId)) {
        try {
          const snapshot = await this.exportChannelFull(
            thread.channelId,
            thread,
            replay,
          );
          if (!snapshot?.current || this.closed)
            throw new LocalError(
              "session_closed",
              "The desktop session has ended.",
            );
          // A source can be withdrawn between thread.get and the export.
          const { current } = snapshot;
          return {
            ...thread,
            parentThreadId: current.parent_id,
            body: current.body,
            source:
              current.shared_from === thread.source?.id ? thread.source : null,
          };
        } catch (error) {
          if (!isCommandUnsupported(error, cacheCommands.exportChannel.name))
            throw error;
        }
      }
      return await this.legacyThread(thread, locations ?? new Map());
    } catch (error) {
      this.linkedVersions.clear();
      if (isUnauthenticated(error)) await this.clearProjection();
      else if (accessLost(error)) await this.forgetConversation(id);
      throw error;
    }
  }

  private async legacyThread(thread: Post, locations: Locations) {
    const id = thread.id;
    const posts = new Map<string, Post>([[id, thread]]);
    const parents = thread.replyCount ? [id] : [];
    for (const parent of parents) {
      for (const child of await this.page("thread.listReplies", {
        threadId: parent,
      })) {
        if (
          posts.has(child.id) ||
          child.parentThreadId !== parent ||
          child.channelId !== thread.channelId ||
          (child.isPrivate && child.authorId !== this.owner) ||
          child.agentPostKind === "thread"
        )
          continue;
        posts.set(child.id, child);
        if (child.replyCount) parents.push(child.id);
      }
    }
    const location = await this.channelLocation(thread.channelId, locations);
    const existingMeta = await this.readChannelMeta(thread.channelId);
    const shared = { ...existingMeta?.shared_locations };
    // Raw legacy replies have no dependency receipts. A server with workspace
    // or tree metadata cannot establish their safety through listReplies.
    const unverified = !!(
      this.workspace ||
      thread.rootId ||
      [...posts.values()].some((p) => p.shared || p.source)
    );
    const lines: CachePostLine[] = [];
    for (const p of posts.values()) {
      delete shared[p.id];
      if (
        p.deletedAt ||
        (unverified &&
          (p.agentPostKind === "answer" || (!p.agentPostKind && p.authorAgent)))
      )
        continue;
      let sourceId: string | null = null;
      if (p.shared && p.source) {
        try {
          const original = await this.channelLocation(
            p.source.channelId,
            locations,
          );
          if (original)
            shared[p.id] = { source: p.source.id, location: original };
          sourceId = p.source.id;
        } catch (error) {
          if (!accessLost(error)) throw error;
        }
      }
      const aiTag = thread.agentPostKind === "thread" ? thread.id : null;
      lines.push(postLineFromLegacyPost(p, aiTag, sourceId));
    }
    if (this.closed)
      throw new LocalError("session_closed", "The desktop session has ended.");
    if (this.workspace) await this.authenticated();
    await this.ensureReadme();
    const meta: CacheChannelMeta = existingMeta ?? {
      id: thread.channelId,
      name: thread.channelId,
      type: "workspace",
      project: null,
      parent_channel: null,
      status: "ready",
      updated_at: new Date().toISOString(),
    };
    const chDir = await this.ensureChannelDir(meta);
    const rootId = thread.rootId ?? thread.id;
    const file = join(chDir, "threads", `${safePathSegment(rootId)}.jsonl`);
    const previous = await this.readThreadLines(file);
    const nextIds = new Set(lines.map((line) => line.id));
    this.dropDownloadedReplies(
      conversationLines(previous, id, thread.channelId)
        .filter((line) => !nextIds.has(line.id))
        .map((line) => line.id),
    );
    // A partial refresh may replace only its own session. Never overwrite a
    // sibling or keep a removed answer inside the replaced branch.
    for (const line of previous) {
      if (
        line.id === id ||
        line.ai_thread_id === id ||
        posts.has(line.id) ||
        (rootId === id && !line.ai_thread_id)
      ) {
        if (!posts.has(line.id)) delete shared[line.id];
      } else lines.push(line);
    }
    await this.writeThreadLines(chDir, rootId, lines);
    await rm(join(chDir, "context.md"), { force: true });
    await this.writeReadyMeta(
      chDir,
      { ...meta, location, projection: undefined, shared_roots: undefined },
      shared,
    );
    this.setReplayAuthors(
      id,
      lines,
      new Map(
        [...posts.values()].flatMap((p) =>
          p.authorId ? [[p.id, p.authorId] as const] : [],
        ),
      ),
    );
    return { ...thread, body: offlineMarkdown(thread.body) };
  }

  private async legacyRefresh(used: string[], latest: RemoteRoot[]) {
    await this.ensureReadme();
    const allowed = new Set(latest.map((t) => t.id));
    for (const channelId of new Set(used)) {
      try {
        for (const p of await this.page("thread.listInChannel", { channelId }))
          if (!p.deletedAt) allowed.add(p.id);
      } catch (e) {
        if (!accessLost(e)) throw e;
      }
    }
    if (this.closed) return;
    await writeAtomic(join(this.dir, ".roots.json"), JSON.stringify(latest));

    // Remove thread files that are no longer allowed.
    const folders = await readdir(this.channelsDir).catch(() => []);
    for (const folder of folders) {
      // Old servers don't report individual share revocations. Rebuild the
      // location index only from the posts this account can still download.
      const channelId = channelIdFromFolderName(folder);
      const meta = channelId && (await this.readChannelMeta(channelId));
      await rm(join(this.channelsDir, folder, "context.md"), { force: true });
      if (meta) {
        await this.writeReadyMeta(
          join(this.channelsDir, folder),
          {
            ...meta,
            location: undefined,
            projection: undefined,
            shared_roots: undefined,
          },
          {},
        );
      }
      const threadsDir = join(this.channelsDir, folder, "threads");
      const files = await readdir(threadsDir).catch(() => []);
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;
        const tid = file.slice(0, -".jsonl".length);
        const rows = await this.readThreadLines(join(threadsDir, file));
        const retained = rows.filter((row) =>
          allowed.has(row.ai_thread_id ?? tid),
        );
        if (retained.length !== rows.length || !retained.length)
          await this.writeThreadLines(
            join(this.channelsDir, folder),
            tid,
            retained,
          );
      }
    }

    const locations: Locations = new Map();
    for (const id of allowed) {
      if (this.closed) return;
      try {
        await this.downloadThread(id, locations);
      } catch (e) {
        if (!accessLost(e)) throw e;
        // downloadThread removed just this inaccessible conversation.
      }
    }
    await rm(this.legacyDir, { recursive: true, force: true }).catch(() => {});
    this.saveState(this.getCursor(), new Date().toISOString(), true);
  }

  // --- Main refresh & chosen channels API (04 13-11, 13-12) ---

  private async discoverAutomaticChannels(
    used: readonly string[],
    roots: readonly RemoteRoot[],
  ): Promise<{ automatic: Set<string>; serverSupportsChannels: boolean }> {
    const automatic = new Set<string>();
    for (const id of used) automatic.add(id);
    for (const id of this.usedChannelIds()) automatic.add(id);
    for (const r of roots) automatic.add(r.channelId);

    let serverSupportsChannels = false;
    try {
      const joined = listChannelIds.parse(
        await this.call("channel.list", { joinedOnly: true }),
      );
      serverSupportsChannels = true;
      for (const ch of joined) automatic.add(ch.id);
    } catch (e) {
      if (isUnauthenticated(e)) throw e;
      if (!isCommandUnsupported(e, "channel.list")) throw e;
    }

    const direct = cacheCommands.listDirectChannels;
    try {
      const ids = direct.output.parse(await this.call(direct.name, {}));
      serverSupportsChannels = true;
      for (const id of ids) automatic.add(id);
    } catch (e) {
      if (isUnauthenticated(e) || !isCommandUnsupported(e, direct.name))
        throw e;
      // Older servers only expose the open conversations.
      try {
        const dms = listChannelIds.parse(await this.call("dm.list", {}));
        serverSupportsChannels = true;
        for (const dm of dms) automatic.add(dm.id);
      } catch (error) {
        if (isUnauthenticated(error) || !isCommandUnsupported(error, "dm.list"))
          throw error;
      }
    }

    this.lastAutomaticIds = new Set(automatic);
    return { automatic, serverSupportsChannels };
  }

  async refresh(used: string[] = []) {
    return this.serial(async () => {
      this.replayAuthors.clear();
      this.linkedVersions.clear();
      await this.authenticated();
      const latest = await this.listRemoteRoots();

      if (!this.workspace) {
        await this.legacyRefresh(used, latest);
        return;
      }

      const { automatic, serverSupportsChannels } =
        await this.discoverAutomaticChannels(used, latest);
      const chosen = new Set(this.chosenChannelIds());
      const targets = new Set([...automatic, ...chosen]);

      if (!serverSupportsChannels && !targets.size) {
        await this.legacyRefresh(used, latest);
        return;
      }

      // Probe whether server supports `cache.exportChannel` / `cache.listChanges`.
      let supportsNewProtocol = true;
      let protocolConfirmed = false;
      await this.authenticated();
      await this.ensureReadme();
      await writeAtomic(join(this.dir, ".roots.json"), JSON.stringify(latest));

      const existingIds = await this.listCachedChannelIds();
      const ready = new Map<string, StoredChannel>();
      const needsExport: string[] = [];

      for (const chId of targets) {
        const meta = await this.readChannelMeta(chId);
        if (meta?.projection && meta.status === "ready") ready.set(chId, meta);
        else needsExport.push(chId);
      }

      // Remove cached folders for channels no longer in target set (04 13-11, 13-12).
      for (const chId of existingIds) {
        if (!targets.has(chId)) {
          await this.removeChannelDir(chId);
        }
      }

      let nextCursor = this.getCursor();
      let minExportCursor: number | null = null;

      // Apply incremental changes to already-ready channels first.
      if (ready.size && nextCursor > 0) {
        try {
          const applied = await this.applyChanges(ready, nextCursor);
          protocolConfirmed = true;
          nextCursor = Math.max(nextCursor, applied.cursor);
          for (const chId of applied.resync) {
            if (!needsExport.includes(chId)) needsExport.push(chId);
          }
        } catch (e) {
          if (isUnauthenticated(e)) throw e;
          if (isCommandUnsupported(e, cacheCommands.listChanges.name)) {
            supportsNewProtocol = false;
          } else {
            throw e;
          }
        }
      } else if (ready.size && nextCursor === 0) {
        for (const chId of ready.keys()) needsExport.push(chId);
      }

      if (!supportsNewProtocol) {
        await this.legacyRefresh(used, latest);
        return;
      }

      // Only the current member's roots in channels reconciled above can be
      // read concurrently. A ready file awaiting resync is not sufficient.
      const readyRoots = new Set<string>();
      if (needsExport.length) {
        for (const id of needsExport) ready.delete(id);
        for (const r of latest)
          if (ready.has(r.channelId)) readyRoots.add(r.id);
      }
      for (const chId of needsExport) {
        if (this.closed) return;
        try {
          const exportCursor =
            (await this.exportInBackground(chId, readyRoots))?.cursor ?? null;
          protocolConfirmed = true;
          if (exportCursor !== null) {
            minExportCursor =
              minExportCursor === null
                ? exportCursor
                : Math.min(minExportCursor, exportCursor);
          }
        } catch (e) {
          if (isUnauthenticated(e)) throw e;
          if (isCommandUnsupported(e, cacheCommands.exportChannel.name)) {
            await this.legacyRefresh(used, latest);
            return;
          }
          if (accessLost(e)) {
            await this.removeChannelDir(chId);
            this.removeChosenChannel(chId);
            continue;
          }
          throw e;
        }
      }

      if (minExportCursor !== null) {
        nextCursor =
          nextCursor === 0
            ? minExportCursor
            : Math.min(nextCursor, minExportCursor);
      }

      // If no channels needed export or listChanges yet (e.g. brand-new empty workspace),
      // still advance cursor via empty listChanges if available.
      if (nextCursor === 0 && !targets.size) {
        try {
          const probe = cacheCommands.listChanges.output.parse(
            await this.call(cacheCommands.listChanges.name, {
              channelIds: [],
              cursor: 0,
            }),
          );
          protocolConfirmed = true;
          nextCursor = probe.cursor;
        } catch (e) {
          if (isUnauthenticated(e)) throw e;
          if (!isCommandUnsupported(e, cacheCommands.listChanges.name)) throw e;
        }
      }

      // Remove legacy session-cache folder once upgraded cleanly (no stale/revoked files left).
      if (!this.isMigrated()) {
        await rm(this.legacyDir, { recursive: true, force: true }).catch(
          () => {},
        );
      }

      if (!this.closed) {
        this.saveState(nextCursor, new Date().toISOString(), true);
        if (protocolConfirmed && !this.protocolReadyNotified) {
          this.protocolReadyNotified = true;
          this.onProtocolReady?.();
        }
      }
    });
  }

  async setChosenChannels(
    channelIds: readonly string[],
    used: string[] = [],
  ): Promise<{ chosenChannelIds: string[]; syncingChannelIds: string[] }> {
    const auto = new Set([
      ...this.lastAutomaticIds,
      ...used,
      ...this.usedChannelIds(),
    ]);
    const filtered = [...new Set(channelIds)].filter((id) => !auto.has(id));
    this.saveChosenChannelIds(filtered);
    await this.refresh(used);
    return {
      chosenChannelIds: this.chosenChannelIds(),
      syncingChannelIds: this.syncingChannelIds(),
    };
  }

  isRelevantEvent(event: RealtimeEvent): boolean {
    const t = event.type;
    return (
      t.startsWith("thread.") ||
      t.startsWith("channel.") ||
      t.startsWith("context.channel") ||
      t.startsWith("projects.") ||
      t.startsWith("issue.") ||
      t.startsWith("dm.") ||
      t.startsWith("rdb.") ||
      t.startsWith("member.")
    );
  }

  clear() {
    return this.serial(() => this.clearProjection());
  }

  resumeAfterFailedSignOut() {
    this.closed = false;
    this.protocolReadyNotified = false;
  }

  async clearForSignOut() {
    this.closed = true;
    // Finish any in-flight atomic rename before removing the account directory.
    await this.work;
    await this.clearProjection();
  }
}
