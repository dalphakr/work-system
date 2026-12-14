import { useMutation, useQuery } from "@tanstack/react-query";
import {
  MarkdownFileProvider,
  MarkdownView,
  useMarkdownFiles,
} from "@work-system/markdown";
import { firstLine } from "@work-system/markdown/first-line";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  ThreadContextDialogContent,
  type ThreadContextPart,
  type ThreadContextPartData,
} from "@work-system/ui/patterns/agent/index";
import { useEffect, useMemo, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { key, usePeople } from "./data";
import { memberMentionResolver } from "./markdown-helpers";

const parts = {
  earlier: "preceding",
  body: "body",
  replies: "following",
} as const;

export function ThreadContext(
  p: Pick<ScreenProps, "command" | "session" | "navigate"> & {
    threadId: string;
    channelId: string;
    onClose: () => void;
  },
) {
  const [part, setPart] = useState<ThreadContextPart>("earlier");
  const selected = parts[part];
  const people = usePeople(p);
  const files = useMarkdownFiles();
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(people.data?.members, p.session.member),
    [people.data?.members, p.session.member],
  );
  const scope = [...key(p), "thread-context", p.threadId];
  const context = useQuery({
    queryKey: [...scope, selected],
    queryFn: ({ signal }) =>
      p.command(
        contextCommands.getThread,
        { threadId: p.threadId, parts: [selected] },
        signal,
      ),
    retry: false,
  });
  const root = useQuery({
    queryKey: [...key(p), "thread", p.threadId],
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.getThread,
        { threadId: p.threadId },
        signal,
      ),
    enabled: part === "earlier",
    retry: false,
  });
  const channel = useQuery({
    queryKey: [...key(p), "channel", p.channelId],
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.getChannel,
        { channelId: p.channelId },
        signal,
      ),
    retry: false,
  });
  const [editingDraft, setEditingDraft] = useState<{
    part: ThreadContextPart;
    value: string;
  } | null>(null);
  const saveEdit = useMutation({
    mutationFn: async (draft: { part: ThreadContextPart; value: string }) => {
      await p.command(contextCommands.editThread, {
        threadId: p.threadId,
        part: parts[draft.part],
        summary: draft.value,
      });
      await context.refetch();
    },
    onSuccess: (_, submitted) =>
      setEditingDraft((current) => (current === submitted ? null : current)),
  });
  // 04 8-14: Reset discards the edit and the next read rebuilds the part.
  const reset = useMutation({
    mutationFn: async (target: ThreadContextPart) => {
      await p.command(contextCommands.editThread, {
        threadId: p.threadId,
        part: parts[target],
        reset: true,
      });
      await context.refetch();
    },
  });
  const canEdit =
    !!channel.data?.joined &&
    !!channel.data.canPost &&
    !channel.data.archived &&
    !!context.data?.summaries[selected] &&
    (selected === "preceding" || !!context.data.summaries[selected]?.summary);
  const refresh = useMutation({
    mutationFn: async (_action: "refresh" | "retry") => {
      const result = await p.command(contextCommands.refresh, {
        threadId: p.threadId,
      });
      if (result.state === "unavailable")
        throw Error("Couldn't update the summary.");
      await context.refetch();
    },
  });
  const { onClose } = p;
  const accessLost =
    root.data?.thread.deletedAt ||
    [context.error, root.error, channel.error].some(
      (error) =>
        error instanceof CommandError && [401, 403, 404].includes(error.status),
    );
  useEffect(() => {
    if (accessLost) onClose();
  }, [accessLost, onClose]);
  if (accessLost) return null;

  const data = (tab: ThreadContextPart): ThreadContextPartData => {
    if (tab !== part) return {};
    const summary = context.data?.summaries[selected];
    const body = context.data?.[selected];
    return {
      state:
        refresh.isPending || reset.isPending
          ? "updating"
          : refresh.isError || reset.isError
            ? "failed"
            : context.isPending
              ? "loading"
              : "ready",
      content: body ? (
        <MarkdownFileProvider value={{ ...files, resolveMemberMention }}>
          <MarkdownView source={body} />
        </MarkdownFileProvider>
      ) : undefined,
      updatedAt: summary ? relativeTime(summary.updatedAt) : undefined,
      editedBy: summary?.editedBy
        ? people.data?.members.find((member) => member.id === summary.editedBy)
            ?.name
        : undefined,
    };
  };
  const sources = root.data?.ancestors.length
    ? root.data.ancestors.map((thread) => ({
        label: firstLine(thread.body) || "Thread",
        onOpen: () => p.navigate({ kind: "thread", id: thread.id }),
      }))
    : channel.data
      ? [
          {
            label: channel.data.name,
            onOpen: () => p.navigate({ kind: "channel", id: p.channelId }),
          },
        ]
      : [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {context.isError ? (
        <DialogContent>
          <DialogTitle>Thread context</DialogTitle>
          <p role="alert">Couldn't load the context.</p>
          <Button variant="outline" onClick={() => void context.refetch()}>
            Try again
          </Button>
        </DialogContent>
      ) : (
        <ThreadContextDialogContent
          part={part}
          onPartChange={(next) => {
            refresh.reset();
            saveEdit.reset();
            reset.reset();
            setEditingDraft(null);
            setPart(next);
          }}
          earlier={{
            ...data("earlier"),
            builtFrom: sources,
            changesSinceEdit:
              context.data?.summaries.preceding?.changesSinceEdit ?? 0,
          }}
          body={data("body")}
          replies={data("replies")}
          canEdit={canEdit}
          onEdit={(targetPart) => {
            const summary = context.data?.summaries[parts[targetPart]]?.summary;
            if (summary === undefined) return;
            saveEdit.reset();
            setEditingDraft({ part: targetPart, value: summary });
          }}
          editing={
            editingDraft && editingDraft.part === part
              ? {
                  value: editingDraft.value,
                  saving: saveEdit.isPending,
                  error: saveEdit.error?.message,
                  onValueChange: (value) =>
                    setEditingDraft((current) =>
                      current ? { ...current, value } : null,
                    ),
                  onSave: () => {
                    if (!saveEdit.isPending && editingDraft.value.trim())
                      saveEdit.mutate(editingDraft);
                  },
                  onCancel: () => {
                    saveEdit.reset();
                    setEditingDraft(null);
                  },
                }
              : undefined
          }
          onReset={(targetPart) => reset.mutate(targetPart)}
          onRefresh={() => refresh.mutate("refresh")}
          retrying={refresh.isPending && refresh.variables === "retry"}
          onRetry={() => refresh.mutate("retry")}
        />
      )}
    </Dialog>
  );
}
