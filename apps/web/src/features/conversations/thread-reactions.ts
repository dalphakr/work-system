import {
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
  type ThreadReaction,
} from "@work-system/protocol/conversations";
import { retryableFailure } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { projectKey } from "../projects/data";
import { key, refreshReactions } from "./data";
import { patchThreadReads } from "./thread-read-cache";

export type ThreadReactionChange = {
  threadId: string;
  emoji: string;
  add: boolean;
};
type Connection = Pick<ScreenProps, "session" | "command">;

function isChange(value: unknown): value is ThreadReactionChange {
  return (
    value !== null &&
    typeof value === "object" &&
    "threadId" in value &&
    typeof value.threadId === "string" &&
    "emoji" in value &&
    typeof value.emoji === "string" &&
    "add" in value &&
    typeof value.add === "boolean"
  );
}

function setReaction(
  reactions: ConversationThread["reactions"],
  emoji: string,
  reaction: ThreadReaction | undefined,
) {
  if (!reactions.some((row) => row.emoji === emoji))
    return reaction ? [...reactions, reaction] : reactions;
  return reactions.flatMap((row) =>
    row.emoji !== emoji ? [row] : reaction ? [reaction] : [],
  );
}

function optimisticThreadReaction(
  reactions: ConversationThread["reactions"],
  change: Pick<ThreadReactionChange, "emoji" | "add">,
  memberId: string,
  reactedAt: string,
) {
  const previous = reactions.find(({ emoji }) => emoji === change.emoji);
  if ((previous?.mine ?? false) === change.add) return reactions;
  const count = (previous?.count ?? 0) + (change.add ? 1 : -1);
  const others = previous?.people?.filter(
    (person) => person.memberId !== memberId || person.cloudAgent,
  );
  return setReaction(
    reactions,
    change.emoji,
    count > 0
      ? {
          emoji: change.emoji,
          count,
          mine: change.add,
          people: change.add
            ? [
                { memberId, agent: null, cloudAgent: null, reactedAt },
                ...(others ?? []),
              ]
            : others,
        }
      : undefined,
  );
}

const reactionKey = (p: Connection) => [...key(p), "reaction"] as const;

export function useDisplayedThreadReactions(p: Connection) {
  const changes = useMutationState({
    filters: { mutationKey: reactionKey(p), status: "pending", exact: true },
    select: ({ state }) => ({ change: state.variables, at: state.submittedAt }),
  });
  return (thread: ConversationThread) => {
    let reactions = thread.reactions;
    for (const { change, at } of changes) {
      if (
        isChange(change) &&
        change.threadId === thread.id &&
        !thread.deletedAt
      )
        reactions = optimisticThreadReaction(
          reactions,
          change,
          p.session.member.id,
          new Date(at).toISOString(),
        );
    }
    return reactions;
  };
}

// Commit only the changed emoji. Two different emoji requests can settle out
// of order. The workspace stream still reconciles the rest of the row.
export function commitReaction(
  client: QueryClient,
  p: Connection,
  change: ThreadReactionChange,
  response: ConversationThread,
) {
  const responseIndex = response.reactions.findIndex(
    ({ emoji }) => emoji === change.emoji,
  );
  function update<T extends ConversationThread>(post: T): T {
    if (post.id !== change.threadId || post.deletedAt) return post;
    const reactions = post.reactions.filter(
      ({ emoji }) => emoji !== change.emoji,
    );
    const authoritative = response.reactions[responseIndex];
    if (authoritative) {
      // Preserve the server's first-reaction order for this group without
      // replacing unrelated groups from independent in-flight requests.
      const following = new Set(
        response.reactions.slice(responseIndex + 1).map(({ emoji }) => emoji),
      );
      const next = reactions.findIndex(({ emoji }) => following.has(emoji));
      reactions.splice(next === -1 ? reactions.length : next, 0, authoritative);
    }
    return { ...post, reactions };
  }
  patchThreadReads(client, p, update);
}

export function useThreadReaction(p: Connection) {
  const client = useQueryClient();
  const mutationKey = reactionKey(p);
  const mutation = useMutation({
    mutationKey,
    mutationFn: ({ threadId, emoji, add }: ThreadReactionChange) =>
      p.command(add ? c.addReaction : c.removeReaction, { threadId, emoji }),
    onSuccess: (response, change) =>
      commitReaction(client, p, change, response),
    onError: (error) => {
      // A lost answer can follow a committed write.
      if (
        !retryableFailure(error) &&
        !(error instanceof CommandError && error.status >= 500)
      )
        return;
      void refreshReactions(client, p);
      for (const name of [c.getThread.name, c.listReplies.name])
        void client.invalidateQueries({ queryKey: [...projectKey(p), name] });
    },
  });
  return {
    isPending: mutation.isPending,
    error: mutation.error,
    change(
      change: ThreadReactionChange,
      callbacks?: {
        onSuccess?: () => void;
        onError?: (error: Error) => void;
      },
    ) {
      if (
        client.isMutating({
          mutationKey,
          exact: true,
          predicate: ({ state }) =>
            isChange(state.variables) &&
            state.variables.threadId === change.threadId &&
            state.variables.emoji === change.emoji,
        })
      )
        return;
      mutation.mutate(change, callbacks);
    },
  };
}
