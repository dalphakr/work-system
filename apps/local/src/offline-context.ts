import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type CachePostLine, cachePostLine } from "@work-system/protocol/cache";
import type { ConversationCache } from "./conversation-cache.ts";

// The same limits as the server's Context (04 8-6).
const contextLimit = 120000;
const longBody = 20000;
const keptEnds = 9700;
const recentThreads = 10;

async function readLines(file: string): Promise<CachePostLine[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  return raw.split("\n").flatMap((text) => {
    if (!text.trim()) return [];
    try {
      const found = cachePostLine.safeParse(JSON.parse(text));
      return found.success && !found.data.deleted ? [found.data] : [];
    } catch {
      return [];
    }
  });
}

/** The post and the posts it replies to, root first. */
async function threadPosts(cache: ConversationCache, threadId: string) {
  const file = await cache.threadFilePath(threadId);
  if (!file) return [];
  const byId = new Map((await readLines(file)).map((post) => [post.id, post]));
  const chain: CachePostLine[] = [];
  for (
    let post = byId.get(threadId);
    post && !chain.includes(post);
    post = post.parent_id ? byId.get(post.parent_id) : undefined
  )
    chain.unshift(post);
  return chain;
}

/** The channel's latest top-level threads, oldest first. */
async function latestThreads(channelDir: string) {
  const threadsDir = join(channelDir, "threads");
  const files = (await readdir(threadsDir).catch(() => [])).filter((file) =>
    file.endsWith(".jsonl"),
  );
  const roots: CachePostLine[] = [];
  for (const file of files)
    for (const post of await readLines(join(threadsDir, file)))
      if (!post.parent_id) roots.push(post);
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

/**
 * Context for a run started while the server is unreachable (04 13-5). It is
 * assembled from the session cache on this device: the channel Context summary
 * and the same posts the online path reads, the replied thread with its
 * ancestors or the channel's latest threads. Over the limit it drops the
 * oldest latest threads first and then cuts the middle of long bodies, and
 * marks each cut (04 8-6).
 */
export async function offlineContext(
  cache: ConversationCache,
  channelId: string,
  parentThreadId: string | null,
): Promise<string | undefined> {
  const channelDir = await cache.channelDirPath(channelId);
  const summary = channelDir
    ? (
        await readFile(join(channelDir, "context.md"), "utf8").catch(() => "")
      ).trim()
    : "";
  const posts = parentThreadId
    ? await threadPosts(cache, parentThreadId)
    : channelDir
      ? await latestThreads(channelDir)
      : [];
  if (!summary && !posts.length) return undefined;
  const entries: Entry[] = posts.map((post) => ({ post, body: post.body }));
  const notes: string[] = [];
  const fits = () => render(summary, notes, entries).length <= contextLimit;

  let dropped = 0;
  while (!parentThreadId && entries.length && !fits()) {
    entries.shift();
    dropped++;
  }
  if (dropped) notes.push(omitted(`${dropped} recent`, "thread_list"));

  for (const entry of entries) {
    if (fits()) break;
    if (entry.body.length <= longBody) continue;
    const cut = entry.body.length - 2 * keptEnds;
    entry.body =
      entry.body.slice(0, keptEnds) +
      omitted(`${cut} characters from ${entry.post.id}`, "thread_get") +
      entry.body.slice(-keptEnds);
  }

  // A long reply chain keeps the replied post and drops older ancestors.
  let ancestors = 0;
  while (entries.length > 1 && !fits()) {
    entries.shift();
    ancestors++;
  }
  if (ancestors)
    notes.push(omitted(`${ancestors} entries in preceding`, "thread_get"));
  return render(summary, notes, entries);
}
