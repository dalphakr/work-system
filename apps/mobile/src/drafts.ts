import {
  fileMentionTokens,
  matchesStoredFileMention,
} from "@work-system/markdown/file-mentions";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import {
  issuePriority,
  issueStatus,
  selectedFileMention,
} from "@work-system/protocol/projects";
import { z } from "zod";
import type { Session } from "./api";
import {
  eraseDraftStorage,
  persistDraft,
  prepareDraftStorage,
} from "./draft-storage.ts";

export function draftKey(
  origin: string,
  me: Session,
  channel: string,
  parent?: string,
) {
  return JSON.stringify([
    "write",
    origin,
    me.workspace.id,
    me.member.id,
    channel,
    parent ?? null,
  ]);
}
export const draft = z.object({
  body: z.string().max(100000).default(""),
  id: z.uuid().optional(),
  mirror: z.boolean().default(false),
  isPrivate: z.boolean().optional(),
  mentions: z.array(selectedFileMention).default([]),
  files: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        image: z.boolean(),
        size: z.number().optional(),
      }),
    )
    .default([]),
  issue: z
    .object({
      title: z.string().optional(),
      assigneeId: z.string().nullable().optional(),
      status: issueStatus,
      priority: issuePriority,
      dueDate: z.string().nullable(),
    })
    .optional(),
});
export type Draft = z.output<typeof draft>;
// The draft and outbox share one storage write. A crash cannot leave a sent
// message in the next draft, or a cleared draft without its retry identity.
const delivery = z.object({
  id: z.uuid(),
  body: z.string().max(100000),
  file_mentions: z.array(selectedFileMention).optional(),
  issue: draft.shape.issue,
  sendToChannel: z.boolean(),
  channelId: z.string().optional(),
  parentThreadId: z.string().optional(),
  expectedMemberId: z.string(),
  expectedWorkspaceId: z.string(),
  visibility: z.enum(["public", "private"]),
});
export type Delivery = z.output<typeof delivery>;
export type Attempt = { request: Delivery; error?: string; queuedAt?: number };
// Local display metadata is never part of the thread.create payload. Older
// saved drafts have no timestamp and must not be labelled as today's sends.
const stored = draft.extend({
  outbox: z
    .array(
      delivery.extend({ queuedAt: z.number().optional().catch(undefined) }),
    )
    .optional(),
});
const memory = new Map<string, Draft>();
const outboxes = new Map<string, readonly Attempt[]>();
const emptyBox: readonly Attempt[] = [];
const listeners = new Set<() => void>();
export function prepareDrafts() {
  return prepareDraftStorage((key, serialized) => {
    try {
      const value = stored.safeParse(JSON.parse(serialized));
      if (!value.success) return;
      const { outbox, ...state } = value.data;
      if (outbox?.length) {
        outboxes.set(
          key,
          outbox.map(({ queuedAt, ...request }) => ({
            request,
            queuedAt,
            error: "Delivery wasn’t confirmed.",
          })),
        );
      }
      memory.set(key, state);
    } catch {
      /* Isolate malformed legacy entries. */
    }
  });
}
export function loadDraft(key: string) {
  return memory.get(key) ?? draft.parse({});
}
// Only IDs leave the draft store for a publication preview. Recheck
// ancestry with the signed-in session before mentioning pending replies.
export function pendingParents(origin: string, me: Session, channelId: string) {
  const parents = new Set<string>();
  for (const [key, value] of memory) {
    if (
      !value.body &&
      !value.files.length &&
      !value.issue &&
      !outbox(key).length
    )
      continue;
    try {
      const parsed: unknown = JSON.parse(key);
      const parent = Array.isArray(parsed) ? parsed[5] : undefined;
      if (
        typeof parent === "string" &&
        key === draftKey(origin, me, channelId, parent)
      )
        parents.add(parent);
    } catch {
      /* A legacy key cannot establish a parent. */
    }
  }
  return parents;
}
export function outbox(key: string) {
  return outboxes.get(key) ?? emptyBox;
}
export function subscribeOutbox(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function saveDraft(key: string, state: Draft) {
  const pending = outbox(key);
  const empty =
    !state.body &&
    !state.files.length &&
    !state.issue &&
    !state.mirror &&
    !state.isPrivate &&
    !pending.length;
  if (empty) memory.delete(key);
  else memory.set(key, state);
  return persistDraft(
    key,
    empty
      ? null
      : JSON.stringify({
          ...state,
          outbox: pending.map(({ request, queuedAt }) => ({
            ...request,
            queuedAt,
          })),
        }),
  );
}

export function enqueue(
  key: string,
  request: Delivery,
  clear = true,
  queuedAt = Date.now(),
) {
  const entries = outbox(key);
  if (entries.some((item) => item.request.id === request.id)) return false;
  outboxes.set(key, [...entries, { request, queuedAt }]);
  const persisted = saveDraft(key, clear ? draft.parse({}) : loadDraft(key));
  for (const listener of listeners) listener();
  return persisted;
}

// Object identity is intentional. A late result cannot replace a newer
// attempt or repopulate storage after sign-out.
export function settle(key: string, attempt: Attempt, next?: Attempt) {
  const entries = outbox(key);
  if (!entries.includes(attempt)) return false;
  const changed = entries.flatMap((item) =>
    item !== attempt ? [item] : next ? [next] : [],
  );
  if (changed.length) outboxes.set(key, changed);
  else outboxes.delete(key);
  saveDraft(key, loadDraft(key));
  for (const listener of listeners) listener();
  return true;
}
export function clearDrafts() {
  memory.clear();
  outboxes.clear();
  for (const listener of listeners) listener();
  return eraseDraftStorage();
}
export function reconcileFiles(
  oldBody: string,
  nextBody: string,
  files: SelectedFileMention[],
  origin: string,
) {
  if (oldBody === nextBody || !files.length) return files;
  // Edits outside references are by far the most common case during IME
  // input. Only reparse when a change can affect Markdown interpretation.
  if (
    nextBody.startsWith(oldBody) &&
    !/[\\[\]<>`*_~【】]/u.test(nextBody.slice(oldBody.length)) &&
    oldBody.endsWith(")")
  )
    return files;
  const before = fileMentionTokens(oldBody, origin);
  const next = fileMentionTokens(nextBody, origin);
  let prefix = 0,
    suffix = 0;
  const limit = Math.min(oldBody.length, nextBody.length);
  while (prefix < limit && oldBody[prefix] === nextBody[prefix]) prefix++;
  while (
    suffix < limit - prefix &&
    oldBody.at(-suffix - 1) === nextBody.at(-suffix - 1)
  )
    suffix++;
  const byOffset = new Map(next.map((token, i) => [token.start, i]));
  const selections: SelectedFileMention[] = [];
  for (const file of files) {
    const original = before[file.ordinal];
    if (!original) continue;
    const start =
      original.end <= prefix
        ? original.start
        : original.start >= oldBody.length - suffix
          ? original.start + nextBody.length - oldBody.length
          : undefined;
    const ordinal = start === undefined ? undefined : byOffset.get(start);
    if (ordinal === undefined) continue;
    const token = next[ordinal];
    if (token?.key === original.key && matchesStoredFileMention(token, file))
      selections.push({ ...file, ordinal });
  }
  return selections;
}
