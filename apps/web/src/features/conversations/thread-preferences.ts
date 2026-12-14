import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { z } from "zod";
import { notifyFailure, retryableFailure } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { projectKey } from "../projects/data";
import { key } from "./data";
import { patchThreadReads } from "./thread-read-cache";

type Connection = Pick<ScreenProps, "session" | "command">;
const changeSchema = z.object({
  threadId: z.string(),
  kind: z.enum(["follow", "save", "complete"]),
  value: z.boolean(),
});
type PreferenceChange = z.infer<typeof changeSchema>;
const preferenceKey = (p: Connection) => [...key(p), "thread-preferences"];

function applyPreference<T extends ConversationThread>(
  thread: T,
  { threadId, kind, value }: PreferenceChange,
): T {
  if (thread.id !== threadId || thread.deletedAt) return thread;
  if (kind === "follow") return { ...thread, isFollowing: value };
  if (kind === "complete") {
    return thread.savedState === null
      ? thread
      : { ...thread, savedState: value ? "completed" : "saved" };
  }
  return {
    ...thread,
    savedState: value ? (thread.savedState ?? "saved") : null,
  };
}

export function useDisplayedThreadPreferences(
  p: Connection,
  threadId?: string,
) {
  const pending = useMutationState({
    filters: {
      mutationKey: preferenceKey(p),
      exact: true,
      status: "pending",
      predicate: ({ state }) =>
        threadId === undefined ||
        changeSchema.safeParse(state.variables).data?.threadId === threadId,
    },
    select: ({ state }) => changeSchema.safeParse(state.variables).data,
  });
  return <T extends ConversationThread>(thread: T) =>
    pending.reduce(
      (current, change) =>
        change ? applyPreference(current, change) : current,
      thread,
    );
}

export function useThreadPreference(p: Connection) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const mutationKey = preferenceKey(p);
  function refresh() {
    return Promise.all([
      client.invalidateQueries({ queryKey: key(p) }),
      client.invalidateQueries({
        queryKey: [...projectKey(p), c.getThread.name],
      }),
      client.invalidateQueries({
        queryKey: [...projectKey(p), c.listReplies.name],
      }),
    ]);
  }
  const mutation = useMutation({
    mutationKey,
    mutationFn: ({ threadId, kind, value }: PreferenceChange) => {
      const input = { threadId };
      if (kind === "follow")
        return p.command(value ? c.follow : c.unfollow, input);
      if (kind === "complete")
        return p.command(c.complete, { ...input, completed: value });
      return p.command(value ? c.save : c.unsave, input);
    },
    onSuccess: async (_, change) => {
      patchThreadReads(client, p, (thread) => applyPreference(thread, change));
      await refresh();
    },
    onError: (error, change) => {
      const title =
        change.kind === "follow"
          ? "Couldn't update thread following."
          : "Couldn't update Later.";
      notifyFailure(toast, title, error, () => update(change));
      if (
        retryableFailure(error) ||
        (error instanceof CommandError && error.status >= 500)
      )
        void refresh();
    },
  });
  function update(change: PreferenceChange) {
    const waiting = client.isMutating({
      mutationKey,
      exact: true,
      predicate: ({ state }) => {
        const candidate = changeSchema.safeParse(state.variables).data;
        return (
          candidate?.threadId === change.threadId &&
          (candidate.kind === "follow") === (change.kind === "follow")
        );
      },
    });
    if (!waiting) mutation.mutate(change);
  }
  return update;
}
