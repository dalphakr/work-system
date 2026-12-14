import { z } from "zod";
import type { Session } from "../../feature";
import { chooseLocalFolder, localCommand } from "./client.ts";

export const workspaceFolderInfo = z.object({
  path: z.string(),
  displayPath: z.string(),
  custom: z.boolean(),
});

export type WorkspaceFolderInfo = z.infer<typeof workspaceFolderInfo>;

const scope = (session: Session) => ({
  expectedMemberId: session.member.id,
  expectedWorkspaceId: session.workspace.id,
});

/** Reads this device's workspace folder for non-project agents (v0.1 04, rule 7-1). */
export async function getWorkspaceFolder(
  session: Session,
): Promise<WorkspaceFolderInfo> {
  return workspaceFolderInfo.parse(
    await localCommand("local.agent.workspaceFolder.get", {
      ...scope(session),
      workspaceName: session.workspace.name,
    }),
  );
}

/**
 * Opens the native folder picker and updates this device's workspace folder
 * using the one-time grant (v0.1 04, rule 7-1). Returns `null` when cancelled.
 */
export async function chooseWorkspaceFolder(
  session: Session,
): Promise<WorkspaceFolderInfo | null> {
  const grant = await chooseLocalFolder();
  if (!grant) return null;
  return workspaceFolderInfo.parse(
    await localCommand("local.agent.workspaceFolder.set", {
      ...scope(session),
      grantId: grant.grantId,
    }),
  );
}
