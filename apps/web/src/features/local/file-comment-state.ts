import { useQuery } from "@tanstack/react-query";
import {
  type FileAddress,
  type FileAnchor,
  fileCommentCommands,
} from "@work-system/protocol/file-comments";
import { fileCommands } from "@work-system/protocol/projects";
import { CommandError, callCommand } from "../../api";
import type { Session } from "../../feature";
import { createUuid } from "../../uuid";
import {
  originalCommentPath,
  resolveRenamedCommentPath,
} from "./file-comment-address";
import { fileTreeQuery } from "./file-data";
import { useRemoteFileEvents } from "./file-events";
import type { QuoteIndex } from "./quote-index";

export const addressKey = (s: Session, f: FileAddress) =>
  JSON.stringify([s.workspace.id, s.member.id, f.projectId, f.path]);
export const commentKey = (s: Session, f: FileAddress) => [
  "file-comments",
  addressKey(s, f),
];
function readErrors(query: {
  error: Error | null;
  isFetchedAfterMount: boolean;
}) {
  return {
    error: query.error,
    currentError: query.isFetchedAfterMount ? query.error : null,
  };
}
export function useFileCommentAddress(
  s: Session,
  f: FileAddress,
  workingCopy: boolean,
) {
  useRemoteFileEvents(s, workingCopy);
  const tree = useQuery({
    ...fileTreeQuery(s, f.projectId),
    enabled: workingCopy && !!f.projectId,
  });
  const localFile =
    workingCopy && tree.data?.local && tree.data.paths.includes(f.path);
  const revision =
    tree.data?.branch && tree.data.branch !== "HEAD"
      ? tree.data.branch
      : tree.data?.headSha;
  const localDraftSource =
    localFile && tree.data?.folderPath && revision
      ? { folder: tree.data.folderPath, revision }
      : undefined;
  const source = {
    localFile,
    localDraftSource,
    localSourceChecked: tree.isFetchedAfterMount,
  };
  const original =
    workingCopy && tree.data?.local
      ? originalCommentPath(tree.data, f.path)
      : undefined;
  const resolved = useQuery({
    queryKey: [
      "file-comment-address",
      s.workspace.id,
      s.member.id,
      f.projectId,
      f.path,
      original,
    ],
    enabled: !!original,
    queryFn: ({ signal }) =>
      original
        ? resolveRenamedCommentPath(
            f,
            original,
            (address) => callCommand(fileCommentCommands.get, address, signal),
            async () =>
              (
                await callCommand(
                  fileCommands.listTree,
                  { projectId: f.projectId },
                  signal,
                )
              ).paths,
          )
        : Promise.resolve(f),
  });
  if (workingCopy) {
    if (tree.error || !tree.data)
      return {
        data: undefined,
        ...source,
        ...readErrors(tree),
        refetch: tree.refetch,
        isFetching: tree.isFetching,
      };
    if (original)
      return {
        data: resolved.isError ? undefined : resolved.data,
        ...source,
        ...readErrors(resolved),
        refetch: resolved.refetch,
        isFetching: resolved.isFetching,
      };
  }
  return {
    data: f,
    ...source,
    error: null,
    currentError: null,
  };
}
export function useFileComments(
  s: Session,
  f: FileAddress,
  workingCopy = false,
  expectedChannelId?: string,
) {
  const resolved = useFileCommentAddress(s, f, workingCopy);
  const address = resolved.data;
  const q = useQuery({
    queryKey: [
      ...commentKey(s, address ?? f),
      ...(expectedChannelId ? [expectedChannelId] : []),
    ],
    enabled: !!address,
    queryFn: async ({ signal }) => {
      const info = await callCommand(
        fileCommentCommands.get,
        address ?? f,
        signal,
      );
      if (expectedChannelId && info.channelId !== expectedChannelId)
        throw new CommandError(
          "not_found",
          "File discussion unavailable.",
          404,
        );
      return info;
    },
    ...(expectedChannelId && { refetchOnMount: "always" as const }),
    refetchInterval: 2000,
  });
  return {
    ...q,
    address,
    localFile: resolved.localFile,
    localDraftSource: resolved.localDraftSource,
    localSourceChecked: resolved.localSourceChecked,
    data:
      address && (!expectedChannelId || q.isFetchedAfterMount)
        ? q.data
        : undefined,
    // Retry the failed lookup before attempting to read comments at its address.
    retryRead: resolved.error
      ? resolved.refetch
      : address
        ? q.refetch
        : undefined,
    retryingRead: resolved.error ? resolved.isFetching : q.isFetching,
    error: resolved.error ?? q.error,
    currentError:
      resolved.currentError ??
      (address && q.isFetchedAfterMount ? q.error : null),
    isPending: !address || q.isPending,
  };
}
const drafts = new Map<
  string,
  { key: string; anchor: FileAnchor; draftKey?: string }
>();
export function rememberQuote(
  key: string,
  anchor: FileAnchor,
  draftKey?: string,
) {
  const token = createUuid();
  drafts.set(token, { key, anchor, draftKey });
  if (drafts.size > 64) {
    const oldest = drafts.keys().next();
    if (!oldest.done) drafts.delete(oldest.value);
  }
  return token;
}
export function draftQuote(key: string, token?: string, draftKey?: string) {
  const entry = token ? drafts.get(token) : undefined;
  return entry?.key === key && (!draftKey || entry.draftKey === draftKey)
    ? entry.anchor
    : null;
}
export function forgetQuote(token?: string) {
  if (token) drafts.delete(token);
}
const surfaces = new Map<string, Map<symbol, QuoteIndex>>();
const subscribers = new Set<() => void>();
export function subscribeSurfaces(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
export function surface(key: string) {
  return surfaces.get(key)?.values().next().value ?? null;
}
export function publishSurface(
  key: string,
  id: symbol,
  index: QuoteIndex | null,
) {
  const group = surfaces.get(key) ?? new Map<symbol, QuoteIndex>();
  if (index) group.set(id, index);
  else group.delete(id);
  if (group.size) surfaces.set(key, group);
  else surfaces.delete(key);
  for (const fn of subscribers) fn();
}

export function jumpToQuote(scope: string, threadId: string) {
  return !window.dispatchEvent(
    new CustomEvent("work-system:file-quote", {
      cancelable: true,
      detail: { scope, threadId },
    }),
  );
}
