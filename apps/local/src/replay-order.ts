import type { CacheExportEntry } from "@work-system/protocol/cache";
import type { CacheMessage } from "./conversation-cache.ts";

export type ReplyPair = { promptId: string; answerId: string };

// Swap occupied slots, not sort keys. A partial pair, a duplicate or a
// collision must not move another post, a local event or a boundary.
export function orderReplies<T>(
  rows: T[],
  pairs: readonly ReplyPair[],
  id: (row: T) => string | undefined,
) {
  if (!pairs.length) return rows;
  const positions = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    const key = id(row);
    if (key) positions.set(key, positions.has(key) ? -1 : i);
  }
  const used = new Set<string>();
  for (const { promptId, answerId } of pairs)
    for (const key of [promptId, answerId]) {
      if (used.has(key)) positions.delete(key);
      used.add(key);
    }
  let ordered = rows;
  for (const { promptId, answerId } of pairs) {
    const p = positions.get(promptId),
      a = positions.get(answerId);
    if (p === undefined || a === undefined || a < 0 || a >= p) continue;
    const answer = rows[a],
      prompt = rows[p];
    if (!prompt || !answer) continue;
    if (ordered === rows) ordered = rows.slice();
    ordered[a] = prompt;
    ordered[p] = answer;
  }
  return ordered;
}

// One authenticated download, including the catch-up delta. No evidence
// survives into the disk projection, another request or the offline path.
export class ReplayOrder {
  readonly threadId: string;
  private readonly keys = new Map<
    string,
    { key: string; kind: "prompt" | "answer" | "thread"; edited: boolean }
  >();
  constructor(threadId: string) {
    this.threadId = threadId;
  }
  record(entry: CacheExportEntry) {
    const { post, replayPromptKey: key, agentPostKind: kind } = entry;
    this.keys.delete(post.id);
    if (
      post.ai_thread_id === this.threadId &&
      !post.deleted &&
      post.visibility === "private" &&
      key &&
      (kind === "prompt" ||
        kind === "answer" ||
        (kind === "thread" && post.id === this.threadId))
    )
      this.keys.set(post.id, {
        key,
        kind,
        edited: entry.replayPromptEdited === true,
      });
  }
  originalPrompt(id: string) {
    const entry = this.keys.get(id);
    if (
      entry &&
      !entry.edited &&
      entry.kind === (id === this.threadId ? "thread" : "prompt")
    )
      return entry.key;
  }
  evidence(messages: CacheMessage[], owner: string) {
    const editedPrompts = new Map<string, string>();
    const groups = new Map<string, CacheMessage[]>();
    for (const message of messages) {
      const m = message.metadata;
      const evidence = this.keys.get(m.thread_id);
      // readHistory supplies an author only for this exact exported line.
      if (
        !evidence ||
        m.author !== owner ||
        m.kind !== evidence.kind ||
        m.visibility !== "private" ||
        !m.parent_id ||
        m.shared_from ||
        m.thread_id === this.threadId
      )
        continue;
      // An edit belongs to the prompt alone. Never infer an answer or
      // change ordering from the edit flag.
      if (evidence.edited && message.role === "user" && !m.agent)
        editedPrompts.set(m.thread_id, evidence.key);
      const group = groups.get(evidence.key) ?? [];
      group.push(message);
      groups.set(evidence.key, group);
    }
    const pairs: ReplyPair[] = [];
    for (const group of groups.values()) {
      if (group.length !== 2) continue;
      const p = group.find((m) => m.role === "user")?.metadata;
      const a = group.find((m) => m.role === "assistant")?.metadata;
      if (p && a && p.parent_id === a.parent_id && p.posted_at === a.posted_at)
        pairs.push({ promptId: p.thread_id, answerId: a.thread_id });
    }
    return { pairs, editedPrompts };
  }
}
