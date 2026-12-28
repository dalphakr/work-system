import {
  MarkdownFileProvider,
  MarkdownView,
  useMarkdownFiles,
} from "@work-system/markdown";
import { contextCommands } from "@work-system/protocol/context";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  ThreadContextDialogContent,
  ThreadContextDiscardDialog,
  type ThreadContextPart,
  type ThreadContextPartData,
} from "@work-system/ui/patterns/agent/thread-context-dialog";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ScreenLocation } from "../../feature";
import { workspaceOrigin } from "../../registered-workspaces";
import { memberMentionResolver } from "./markdown-helpers";
import {
  accessDenied,
  type ContextProps,
  useContextReads,
} from "./thread-context-access";
import { presentContext, sections } from "./thread-context-preview";
import "./thread-context.css";

type ByPart<T> = Partial<Record<ThreadContextPart, T>>;
type Draft = { value: string; original: string; generation: number };
type Operation = "save" | "reset" | "refresh";
type Action = { operation: Operation; failed?: boolean };
const tabs: ThreadContextPart[] = ["earlier", "body", "replies"];

export function ThreadContext(p: ContextProps) {
  const [closed, setClosed] = useState(false);
  const { onClose } = p;
  const close = useCallback(() => {
    setClosed(true);
    onClose();
  }, [onClose]);
  const { member, workspace } = p.session;
  const scope = JSON.stringify([
    workspaceOrigin(),
    workspace.id,
    member.id,
    member.role,
    p.location?.kind,
    p.location?.id,
    p.channelId,
    p.thread?.rootId,
    p.thread?.parentThreadId,
    p.threadId,
  ]);
  if (closed) return null;
  return <ContextSession key={scope} {...p} scope={scope} onClose={close} />;
}

