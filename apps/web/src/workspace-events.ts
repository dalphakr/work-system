import { pluginCommitSha } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";

export const workspaceFileEvent = "work-system:file-event";
export const postedThreadUpdated = "work-system:posted-thread-updated";
export const postedDatabaseChanged = "work-system:posted-database-changed";
const envelope = z.object({
  sequence: z.number().int().positive(),
  type: z.string(),
  payload: z.unknown(),
});
const projectId = z.string().min(1);
const treeChanged = z.object({
  type: z.literal("file.treeChanged"),
  payload: z.object({
    projectId,
    commitSha: pluginCommitSha,
    paths: z.array(relativeFilePath),
  }),
});
const pathChanged = z.object({
  type: z.literal("fileChannel.pathChanged"),
  payload: z.object({
    projectId,
    channelId: z.string().min(1),
    oldPath: relativeFilePath,
    newPath: relativeFilePath,
  }),
});
const scope = z.object({
  workspaceId: z.string().min(1),
  memberId: z.string().min(1),
});
export const postedThreadUpdate = scope.extend({
  threadId: z.string().min(1),
});
const threadUpdatePayload = postedThreadUpdate.pick({ threadId: true });
const databaseChangePayload = z.object({
  rdbId: z.uuid(),
  status: z.enum(["available", "unavailable", "archived"]),
});
export const postedDatabaseChange = scope.extend(databaseChangePayload.shape);
export const workspaceFileChange = z.discriminatedUnion("type", [
  treeChanged.extend(scope.shape),
  pathChanged.extend(scope.shape),
]);

/** Keep the replay cursor across reconnects for one signed-in workspace. */
export function workspaceEventStream(
  identity: z.output<typeof scope>,
  target: EventTarget,
  lifetime: AbortSignal,
) {
  let cursor = 0;
  const heads = new Map<string, string>();
  return {
    get after() {
      return cursor;
    },
    receive(raw: unknown) {
      if (lifetime.aborted || typeof raw !== "string") return;
      const parsed = envelope.safeParse(JSON.parse(raw));
      if (!parsed.success || parsed.data.sequence <= cursor) return;
      const event = parsed.data;
      cursor = event.sequence;
      if (
        event.type === "thread.updated" ||
        event.type === "projects.pull.updated"
      ) {
        const payload = threadUpdatePayload.safeParse(event.payload);
        if (payload.success)
          target.dispatchEvent(
            new CustomEvent(postedThreadUpdated, {
              detail: { ...identity, ...payload.data },
            }),
          );
      }
      if (event.type === "rdb.updated") {
        const payload = databaseChangePayload.safeParse(event.payload);
        if (payload.success)
          target.dispatchEvent(
            new CustomEvent(postedDatabaseChanged, {
              detail: { ...identity, ...payload.data },
            }),
          );
      }
      if (
        event.type === "file.treeChanged" ||
        event.type === "fileChannel.pathChanged"
      ) {
        const detail = workspaceFileChange.safeParse({ ...event, ...identity });
        if (!detail.success) return;
        const change = detail.data;
        if (change.type === "file.treeChanged") {
          const { projectId, commitSha } = change.payload;
          if (heads.get(projectId) === commitSha) return;
          heads.set(projectId, commitSha);
        }
        target.dispatchEvent(
          new CustomEvent(workspaceFileEvent, { detail: change }),
        );
      }
      return event;
    },
  };
}
