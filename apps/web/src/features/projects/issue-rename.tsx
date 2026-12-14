import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type Issue, issueCommands } from "@work-system/protocol/projects";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { useFrameToastManager } from "../../frame-toast";
import { type Connection, projectKey } from "./data";

function titleMutationKey(p: Connection) {
  return [...projectKey(p), "issue-title"];
}

function titleRequestPending(
  client: ReturnType<typeof useQueryClient>,
  mutationKey: string[],
  threadId: string,
) {
  return (
    client.isMutating({
      mutationKey,
      exact: true,
      predicate: ({ state }) => state.variables === threadId,
    }) > 0 ||
    client.isMutating({
      mutationKey: [...mutationKey, threadId],
      exact: true,
    }) > 0
  );
}

export const IssueRenameContext = createContext<{
  threadId: string;
  close: () => void;
} | null>(null);

export function useIssueTitleEditor(
  p: Connection,
  issue: Issue | undefined,
  writable: boolean,
) {
  const rename = useContext(IssueRenameContext);
  if (!writable || !issue || rename?.threadId !== issue.threadId)
    return undefined;
  return (
    <IssueTitleEditor
      key={issue.threadId}
      p={p}
      issue={issue}
      close={rename.close}
    />
  );
}

export function useRegenerateIssueTitle(p: Connection) {
  const client = useQueryClient();
  const notices = useFrameToastManager();
  const mutationKey = titleMutationKey(p);
  const action = useMutation({
    mutationKey,
    mutationFn: (threadId: string) =>
      p.command(issueCommands.regenerateTitle, { threadId }),
    onMutate: () =>
      notices?.add({
        type: "loading",
        title: "Requesting a new issue title…",
        timeout: 0,
      }),
    // The existing title-pending row takes over after the server accepts the job.
    onSuccess: () => client.invalidateQueries({ queryKey: projectKey(p) }),
    onError: (error, threadId) =>
      notifyFailure(
        notices,
        "Couldn't regenerate the issue title.",
        error,
        () => regenerate(threadId),
      ),
    onSettled: (_data, _error, _threadId, notice) => {
      if (notice) notices?.close(notice);
    },
  });
  function regenerate(threadId: string): void {
    if (!titleRequestPending(client, mutationKey, threadId))
      action.mutate(threadId);
  }
  return regenerate;
}

export function IssueTitleEditor({
  p,
  issue,
  close,
}: {
  p: Connection;
  issue: Issue;
  close: () => void;
}) {
  const [title, setTitle] = useState(issue.title);
  const input = useRef<HTMLInputElement>(null);
  const cache = useQueryClient();
  const mutationKey = titleMutationKey(p);
  const save = useMutation({
    mutationKey: [...mutationKey, issue.threadId],
    mutationFn: (title: string) =>
      p.command(issueCommands.update, { threadId: issue.threadId, title }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: projectKey(p) });
      close();
    },
  });
  useEffect(() => {
    // The menu returns focus to its trigger as it closes.
    const frame = requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <div className="relative min-w-0">
        <Input
          ref={input}
          aria-label="Issue title"
          aria-busy={save.isPending}
          className={save.isPending ? "pe-8" : undefined}
          maxLength={200}
          value={title}
          readOnly={save.isPending}
          aria-invalid={save.isError || !title.trim()}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            setTitle(event.target.value);
            if (save.isError) save.reset();
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || save.isPending) return;
            if (event.key === "Escape") {
              event.preventDefault();
              close();
              return;
            }
            if (event.key !== "Enter") return;
            event.preventDefault();
            const next = title.trim();
            if (
              !next ||
              titleRequestPending(cache, mutationKey, issue.threadId)
            )
              return;
            if (next === issue.title) {
              close();
              return;
            }
            save.mutate(next);
          }}
        />
        {save.isPending && (
          <span
            role="status"
            className="pointer-events-none absolute inset-y-0 end-2 flex items-center"
          >
            <Spinner aria-hidden />
            <span className="sr-only">Saving issue title…</span>
          </span>
        )}
      </div>
      {save.error && <span role="alert">{save.error.message}</span>}
    </>
  );
}
