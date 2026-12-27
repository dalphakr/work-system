import { pluginCommands, pluginItem } from "@work-system/protocol/plugins";
import {
  type ProjectFileType,
  projectFileTypesCommand,
} from "@work-system/protocol/projects";
import { callCommand } from "../../api.ts";
import { workspaceOrigin } from "../../registered-workspaces.ts";
import { editorSession, recentCatalog } from "./editor-session.ts";

// Share exactly the same declaration order, folder requirements, and defaults
// with Project Files and Open With. Path eligibility is still recomputed.
export function projectTypesQuery(
  workspace: string,
  member: string,
  projectId: string,
) {
  return {
    queryKey: [
      "plugins",
      workspace,
      member,
      "project-file-types",
      projectId,
      workspaceOrigin(),
    ],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      callCommand(projectFileTypesCommand, { projectId }, signal),
    staleTime: 30_000,
  };
}

export async function projectTypes(
  projectId: string,
  signal?: AbortSignal,
  member?: string,
  refresh = false,
) {
  signal?.throwIfAborted();
  const session = editorSession(member);
  if (!session)
    return callCommand(projectFileTypesCommand, { projectId }, signal);
  const query = projectTypesQuery(session.workspace, session.member, projectId);
  const result = await session.client.fetchQuery(
    refresh ? { ...query, staleTime: 0 } : query,
  );
  session.signal.throwIfAborted();
  signal?.throwIfAborted();
  return result;
}

const handlerCommand = { ...pluginCommands.get, output: pluginItem };

export async function installedHandler(
  { pluginId, releaseId }: ProjectFileType,
  signal?: AbortSignal,
  member?: string,
) {
  signal?.throwIfAborted();
  const session = editorSession(member);
  const read = (signal?: AbortSignal) =>
    callCommand(handlerCommand, { pluginId }, signal);
  const catalog = session && recentCatalog(session, "installed");
  const item =
    catalog?.find(
      (row) => row.id === pluginId && row.activeReleaseId === releaseId,
    ) ??
    (await (session
      ? session.client.fetchQuery({
          queryKey: [
            "plugins",
            session.workspace,
            session.member,
            "file-handler",
            session.origin,
            pluginId,
            releaseId,
          ],
          queryFn: ({ signal }) => read(signal),
          staleTime: 30_000,
        })
      : read(signal)));
  session?.signal.throwIfAborted();
  signal?.throwIfAborted();
  if (!item || item.id !== pluginId || item.activeReleaseId !== releaseId)
    throw new Error("The installed file handler changed.");
  return item;
}
