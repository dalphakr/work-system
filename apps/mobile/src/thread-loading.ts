import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import {
  type Issue,
  issueCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import type { Channel, CommandOutput, Thread } from "./api";
import { isDirect, nameOf } from "./navigation";

type Source = Pick<
  Thread,
  | "id"
  | "channelId"
  | "type"
  | "deletedAt"
  | "isPrivate"
  | "isIssue"
  | "parentThreadId"
>;

export function threadPlace(channel: Channel, memberId: string) {
  if (channel.type === "file") return channel.name.split("/").at(-1);
  if (isDataChannel(channel.type)) return channel.name;
  return (isDirect(channel) ? "" : "# ") + nameOf(channel, memberId);
}

export function threadContext(
  channel: Channel,
  project: string | undefined,
  memberId: string,
  workspace: string,
) {
  return [
    project ??
      (!isDirect(channel) && !channel.projectId ? workspace : undefined),
    threadPlace(channel, memberId),
  ]
    .filter(Boolean)
    .join(" › ");
}

// A cold route only has a thread ID. Reuse fresh, public metadata from the
// same workspace without opening another route or exposing cached bodies.
export function loadingThread(
  client: QueryClient,
  threadId: string,
  detail?: Source,
):
  | {
      identifier?: string;
      issue: boolean;
      showIssues: boolean;
      channel?: Channel;
      project?: string;
    }
  | undefined {
  const lifetime = client.getDefaultOptions().queries?.staleTime;
  const fresh = typeof lifetime === "number" ? lifetime : 0;
  function read<T>(key: readonly unknown[]) {
    const state = client.getQueryState<T>(key);
    if (
      state?.status === "success" &&
      !state.isInvalidated &&
      Date.now() - state.dataUpdatedAt < fresh
    )
      return state.data;
  }
  function fromChannel() {
    const feeds = client.getQueriesData<
      InfiniteData<CommandOutput<typeof c.listThreads>>
    >({
      queryKey: ["chat", c.listThreads.name],
      predicate: (q) => q.state.status === "success" && !q.isStaleByTime(fresh),
    });
    for (const [key, feed] of feeds) {
      for (const page of feed?.pages ?? []) {
        const row = page.threads.find((item) => item.id === threadId);
        if (row && row.channelId === key[2] && !row.parentThreadId) return row;
      }
    }
  }
  // My issues and Project issues know the identifier but carry no channel.
  // Never infer a channel from the project's default or from a previous visit.
  function fromIssues() {
    const issueKey = ["chat", issueCommands.get.name, { threadId }];
    if (client.getQueryState(issueKey))
      return read<CommandOutput<typeof issueCommands.get>>(issueKey);
    const lists = client.getQueriesData<InfiniteData<{ issues: Issue[] }>>({
      queryKey: ["chat", issueCommands.list.name],
      predicate: (q) => q.state.status === "success" && !q.isStaleByTime(fresh),
    });
    for (const [, list] of lists) {
      for (const page of list?.pages ?? []) {
        const item = page.issues.find((row) => row.threadId === threadId);
        if (item) return item;
      }
    }
  }
  const post = detail ?? fromChannel();
  const issue = !post || post.isIssue ? fromIssues() : undefined;
  if (!post && issue?.threadId === threadId && issue.isPrivate === false)
    return { identifier: issue.identifier, issue: true, showIssues: true };
  if (
    !post ||
    post.id !== threadId ||
    post.isPrivate ||
    post.deletedAt ||
    post.parentThreadId
  )
    return;
  const channelKey = ["chat", c.getChannel.name, { channelId: post.channelId }];
  const channel = read<Channel>(channelKey);
  // A denied or invalidated channel must not fall back to a directory hit.
  const cached = client.getQueryState(channelKey);
  if (!channel && cached && cached.status !== "pending") return;
  const place =
    channel ??
    read<Channel[]>(["chat", c.listChannels.name, { joinedOnly: true }])?.find(
      (row) => row.id === post.channelId,
    ) ??
    read<Channel[]>(["chat", c.listDirect.name, {}])?.find(
      (row) => row.id === post.channelId,
    );
  if (place && place.id !== post.channelId) return;
  if (
    issue &&
    (issue.isPrivate ||
      issue.threadId !== threadId ||
      (place && issue.projectId !== place.projectId))
  )
    return;
  const project = place?.projectId
    ? read<CommandOutput<typeof projectCommands.list>>([
        "files",
        projectCommands.list.name,
        {},
      ])?.projects.find((p) => p.id === place.projectId)
    : undefined;
  return {
    channel: place,
    project: project?.name,
    identifier: issue?.identifier,
    issue: !!post.isIssue,
    showIssues: post.type !== "pr" && (!place || !!place.projectId),
  };
}
