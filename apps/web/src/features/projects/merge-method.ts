import { type MergeMethod, mergeMethod } from "@work-system/protocol/projects";
import { readStorage, writeStorage } from "../../storage.ts";

const storageKey = (workspaceId: string, projectId: string) =>
  JSON.stringify(["merge-method", workspaceId, projectId]);

export function preferredMergeMethod(
  workspaceId: string,
  projectId: string,
  allowed: MergeMethod[],
) {
  const saved = mergeMethod.safeParse(
    readStorage(storageKey(workspaceId, projectId)),
  );
  if (saved.success && allowed.includes(saved.data)) return saved.data;
  return allowed[0];
}

export function saveMergeMethod(
  workspaceId: string,
  projectId: string,
  method: MergeMethod,
) {
  writeStorage(storageKey(workspaceId, projectId), method);
}