function ContextSession(p: ContextProps & { scope: string }) {
  const [part, setPart] = useState<ThreadContextPart>("earlier");
  const [drafts, setDrafts] = useState<ByPart<Draft>>({});
  const [actions, setActions] = useState<ByPart<Action>>({});
  const [discard, setDiscard] = useState<{ destination?: ScreenLocation }>();
  const requests = useRef(new Map<ThreadContextPart, AbortController>());
  const { onClose: close, command, threadId, navigate } = p;
  useLayoutEffect(() => {
    const pending = requests.current;
    return () => {
      for (const request of pending.values()) request.abort();
      pending.clear();
    };
  }, []);
  const { preview, access, members, lost, generation, reload } =
    useContextReads(p, part, p.scope, close);
  const files = useMarkdownFiles();
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(members, p.session.member),
    [members, p.session.member],
  );

  const writable =
    access.isSuccess && access.data.writable && p.writable !== false;
  const canEdit = writable && preview.isSuccess;
  const saved = preview.data?.saved;
  const current = drafts[part];
  const changedAccess = current && current.generation !== generation;
  const invalidDraft =
    current &&
    preview.isSuccess &&
    (!saved || (changedAccess && current.original !== saved.summary));
  const draft = canEdit && !invalidDraft ? current : undefined;
  const action = actions[part];
  const pending = action && !action.failed ? action.operation : undefined;
  const saving = pending === "save";
  const dirty = tabs.filter(
    (tab) => drafts[tab]?.value !== drafts[tab]?.original,
  );

  useLayoutEffect(() => {
    if (access.isSuccess && !writable) {
      for (const [target, request] of requests.current) {
        if (actions[target]?.operation === "refresh") continue;
        request.abort();
        requests.current.delete(target);
        setActions((previous) => ({ ...previous, [target]: undefined }));
      }
      if (Object.keys(drafts).length) setDrafts({});
      setDiscard(undefined);
    } else if (invalidDraft) {
      setDrafts((previous) => ({ ...previous, [part]: undefined }));
      setDiscard(undefined);
    }
  }, [access.isSuccess, writable, drafts, part, invalidDraft, actions]);

  const leave = useCallback(
    (destination?: ScreenLocation) => {
      close();
      if (destination) navigate(destination);
    },
    [close, navigate],
  );
  const requestClose = useCallback(
    (destination?: ScreenLocation) => {
      if (saving || discard) return;
      if (dirty.length) setDiscard({ destination });
      else leave(destination);
    },
    [saving, discard, dirty.length, leave],
  );

  const presentation = useMemo<ThreadContextPartData>(
    () =>
      preview.isSuccess && access.isSuccess
        ? presentContext(
            preview.data,
            part,
            threadId,
            (id) => resolveMemberMention(id)?.name,
            (markdown) => (
              <MarkdownView source={markdown} requireSelectedFiles />
            ),
            (id) => requestClose({ kind: "thread", id }),
          )
        : {},
    [
      preview.isSuccess,
      preview.data,
      access.isSuccess,
      part,
      threadId,
      resolveMemberMention,
      requestClose,
    ],
  );

  if (lost) return null;

  function setAction(next?: Action) {
    setActions((previous) => ({ ...previous, [part]: next }));
  }
  function setDraft(next?: Draft) {
    setDrafts((previous) => ({ ...previous, [part]: next }));
  }
  async function run(operation: Operation) {
    const active = requests.current;
    if (active.has(part) || !preview.isSuccess || !access.isSuccess) return;
    if (operation !== "refresh" && !canEdit) return;
    if (operation === "save" && !draft?.value.trim()) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.set(part, controller);
    setAction({ operation });
    try {
      const target = { threadId, part: sections[part] };
      if (operation === "save" && draft) {
        await command(
          contextCommands.editThread,
          { ...target, summary: draft.value },
          signal,
        );
      } else if (operation === "reset") {
        await command(
          contextCommands.editThread,
          { ...target, reset: true },
          signal,
        );
      } else {
        const update = await command(
          contextCommands.refresh,
          { threadId },
          signal,
        );
        if (update.state === "unavailable") throw Error("Summary unavailable.");
      }
      if (signal.aborted) return;
      // The response to the write is not a preview. Re-read the same part,
      // including changes and replies outside the saved summary.
      await reload(part);
      if (signal.aborted) return;
      if (operation === "save") setDraft();
      setAction();
    } catch (error) {
      if (signal.aborted) return;
      if (accessDenied(error)) close();
      else setAction({ operation, failed: true });
    } finally {
      if (active.get(part) === controller) active.delete(part);
    }
  }

  const data = { ...presentation };
  data.state =
    preview.isError || access.isError
      ? "error"
      : preview.isPending || access.isPending
        ? "loading"
        : pending && !saving
          ? "updating"
          : action?.operation === "refresh" && action.failed
            ? "failed"
            : "ready";
  data.resetFailed = action?.operation === "reset" && action.failed;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <MarkdownFileProvider value={{ ...files, resolveMemberMention }}>
        <ThreadContextDialogContent
          part={part}
          onPartChange={(next) => {
            if (!saving) setPart(next);
          }}
          earlier={{
            ...(part === "earlier" ? data : {}),
            builtFrom:
              access.data?.sources.map(({ id, kind, label }) => ({
                id,
                label,
                onOpen: () => requestClose({ kind, id }),
              })) ?? [],
          }}
          body={part === "body" ? data : {}}
          replies={part === "replies" ? data : {}}
          canEdit={canEdit}
          dirtyParts={dirty}
          onEdit={() => {
            if (!canEdit || !saved || pending) return;
            setAction();
            setDraft({
              original: saved.summary,
              value: saved.summary,
              generation,
            });
          }}
          editing={
            draft
              ? {
                  value: draft.value,
                  saving,
                  error:
                    action?.operation === "save" && action.failed
                      ? "Your draft is still here."
                      : undefined,
                  onValueChange(value) {
                    setAction();
                    setDraft({ ...draft, value });
                  },
                  onSave: () => void run("save"),
                  onCancel() {
                    setAction();
                    setDraft();
                  },
                }
              : undefined
          }
          onReset={() => void run("reset")}
          onRefresh={() => void run("refresh")}
          onRetry={() => {
            if (data.state === "failed") void run("refresh");
            else {
              if (access.isError) void access.refetch();
              if (preview.isError) void preview.refetch();
            }
          }}
        />
      </MarkdownFileProvider>
      {discard && (
        <ThreadContextDiscardDialog
          parts={dirty}
          onKeepEditing={() => setDiscard(undefined)}
          onDiscard={() => leave(discard.destination)}
        />
      )}
    </Dialog>
  );
}
