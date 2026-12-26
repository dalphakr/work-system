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
  mentions: z.array(selectedFileMention).default([]),
  files: z
    .array(z.object({ id: z.uuid(), name: z.string(), image: z.boolean() }))
    .default([]),
  issue: z
    .object({
      title: z.string().optional(),
      status: issueStatus,
      priority: issuePriority,
      dueDate: z.string().nullable(),
    })
    .optional(),
});
export type Draft = z.output<typeof draft>;
const memory = new Map<string, Draft>();
const prefix = "ws-mobile:1:";
export function loadDraft(key: string) {
  const saved = memory.get(key);
  if (saved) return saved;
  try {
    const value = draft.safeParse(
      JSON.parse(localStorage.getItem(prefix + key) ?? "null"),
    );
    if (value.success) return value.data;
  } catch {}
  return draft.parse({});
}
export function saveDraft(key: string, state: Draft) {
  const empty =
    !state.body && !state.files.length && !state.issue && !state.mirror;
  if (empty) memory.delete(key);
  else memory.set(key, state);
  try {
    if (empty) localStorage.removeItem(prefix + key);
    else localStorage.setItem(prefix + key, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
export function clearDrafts() {
  memory.clear();
  try {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch {}
}
export function reconcileFiles(
  oldBody: string,
  nextBody: string,
  files: SelectedFileMention[],
  origin: string,
) {
  if (oldBody === nextBody || !files.length) return files;
  const before = fileMentionTokens(oldBody, origin);
  const next = fileMentionTokens(nextBody, origin);
  const selections: SelectedFileMention[] = [];
  for (const file of files) {
    const original = before[file.ordinal];
    const same = next.filter((t) => t.key === original?.key);
    if (
      same.length !== 1 ||
      before.filter((t) => t.key === original?.key).length !== 1
    )
      continue;
    const item = same[0];
    if (item && matchesStoredFileMention(item, file))
      selections.push({ ...file, ordinal: next.indexOf(item) });
  }
  return selections;
}
