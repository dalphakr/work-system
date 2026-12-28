import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { LocalError } from "./http.ts";
import type { PrivateStore, Run } from "./private-store.ts";
import { hash } from "./projects.ts";
import { permissionMode, reasoningEffort } from "./prompt-settings.ts";

export const editRequest = z.strictObject({
  threadId: z.uuid(),
  promptId: z.uuid(),
  requestId: z.uuid(),
  prompt: z.string().trim().min(1).max(80000),
  expectedMemberId: z.string().min(1),
  expectedWorkspaceId: z.string().min(1),
  model: z.string().min(1).max(150).nullish(),
  effort: reasoningEffort.nullish(),
  permissionMode: permissionMode.optional(),
  planMode: z.boolean().optional(),
});
export type EditRequest = z.output<typeof editRequest>;

export function editReceipt(db: DatabaseSync, p: EditRequest) {
  const row = db
    .prepare("SELECT digest,result FROM edited_prompts WHERE request_id=?")
    .get(p.requestId);
  if (!row) return;
  if (row.digest !== hash(JSON.stringify(p)))
    throw new LocalError(
      "conflict",
      "This request already submitted different input.",
      409,
    );
  return z
    .object({
      threadId: z.uuid(),
      runId: z.uuid(),
      answerId: z.uuid(),
      requestId: z.uuid(),
    })
    .parse(JSON.parse(String(row.result)));
}
export function recordEdit(db: DatabaseSync, p: EditRequest, run: Run) {
  db.prepare("INSERT INTO edited_prompts VALUES(?,?,?)").run(
    p.requestId,
    hash(JSON.stringify(p)),
    JSON.stringify({
      threadId: run.threadId,
      runId: run.id,
      answerId: run.answerId,
      requestId: p.requestId,
    }),
  );
}
export function editSource(store: PrivateStore, p: EditRequest) {
  // Main AI threads and side chats use the same boundary (04 4-13, P-157).
  const parent = store.thread(p.threadId);
  const selected = store.runs(parent.id).find((r) => r.promptId === p.promptId);
  const hidden = store.retries.checkpoints.redacted(parent.id);
  if (
    !selected?.endedAt ||
    !selected.settings ||
    store.parentSyncState(parent.id) === "rejected" ||
    store.parentSyncState(selected.promptId) === "rejected" ||
    hidden.has(parent.id) ||
    hidden.has(selected.promptId)
  )
    throw new LocalError(
      "prompt_unavailable",
      "Choose a finished prompt on this device.",
      409,
    );
  // The original settings describe the parent run. Do not offer its grants
  // as defaults when creating the new private thread.
  const { model, effort, planMode } = selected.settings;
  return { parent, selected, settings: { model, effort, planMode } };
}
