import { useQuery, useQueryClient } from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import { accountCommands } from "@work-system/protocol/account";
import { contextCommands } from "@work-system/protocol/context";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import type { ThreadContextPart } from "@work-system/ui/patterns/agent/thread-context-dialog";
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import { UnchangedInitialReadEvent } from "../../initial-workspace-read";
import { key, subscribeConversationInvalidation } from "./data";
import { contextPreview, sections } from "./thread-context-preview";

export type ContextProps = Pick<
  ScreenProps,
  "session" | "command" | "navigate"
> & {
  threadId: string;
  channelId: string;
  writable?: boolean;
  thread?: ConversationThread;
  location?: ScreenProps["location"];
  onClose: () => void;
};

export function accessDenied(error: unknown) {
  return (
    error instanceof CommandError && [401, 403, 404].includes(error.status)
  );
}

const readOptions = {
  gcTime: 0,
  retry: false,
  networkMode: "always",
} as const;

async function readAccess(
  { command, threadId, channelId }: ContextProps,
  signal: AbortSignal,
) {
  const [root, channel] = await Promise.all([
    command(conversationCommands.getThread, { threadId }, signal),
    command(conversationCommands.getChannel, { channelId }, signal),
  ]);
  signal.throwIfAborted();
  if (
    root.thread.deletedAt ||
    root.thread.id !== threadId ||
    root.thread.channelId !== channelId ||
    channel.id !== channelId
  ) {
    throw new CommandError("not_found", "Thread unavailable.", 404);
  }
  const ancestors = root.ancestors.filter(
    (row) => !row.deletedAt && row.channelId === channelId,
  );
  const sources = ancestors.flatMap((row) => {
    const label = firstLine(row.body);
    return label ? [{ id: row.id, kind: "thread", label }] : [];
  });
  if (!root.thread.parentThreadId && channel.name) {
    sources.push({ id: channelId, kind: "channel", label: channel.name });
  }
  return {
    sources,
    writable: channel.joined && channel.canPost && !channel.archived,
  };
}

export function useContextReads(
  p: ContextProps,
  part: ThreadContextPart,
  scope: string,
  close: () => void,
) {
  const { session, command, threadId, channelId } = p;
  const client = useQueryClient();
  const instance = useId();
  const [generation, setGeneration] = useState(0);
  // Never share private previews with another popup, even at the same post.
  // The conversation query prefix keeps normal live revisions connected.
  const prefix = useMemo(
    () => [...key({ session }), "thread-context", scope, instance],
    [scope, instance, session],
  );
  const access = useQuery({
    ...readOptions,
    queryKey: [...prefix, "access", generation],
    queryFn: ({ signal }) => readAccess(p, signal),
  });
  const people = useQuery({
    ...readOptions,
    queryKey: [...prefix, "people", generation],
    queryFn: async ({ signal }) => {
      const { members } = await command(
        accountCommands.listMembers,
        { includeDeactivated: true },
        signal,
      );
      return members.map(({ id, name }) => ({ id, name }));
    },
  });
  const selected = sections[part];
  const preview = useQuery({
    ...readOptions,
    queryKey: [...prefix, selected, generation],
    queryFn: async ({ signal }) => {
      const result = await command(
        contextCommands.getThread,
        {
          threadId,
          parts: [selected],
          preview: true,
        },
        signal,
      );
      signal.throwIfAborted();
      if (
        result.threadId !== threadId ||
        (result.location && result.location.channelId !== channelId)
      ) {
        throw new CommandError("not_found", "Thread unavailable.", 404);
      }
      return contextPreview(result, part);
    },
  });

  const lost = Boolean(
    p.thread?.deletedAt ||
      session.member.active === false ||
      [preview.error, access.error, people.error].some(accessDenied),
  );
  const sourceIds = useMemo(
    () =>
      new Set([
        threadId,
        ...(access.data?.sources.map((source) => source.id) ?? []),
        ...(preview.data?.rows.flatMap((row) => row.threadIds) ?? []),
      ]),
    [threadId, access.data, preview.data],
  );

  useLayoutEffect(() => {
    if (lost) {
      close();
      return;
    }
    function recheck(event?: Event) {
      if (event instanceof UnchangedInitialReadEvent) return;
      // Hide the old projection before the new authorization read. A late
      // response stays on its retired key, even if transport ignored abort.
      setGeneration((value) => value + 1);
    }
    const unsubscribe = subscribeConversationInvalidation(session, (event) => {
      if (event.type === "connection.closed") return close();
      if (event.type.startsWith("context.")) return; // Normal query invalidation, including our own writes.
      if (event.threadId && !sourceIds.has(event.threadId)) return;
      if (
        event.memberId &&
        event.memberId !== session.member.id &&
        !event.threadId
      )
        return;
      if (
        (event.type === "thread.deleted" && event.threadId === threadId) ||
        (event.type === "channel.memberLeft" &&
          event.channelId === channelId &&
          event.memberId === session.member.id)
      )
        return close();
      recheck();
    });
    window.addEventListener(historyAccessChanged, recheck);
    window.addEventListener("work-system:reconnected", recheck);
    window.addEventListener("work-system:unauthenticated", close);
    window.addEventListener("offline", close);
    return () => {
      unsubscribe();
      window.removeEventListener(historyAccessChanged, recheck);
      window.removeEventListener("work-system:reconnected", recheck);
      window.removeEventListener("work-system:unauthenticated", close);
      window.removeEventListener("offline", close);
    };
  }, [lost, session, sourceIds, threadId, channelId, close]);

  return {
    access,
    preview,
    lost,
    generation,
    members: people.isSuccess ? people.data : undefined,
    reload: (target: ThreadContextPart) =>
      client.invalidateQueries({
        queryKey: [...prefix, sections[target]],
      }),
  };
}
