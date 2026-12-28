import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type CachePostLine, cachePostLine } from "@work-system/protocol/cache";
import { offlineMarkdown } from "./cache-conversation.ts";
import {
  type ConversationCache,
  safePathSegment,
} from "./conversation-cache.ts";

import { type RecallOptions, recall } from "./thread-memory.ts";

// The same limits as the server's Context (04 8-6).
const contextLimit = 120000;
const recentThreads = 10;

async function readLines(
  file: string,
  channelId: string,
): Promise<CachePostLine[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const lines = raw.split("\n").flatMap((text) => {
    if (!text.trim()) return [];
    try {
      const found = cachePostLine.safeParse(JSON.parse(text));
      return found.success ? [found.data] : [];
    } catch {
      return [];
    }
  });
  // Resolve tombstones before filtering, never resurrecting an older line.
  return [...new Map(lines.map((p) => [p.id, p])).values()].filter(
    (p) =>
      !p.deleted &&
      p.channel_id === channelId &&
      p.visibility === "public" &&
      !p.ai_thread_id &&
      !p.shared_from &&
      !p.agent,
  );
}

/** The post and the posts it replies to, root first. */
async function threadPosts(
  cache: ConversationCache,
  channelId: string,
  threadId: string,
) {
  const file = await cache.threadFilePath(threadId);
  if (!file) return [];
  const byId = new Map(
    (await readLines(file, channelId)).map((post) => [post.id, post]),
  );
  const chain: CachePostLine[] = [];
  const seen = new Set<string>();
  let id: string | null = threadId;
  while (id) {
    const post = byId.get(id);
    if (!post || seen.has(id)) return [];
    seen.add(id);
    chain.push(post);
    id = post.parent_id;
  }
  return chain.reverse();
}

/** The channel's latest top-level threads, oldest first. */
async function latestThreads(channelDir: string, channelId: string) {
  const threadsDir = join(channelDir, "threads");
  const files = (await readdir(threadsDir).catch(() => [])).filter((file) =>
    file.endsWith(".jsonl"),
  );
  const roots: CachePostLine[] = [];
  // A parent may be withheld. Only the owner of the JSONL file is a root.
  for (const file of files)
    for (const post of await readLines(join(threadsDir, file), channelId))
      if (!post.parent_id && file === `${safePathSegment(post.id)}.jsonl`)
        roots.push(post);
  return roots
    .sort((a, b) => b.posted_at.localeCompare(a.posted_at))
    .slice(0, recentThreads)
    .reverse();
}

const attr = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const omitted = (detail: string, tool: string) =>
  `<omitted read="${tool}">${attr(detail)}</omitted>`;

type Entry = { post: CachePostLine; body: string };

function threadElement({ post, body }: Entry) {
  const values: [string, string | null][] = [
    ["id", post.id],
    ["parent", post.parent_id],
    ["author", post.author],
    ["agent", post.agent],
    ["posted_at", post.posted_at],
    ["updated_at", post.edited_at],
    ["visibility", post.visibility],
    ["type", post.type],
  ];
  const head = values
    .filter((value): value is [string, string] => value[1] !== null)
    .map(([name, value]) => `${name}="${attr(value)}"`)
    .join(" ");
  return `<thread ${head}>\n${body}\n</thread>`;
}

// The 04 8-7 layout, so the run's location goes in front of the channel
// Context as it does online.
function render(summary: string, notes: string[], entries: Entry[]) {
  return [
    '<work_system_context version="1">',
    `<channel_context status="${summary ? "ready" : "unavailable"}">`,
    summary,
    "</channel_context>",
    "<preceding>",
    ...notes,
    ...entries.map(threadElement),
    "</preceding>",
    "</work_system_context>",
  ].join("\n");
}

// No live permissions are available offline. Never walk a share, import
// private/AI history, or treat a partial or sensitive mirror as a public one.
export async function offlineContext(
  cache: ConversationCache,
  channelId: string,
  parentThreadId: string | null,
  options: RecallOptions = {},
): Promise<string | undefined> {
  const channelDir = await cache.channelDirPath(channelId);
  if (!channelDir) return undefined;
  const meta = await cache.readChannelMeta(channelId);
  if (
    meta?.status !== "ready" ||
    meta.type !== "workspace" ||
    meta.id !== channelId
  )
    return undefined;
  const max = Math.min(contextLimit, options.maxCharacters ?? contextLimit);
  const raw = (
    await readFile(join(channelDir, "context.md"), "utf8").catch(() => "")
  ).trim();
  const encoded = attr(offlineMarkdown(raw));
  const summary = encoded.length <= Math.min(8192, max / 3) ? encoded : "";
  const selectedPosts = parentThreadId
    ? await threadPosts(cache, channelId, parentThreadId)
    : await latestThreads(channelDir, channelId);
  const posts = selectedPosts.map((post) => ({
    ...post,
    body: offlineMarkdown(post.body),
  }));
  if ((!summary || parentThreadId) && !posts.length) return undefined;
  const notes: string[] =
    raw && !summary ? [omitted("Channel context", "context_get_channel")] : [];
  const entries = posts.map((post) => ({ post, body: attr(post.body) }));
  if (!parentThreadId) {
    let dropped = 0;
    while (entries.length > 1 && render(summary, notes, entries).length > max) {
      entries.shift();
      dropped++;
    }
    if (dropped) notes.push(omitted(`${dropped} recent`, "thread_list"));
  }
  const full = render(summary, notes, entries);
  if (full.length <= max) return full;
  const sources = entries.map(({ post }) => ({
    post,
    postId: post.id,
    text: post.body,
    role: "user" as const,
  }));
  const note = (n: number) =>
    omitted(`${n} entries in preceding omitted or excerpted`, "thread_get");
  const remaining =
    max - render(summary, [...notes, note(sources.length)], []).length;
  const selected = recall(
    sources,
    remaining,
    options.query ?? "",
    (row) => threadElement({ post: row.post, body: row.text }).length + 1,
    (row, n) => omitted(`${n} characters from ${row.postId}`, "thread_get"),
    attr,
  );
  if (
    !selected.length ||
    (parentThreadId && selected.at(-1)?.postId !== parentThreadId)
  )
    return undefined;
  const count =
    entries.length -
    selected.filter((row) => row.text === attr(row.post.body)).length;
  // Only generated omission elements have markup. Source markup is data.
  const result = render(
    summary,
    [...notes, note(count)],
    selected.map(({ post, text }) => ({
      post,
      body: text,
    })),
  );
  return result.length <= max ? result : undefined;
}
