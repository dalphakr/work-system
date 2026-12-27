import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { CircleAlertIcon, RotateCwIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { messageOf, RequestError, refreshChat } from "./api";
import { withFailureTitle } from "./failure-text";
import { useApp, useScreenState } from "./workspace";

export function useDeleteThread() {
  const ui = useApp();
  const cache = useQueryClient();
  return useMutation({
    mutationKey: [c.deleteThread.name, ui.entryId],
    mutationFn: (threadId: string) => ui.api.call(c.deleteThread, { threadId }),
    onSuccess: (_, threadId) => {
      if (
        ui.route.kind === "thread" &&
        ui.route.id === threadId &&
        !document.querySelector("dialog[open]")
      )
        ui.popRoute();
    },
    // Even when an acknowledgement goes missing, reflect a committed deletion.
    onSettled: () => {
      void refreshChat(cache);
    },
  });
}

type Outcome = {
  attempt: number;
  pending: boolean;
  error: Error | null;
};
type Removal = {
  changes: Map<string, Outcome>;
  dismiss: (id: string, attempt: number) => void;
};
const RemovalContext = createContext<Removal | undefined>(undefined);

// One subscription per screen. The confirmation goes away on acceptance,
// but separate removals on a long timeline can be in flight together.
export function MessageDeletions({ children }: { children: ReactNode }) {
  const { entryId } = useApp();
  const results = useMutationState({
    filters: { mutationKey: [c.deleteThread.name, entryId] },
    select: ({ state, mutationId }) => ({
      id: typeof state.variables === "string" ? state.variables : "",
      attempt: mutationId,
      pending: state.status === "pending",
      error: state.error,
    }),
  });
  const [cancelled, setCancelled] = useScreenState<Record<string, number>>(
    "cancelled-delete",
    {},
  );
  const value = useMemo<Removal>(() => {
    const changes = new Map<string, Outcome>();
    for (const result of results) {
      if (result.id && result.attempt > (cancelled[result.id] ?? 0))
        changes.set(result.id, result);
    }
    return {
      changes,
      dismiss(id, attempt) {
        setCancelled((old) => ({ ...old, [id]: attempt }));
      },
    };
  }, [cancelled, results, setCancelled]);
  const latest = results.at(-1);
  return (
    <RemovalContext.Provider value={value}>
      {children}
      {latest && (
        <span role="status" className="m-delete-announcement">
          {latest.pending ? "Deleting…" : !latest.error ? "Thread deleted" : ""}
        </span>
      )}
    </RemovalContext.Provider>
  );
}

export function useDeletion(id: string) {
  return useContext(RemovalContext)?.changes.get(id);
}

export function DeleteFailure({
  id,
  outcome,
}: {
  id: string;
  outcome: Outcome;
}) {
  const context = useContext(RemovalContext);
  const retry = useDeleteThread();
  const reason =
    outcome.error instanceof RequestError && outcome.error.status > 0
      ? messageOf(outcome.error)
      : "Can't reach the server.";
  return (
    <div className="m-delete-feedback">
      <div role="alert">
        <CircleAlertIcon aria-hidden size={14} strokeWidth={2} />
        <span>{withFailureTitle("Couldn't delete this thread.", reason)}</span>
      </div>
      <div className="m-delete-choices">
        <button
          type="button"
          className="m-outline"
          disabled={retry.isPending}
          onClick={() => retry.mutate(id)}
        >
          <RotateCwIcon aria-hidden size={14} strokeWidth={2} />
          Try again
        </button>
        <button
          type="button"
          className="m-ghost"
          disabled={retry.isPending}
          onClick={() => context?.dismiss(id, outcome.attempt)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
