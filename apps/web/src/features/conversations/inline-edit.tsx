import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import {
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { githubCommands } from "@work-system/protocol/projects";
import { ThreadEditor } from "@work-system/ui/patterns/thread/thread-editor";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { useComposerError } from "./composer-error";
import { key } from "./data";
import { DraftQueryResults } from "./draft-query";
import { useFileMentionSelection } from "./file-mention-selection";
import { ConversationFileMentions } from "./file-mentions";
import { threadRowFocusSelector } from "./row-shortcuts";
import { UploadCancelled, useUploads } from "./upload-queue";

/**
 * 01 I-16: Edit turns the row's body into a bordered editor with Cancel and
 * Save below it. The send key saves and Esc cancels. Either way focus goes
 * back to the row.
 */
export function InlineThreadEdit(
  p: ScreenProps & {
    thread: ConversationThread;
    projectId?: string | null;
    onDone: () => void;
  },
) {
  const { thread } = p;
  const container = useRef<HTMLDivElement>(null);
  const [body, setBody] = useState(thread.body);
  const mentions = useFileMentionSelection(body, thread.file_mentions);
  const uploads = useUploads(p, body);
  const [uploadMessage, setUploadMessage] = useState("");
  const client = useQueryClient();
  const sendKey = useQuery({
    queryKey: [...key(p), "send-key"],
    queryFn: () => p.command(c.getSendKey, {}),
  });
  const teams = useQuery({
    queryKey: [...key(p), "mention-teams"],
    queryFn: () => p.command(githubCommands.teams, { query: "" }),
    enabled: /@[\w-]+\/[\w-]+/u.test(body),
  });
  const teamMentions = useMemo(
    () => [...(thread.teamMentions ?? []), ...(teams.data?.teams ?? [])],
    [thread.teamMentions, teams.data?.teams],
  );
  const finish = () => {
    const row = container.current?.closest<HTMLElement>(threadRowFocusSelector);
    p.onDone();
    row?.focus();
  };
  const draft = useMemo(
    () => ({ body, file_mentions: mentions.files }),
    [body, mentions.files],
  );
  const latestDraft = useRef(draft);
  useLayoutEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  const save = useMutation({
    mutationFn: (submitted: typeof draft) =>
      p.command(c.editThread, {
        threadId: thread.id,
        ...submitted,
      }),
    onSuccess: async (_, submitted) => {
      await client.invalidateQueries({ queryKey: key(p) });
      if (container.current && latestDraft.current === submitted) finish();
    },
  });
  // A shared thread can drop its added text and keep only the original card (T-41).
  const canSave =
    !save.isPending && !uploads.busy && (!!body.trim() || !!thread.shared);
  const submit = () => {
    if (canSave) save.mutate(draft);
  };
  // Start typing at the end of the body, like Slack's edit. The editor mounts
  // after this row, and a closing menu hands focus back to the row first, so
  // focus on the next frame once the editor is there.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let frame = 0;
    const focus = () => {
      const editor = element.querySelector<HTMLElement>(
        '[contenteditable="true"]',
      );
      if (!editor) return false;
      frame = window.requestAnimationFrame(() => {
        editor.focus();
        document.getSelection()?.selectAllChildren(editor);
        document.getSelection()?.collapseToEnd();
      });
      return true;
    };
    if (focus()) return () => window.cancelAnimationFrame(frame);
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, []);
  const error = useComposerError(
    uploadMessage,
    save.error ? `Couldn't save changes. ${save.error.message}` : undefined,
  );
  return (
    <div
      ref={container}
      data-slot="thread-edit"
      className="pointer-events-auto relative w-full min-w-0"
    >
      <ThreadEditor
        onCancel={finish}
        onSave={submit}
        saveDisabled={!canSave}
        saving={save.isPending}
        error={error}
      >
        <ConversationFileMentions
          {...p}
          projectId={p.projectId}
          source={body}
          uploads={uploads.body}
        >
          {uploads.status}

          <DraftQueryResults
            access={p}
            place={{ channelId: thread.channelId, threadId: thread.id }}
            body={body}
          >
            <MarkdownEditor
              layout="message"
              value={body}
              teamMentions={teamMentions}
              selfMentionId={p.session.member.id}
              onChange={setBody}
              fileMentions={mentions.files}
              onFileMentionsChange={mentions.change}
              onInsertFiles={uploads.insert}
              onInsertFilesError={(error) => {
                if (!(error instanceof UploadCancelled))
                  setUploadMessage(
                    error instanceof Error
                      ? error.message
                      : "Couldn't insert the attachment.",
                  );
              }}
              onRemoveUpload={uploads.removeById}
              sendKey={
                sendKey.data?.sendKey === "mod_enter" ? "mod_enter" : "enter"
              }
              onSend={submit}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return false;
                event.preventDefault();
                if (!save.isPending) finish();
                return true;
              }}
              ariaLabel="Edit message"
            />
          </DraftQueryResults>
        </ConversationFileMentions>
      </ThreadEditor>
    </div>
  );
}
