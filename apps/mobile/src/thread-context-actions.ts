import { useQueryClient } from "@tanstack/react-query";
import { contextCommands } from "@work-system/protocol/context";
import { useLayoutEffect, useRef, useState } from "react";
import { type Channel, RequestError, unavailable } from "./api";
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
    if (
      busy.current ||
      latest.part !== part ||
      latest.data?.threadId !== id ||
      !permitsContextAction(latest.channel, latest.data, part, action)
    )
      return false;
    busy.current = true;
    const operation = { part, kind: action.kind };
    setPending(operation);
    setFailure(undefined);
    const scope = ["chat", contextCommands.getThread.name];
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
        const saved = await api.call(
          contextCommands.editThread,
          action.kind === "reset"
            ? { threadId: id, part, reset: true }
            : { threadId: id, part, summary: action.summary },
        );
        // A successful save stays successful if the follow-up read goes
        // offline. Use the server's response, never the submitted draft.
        const key = [...scope, summaryRequest(id, part)];
        if (saved && action.kind === "save") {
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
      // Refresh can affect any part. Reset is rebuilt by the next read,
      // without sending another write or asking the model twice.
      await cache.invalidateQueries(
        { queryKey: [...scope, { threadId: id }] },
        { throwOnError: action.kind !== "save" },
      );
      return true;
    } catch (error) {
      setFailure({ ...operation, error });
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
