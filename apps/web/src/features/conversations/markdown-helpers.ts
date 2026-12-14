import { hashKey, useQueryClient } from "@tanstack/react-query";
import type {
  MarkdownMemberMention,
  TaskCheckboxToggle,
} from "@work-system/markdown";
import { toggleTaskCheckbox } from "@work-system/markdown/task-checkbox";
import type { ConversationThread } from "@work-system/protocol/conversations";
import { useCallback, useSyncExternalStore } from "react";

export interface MentionMember {
  id: string;
  name: string;
}

/**
 * Reads and subscribes to an existing TanStack Query cache entry without
 * registering a `QueryObserver` (which with `skipToken` can overwrite the
 * active observer's `queryFn` during invalidation) and without issuing any
 * server request.
 */
export function useCachedQueryData<T>(
  queryKey: readonly unknown[],
): T | undefined {
  const client = useQueryClient();
  const queryHash = hashKey(queryKey);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      client.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) onStoreChange();
      }),
    [client, queryHash],
  );
  const getSnapshot = useCallback(
    () =>
      client.getQueryCache().get<T, Error, T, readonly unknown[]>(queryHash)
        ?.state.data,
    [client, queryHash],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface CachedChannelAccess {
  id: string;
  canPost: boolean;
  archived?: boolean;
}

/**
 * Checks whether a cached channel list allows posting to `channelId` without
 * issuing additional server requests (01 M-07). Channels absent from the cache
 * (including archived channels omitted by `channel.list`) default to read-only.
 */
export function cachedChannelCanPost(
  channels: readonly CachedChannelAccess[] | undefined,
): (channelId: string) => boolean {
  const byId = new Map<string, boolean>();
  for (const channel of channels ?? []) {
    byId.set(channel.id, channel.canPost && !channel.archived);
  }
  return (channelId: string) => byId.get(channelId) ?? false;
}

/**
 * Resolves `member://{id}` mentions from the already-loaded member list without
 * issuing additional server requests (01 M-06). Missing members return
 * `undefined` so MarkdownView falls back to the stored label.
 */
export function memberMentionResolver(
  members: readonly MentionMember[] | undefined,
  self?: MentionMember,
): (memberId: string) => MarkdownMemberMention | undefined {
  const byId = new Map<string, string>();
  for (const member of members ?? []) byId.set(member.id, member.name);
  return (memberId: string) => {
    const isSelf = self !== undefined && memberId === self.id;
    const name = byId.get(memberId) ?? (isSelf ? self.name : undefined);
    return name === undefined ? undefined : { name, isSelf };
  };
}

/**
 * Only the human author of an active post in a writable channel can toggle task
 * list checkboxes in reading view; other members and Agent posts stay disabled
 * (01 M-07).
 */
export function canTogglePostCheckboxes(
  post: Pick<
    ConversationThread,
    "authorId" | "authorAgent" | "agentPostKind" | "deletedAt" | "type"
  >,
  viewerMemberId: string,
  writable: boolean,
): boolean {
  return (
    writable &&
    !post.deletedAt &&
    post.type !== "activity" &&
    post.authorId === viewerMemberId &&
    post.agentPostKind !== "answer" &&
    !post.authorAgent
  );
}

/**
 * Computes the single-character `[ ]` / `[x]` update and records it through the
 * existing `thread.update` command (01 M-07).
 */
export async function togglePostTaskCheckbox({
  post,
  toggle,
  editThread,
}: {
  post: Pick<ConversationThread, "id" | "body">;
  toggle: TaskCheckboxToggle;
  editThread: (input: { threadId: string; body: string }) => Promise<unknown>;
}): Promise<boolean> {
  const nextBody = toggleTaskCheckbox(
    post.body,
    { offset: toggle.offset },
    toggle.checked,
  );
  if (nextBody === undefined || nextBody === post.body) return false;
  await editThread({ threadId: post.id, body: nextBody });
  return true;
}
