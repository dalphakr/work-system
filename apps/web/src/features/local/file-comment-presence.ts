import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FileAddress,
  fileAddress,
} from "@work-system/protocol/file-comments";
import { matchingProjectFileTypes } from "@work-system/protocol/plugins";
import { projectFileTypesCommand } from "@work-system/protocol/projects";
import { z } from "zod";
import { callCommand } from "../../api";
import type { ScreenLocation, Session } from "../../feature";
import { catalogKey } from "../plugins/catalog-data";
import { pluginCommentOrigin } from "../plugins/comment-origin";
import { hasProjectRuntime, LocalCommandError, localCommand } from "./client";
import { readFileTypes } from "./dev-file-types";
import { fileProjectQuery, readRemoteTree } from "./file-data";
import { useRemoteFileEvents } from "./file-events";

type Source = "auto" | "local" | "remote";
export type FileCommentPresence =
  | { state: "unknown" }
  | {
      state: "present" | "missing" | "folder";
      source: "local" | "remote";
      branch: string;
    };

const unknown: FileCommentPresence = { state: "unknown" };
const locationData = fileAddress.extend({
  workingCopy: z.boolean().optional(),
  fileSource: z.enum(["local", "remote"]).optional(),
  ref: z.string().optional(),
  pluginOrigin: pluginCommentOrigin.optional(),
});

function currentAddress(session: Session, location: ScreenLocation) {
  if (location.kind !== "fileComments") return;
  try {
    const { projectId, path, workingCopy, fileSource, ref, pluginOrigin } =
      locationData.parse(JSON.parse(location.id ?? ""));
    if (ref || pluginOrigin?.target.ref) return;
    if (
      pluginOrigin &&
      (pluginOrigin.memberId !== session.member.id ||
        pluginOrigin.workspaceId !== session.workspace.id ||
        pluginOrigin.target.projectId !== projectId ||
        pluginOrigin.target.filePath !== path)
    )
      return;
    const source: Source = pluginOrigin
      ? (pluginOrigin.target.fileSource ?? "remote")
      : (fileSource ??
        (workingCopy === undefined
          ? "auto"
          : workingCopy
            ? "local"
            : "remote"));
    return { projectId, path, source };
  } catch {
    return;
  }
}

const pathInfo = z.object({
  kind: z.enum(["file", "folder", "missing", "unknown"]),
  branch: z.string(),
});

async function localPresence(
  session: Session,
  file: FileAddress,
  signal: AbortSignal,
  auto: boolean,
): Promise<FileCommentPresence | undefined> {
  const input = {
    ...file,
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
  const inspect = async (required?: readonly (readonly string[])[]) => {
    signal.throwIfAborted();
    const info = pathInfo.parse(
      await localCommand("local.files.pathInfo", { ...input, required }),
    );
    signal.throwIfAborted();
    return info;
  };
  const first = await inspect().catch((e: unknown) => {
    if (auto && e instanceof LocalCommandError && e.code === "not_connected")
      return undefined;
    throw e;
  });
  if (!first) return;
  if (!first.branch || first.kind === "unknown") return unknown;
  let kind = first.kind;
  if (kind === "folder") {
    const { types } = await readFileTypes(
      file.projectId,
      signal,
      session.member.id,
    );
    const declarations = types.filter(
      (t) =>
        t.kind === "folder" &&
        file.path.toLowerCase().endsWith(`.${t.extension}`),
    );
    if (declarations.length) {
      const checked = await inspect(declarations.map((t) => t.required));
      if (checked.branch !== first.branch || checked.kind === "unknown")
        return unknown;
      kind = checked.kind;
    }
  }
  return {
    state: kind === "file" ? "present" : kind,
    source: "local",
    branch: first.branch,
  };
}

async function remotePresence(
  file: FileAddress,
  branch: string,
  signal: AbortSignal,
): Promise<FileCommentPresence> {
  const { paths, revision } = await readRemoteTree(file.projectId, signal);
  if (!revision) return unknown;
  if (paths.includes(file.path))
    return { state: "present", source: "remote", branch };
  if (!paths.some((p) => p.startsWith(file.path + "/")))
    return { state: "missing", source: "remote", branch };
  const { types } = await callCommand(
    projectFileTypesCommand,
    { projectId: file.projectId },
    signal,
  );
  const custom =
    matchingProjectFileTypes(types, file.path, "folder", paths).length > 0;
  return { state: custom ? "present" : "folder", source: "remote", branch };
}

export function useFileCommentPresence(
  session: Session,
  location: ScreenLocation,
  { readable, defaultBranch }: { readable: boolean; defaultBranch?: string },
): FileCommentPresence {
  const address = currentAddress(session, location);
  const client = useQueryClient();
  useRemoteFileEvents(session, readable);
  const enabled = !!address && !!defaultBranch && readable;
  const result = useQuery({
    queryKey: [
      ...catalogKey(session),
      "file-comment-presence",
      address?.projectId,
      address?.path,
      address?.source,
      defaultBranch,
    ],
    enabled,
    refetchOnMount: "always",
    refetchInterval:
      address?.source !== "remote" && hasProjectRuntime() ? 2000 : false,
    queryFn: async ({ signal }): Promise<FileCommentPresence> => {
      if (!address || !defaultBranch) return unknown;
      const { projectId, path, source } = address;
      const file = { projectId, path };
      if (source !== "remote" && hasProjectRuntime()) {
        const current = await localPresence(
          session,
          file,
          signal,
          source === "auto",
        );
        if (current) return current;
      }
      if (source === "local") return unknown;
      const observed = await remotePresence(file, defaultBranch, signal);
      const project = fileProjectQuery(session, file.projectId);
      if ((await project.queryFn({ signal })).defaultBranch !== defaultBranch) {
        void client.invalidateQueries({
          queryKey: project.queryKey,
          exact: true,
        });
        return unknown;
      }
      return observed;
    },
  });
  return enabled &&
    result.isFetchedAfterMount &&
    result.isSuccess &&
    result.fetchStatus === "idle"
    ? result.data
    : unknown;
}
