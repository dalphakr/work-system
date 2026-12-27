import type { BigIntStats } from "node:fs";
import { fileCommands, project } from "@work-system/protocol/projects";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";
import type { Mapping } from "./projects.ts";

export function fileStamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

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
  const input = { projectId: mapping.projectId };
  const wrongAccount = () =>
    new LocalError("wrong_account", "The desktop account changed.", 403);
  if (!write) {
    // Resolve actor and project together at each boundary. Never reuse a
    // decision across operations or across the actual disk read.
    const command = fileCommands.verifyAccess;
    try {
      const info = command.output.parse(await post(command.name, input));
      checkSession();
      if (
        info.memberId !== memberId ||
        (workspaceId && info.workspaceId !== workspaceId)
      )
        throw wrongAccount();
      checkRepository(mapping, info);
      return;
    } catch (error) {
      // Older servers only know the two separate checks. A hidden project
      // also returns 404, so only fall back on the missing command itself.
      if (
        !(
          error instanceof LocalError &&
          error.status === 404 &&
          error.code === "not_found" &&
          error.message === "Command not found."
        )
      )
        throw error;
    }
  }
  const me = actor.parse(await post("me.get", {}));
  if (
    me.member.id !== memberId ||
    (workspaceId && me.workspace.id !== workspaceId)
  )
    throw wrongAccount();
  const info = access.parse(await post("projects.get", input));
  checkSession();
  checkRepository(mapping, info);
  if (write && (!info.role || info.archived || info.access !== "granted"))
    throw new LocalError(
      "forbidden",
      "Write access to this project is unavailable.",
      403,
    );
}

function checkRepository(
  mapping: Mapping,
  info: { id: string; repository: string },
) {
  if (
    info.id !== mapping.projectId ||
    info.repository.toLowerCase() !== mapping.repository.toLowerCase()
  )
    throw new LocalError(
      "repository_mismatch",
      "The connected folder belongs to a different repository.",
      403,
    );
}
