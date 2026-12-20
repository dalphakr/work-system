import { project } from "@work-system/protocol/projects";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";
import type { Mapping } from "./projects.ts";

export const fileExportCommand = "local.files.export";

const writes = new Set([
  fileExportCommand,
  "local.files.create",
  "local.files.copyAttachment",
  "local.files.mkdir",
  "local.files.move",
  "local.files.trash",
  "local.files.restore",
  "local.files.discard",
  "local.files.write",
  "local.saveImage",
  "local.getBaseMerge",
  "local.startBaseMerge",
  "local.completeBaseMerge",
  "local.readBaseMergeFile",
  "local.writeResolution",
]);
export function fileAccessMode(command: string) {
  if (writes.has(command)) return "write";
  if (
    command.startsWith("local.files.") ||
    command === "local.getFileDiff" ||
    command === "local.getPullDiff" ||
    command === "local.getDiff"
  )
    return "read";
}
const access = project.pick({
  id: true,
  repository: true,
  role: true,
  archived: true,
  access: true,
});
const actor = z.object({
  member: z.object({ id: z.string() }),
  workspace: z.object({ id: z.string() }),
});
export async function verifyProjectFileAccess(
  post: (name: string, input: unknown) => Promise<unknown>,
  memberId: string,
  workspaceId: string | undefined,
  mapping: Mapping,
  write: boolean,
) {
  checkSession();
  const me = actor.parse(await post("me.get", {}));
  if (
    me.member.id !== memberId ||
    (workspaceId && me.workspace.id !== workspaceId)
  )
    throw new LocalError("wrong_account", "The desktop account changed.", 403);
  const info = access.parse(
    await post("projects.get", { projectId: mapping.projectId }),
  );
  checkSession();
  if (
    info.id !== mapping.projectId ||
    info.repository.toLowerCase() !== mapping.repository.toLowerCase()
  )
    throw new LocalError(
      "repository_mismatch",
      "The connected folder belongs to a different repository.",
      403,
    );
  if (write && (!info.role || info.archived || info.access !== "granted"))
    throw new LocalError(
      "forbidden",
      "Write access to this project is unavailable.",
      403,
    );
}
