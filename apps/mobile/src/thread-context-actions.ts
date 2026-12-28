import { useQueryClient } from "@tanstack/react-query";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands } from "@work-system/protocol/conversations";
import { useLayoutEffect, useRef, useState } from "react";
import {
  type Channel,
  type CommandOutput,
  RequestError,
  unavailable,
} from "./api";
import {
  type ContextAction,
  permitsContextAction,
  type SummaryDraft,
  type SummaryPart,
  saveSummaryDraft,
  summaryRequest,
  type ThreadSummary,
} from "./context-summary";
import { useApp } from "./workspace";

type Operation = { part: SummaryPart; kind: ContextAction["kind"] };
type Failure = Operation & { error: unknown };

export function useContextActions(
  id: string,
  part: SummaryPart,
  channel: Channel | undefined,
  data: ThreadSummary | undefined,
) {
  const { api } = useApp();
  const cache = useQueryClient();
  const current = useRef({ channel, data, part });
  const busy = useRef(false);
  const [pending, setPending] = useState<Operation>();
  const [failure, setFailure] = useState<Failure>();
  useLayoutEffect(() => {
    current.current = { channel, data, part };
    return () => {
      current.current = { channel: undefined, data: undefined, part };
    };
  }, [channel, data, part]);

  async function run(action: ContextAction) {
    const latest = current.current;
    const scope = ["chat", contextCommands.getThread.name];
    const key = [...scope, summaryRequest(id, part)];
    // A cache notification can precede the next React commit, especially
    // with a confirmation dialog still holding its original callback.
    const context = cache.getQueryState<ThreadSummary>(key);
    const channelState =
      latest.channel &&
      cache.getQueryState<Channel>([
        "chat",
        conversationCommands.getChannel.name,
        { channelId: latest.channel.id },
      ]);
    const detail = cache.getQueryState<
      CommandOutput<typeof conversationCommands.getThread>
    >(["chat", conversationCommands.getThread.name, { threadId: id }]);
    const record = context?.data;
    const access = channelState?.data;
    const thread = detail?.data?.thread;
    if (
      busy.current ||
      api.lifetime.signal.aborted ||
      latest.part !== part ||
      latest.data?.threadId !== id ||
      record?.threadId !== id ||
      thread?.id !== id ||
      thread.deletedAt ||
      thread.isPrivate ||
      thread.type === "activity" ||
      detail?.data?.ancestors.some((parent) => parent.isPrivate) ||
      [context?.error, channelState?.error, detail?.error].some(unavailable) ||
      access?.id !== thread.channelId ||
      access.id !== latest.channel?.id ||
      !permitsContextAction(access, record, part, action) ||
      (action.kind === "reset" &&
        (record.summaries[part]?.summary !== data?.summaries[part]?.summary ||
          !permitsContextAction(latest.channel, latest.data, part, action)))
    )
      return false;
    busy.current = true;
    const operation = { part, kind: action.kind };
    setPending(operation);
    setFailure(undefined);
    try {
      if (action.kind === "refresh") {
        const result = await api.call(contextCommands.refresh, {
          threadId: id,
        });
        if (result.state === "unavailable")
          throw new RequestError(
            "summary_unavailable",
            "Couldn't update the summary.",
            0,
          );
      } else {
        const previous = record.summaries[part];
        const saved = await api.call(
          contextCommands.editThread,
          action.kind === "reset"
            ? {
                threadId: id,
                part,
                reset: {
                  editedBy: action.editedBy,
                  updatedAt: action.updatedAt,
                  summary: previous?.summary ?? "",
                },
              }
            : { threadId: id, part, summary: action.summary },
        );
        // An event may have started a read before the write committed.
        // Cancel it before installing the receipt, including on inactive tabs.
        await cache.cancelQueries({ queryKey: key, exact: true });
        if (action.kind === "reset") {
          // The server has discarded the edit. If reconstruction goes
          // offline, retry only getThread, never the destructive command.
          const remaining = cache.getQueryData<ThreadSummary>(key);
          if (permitsContextAction(access, remaining, part, action)) {
            await cache.resetQueries({ queryKey: key, exact: true });
            return true;
          }
        } else {
          if (!saved)
            throw new RequestError(
              "summary_unavailable",
              "Couldn't save the summary.",
              0,
            );
          cache.setQueryData<ThreadSummary>(key, (record) => {
            const prior = record?.summaries[part];
            if (
              !record ||
              !prior ||
              Date.parse(prior.updatedAt) > Date.parse(saved.updatedAt)
            )
              return record;
            return {
              ...record,
              summaries: {
                ...record.summaries,
                [part]: { ...prior, ...saved },
              },
            };
          });
        }
      }
      // A confirmed save survives an offline follow-up read. Only an
      // explicit refresh needs to wait for the replacement text.
      if (action.kind === "refresh")
        await cache.invalidateQueries(
          { queryKey: [...scope, { threadId: id }] },
          { throwOnError: true },
        );
      else void cache.invalidateQueries({ queryKey: key, exact: true });
      return true;
    } catch (error) {
      setFailure({ ...operation, error });
      if (error instanceof RequestError && error.code === "summary_changed")
        void cache.invalidateQueries({ queryKey: key, exact: true });
      return false;
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  return {
    run,
    saveDraft: (draft: SummaryDraft, latest: () => SummaryDraft | undefined) =>
      saveSummaryDraft(draft, run, latest),
    pending,
    failure: failure?.part === part ? failure : undefined,
    denied: unavailable(failure?.error),
    clearFailure: () => setFailure(undefined),
  };
}
