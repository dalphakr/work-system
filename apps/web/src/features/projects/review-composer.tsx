import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import {
  pickerFiles,
  pickerWikiTarget,
  useMarkdownFiles,
} from "@work-system/markdown";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { Input } from "@work-system/ui/components/ui/input";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import type { ComposerReviewActionValue } from "@work-system/ui/patterns/composer/composer-context";
import { FilePickerMenu } from "@work-system/ui/patterns/files/file-picker";
import { type ReactNode, useState } from "react";
import type { ScreenProps } from "../../feature";
import { LoadErrorLine } from "../../load-error";
import { PostComposer } from "../conversations/composer";
import { useComposerFocus } from "../conversations/composer-focus";
import { key } from "../conversations/data";
import { ConversationFileMentions } from "../conversations/file-mentions";

export function ReviewComposer({
  p,
  body,
  onChange,
  verdict,
  onVerdict,
  isPrivate,
  showPrivate,
  onPrivateChange,
  commentOnlyReason,
  canSubmit,
  pending,
  onSubmit,
  channelId,
  inlineComments,
}: {
  p: ScreenProps;
  body: string;
  onChange: (body: string) => void;
  verdict: "comment" | "approve" | "request_changes";
  onVerdict: (value: "comment" | "approve" | "request_changes") => void;
  isPrivate: boolean;
  showPrivate?: boolean;
  onPrivateChange: (value: boolean) => void;
  commentOnlyReason?: string;
  canSubmit: boolean;
  pending: boolean;
  onSubmit: () => void;
  channelId?: string;
  inlineComments?: ReactNode;
}) {
  // Opening the context bar on pointerdown would move the picker before its click.
  const focus = useComposerFocus({ deferPointerFocus: true });
  const [mention, setMention] = useState(false);
  const [fileQuery, setFileQuery] = useState<string>();
  const [writeWithAi, setWriteWithAi] = useState(false);
  const client = useQueryClient(),
    sendKey = [...key(p), "send-key"];
  const pref = useQuery({
    queryKey: sendKey,
    queryFn: ({ signal }) =>
      p.command(conversationCommands.getSendKey, {}, signal),
  });
  const saveKey = useMutation({
    mutationFn: (value: "enter" | "mod_enter") =>
      p.command(conversationCommands.setSendKey, { sendKey: value }),
    onSuccess: (result) => client.setQueryData(sendKey, result),
  });
  const roster = useQuery({
    queryKey: [...key(p), "mentions", channelId],
    enabled: mention && !!channelId,
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.mentionable,
        { channelId: channelId ?? "" },
        signal,
      ),
  });
  const choose = (value: ComposerReviewActionValue) => {
    if (commentOnlyReason && value !== "comment") return;
    onVerdict(value === "request-changes" ? "request_changes" : value);
  };
  const mod = pref.data?.sendKey === "mod_enter";
  const placeholder =
    verdict === "approve"
      ? "Add an optional comment"
      : verdict === "request_changes"
        ? "Describe the changes you're requesting"
        : "Reply...";
  if (writeWithAi && p.location.id)
    return (
      <ReviewAgentComposer
        p={p}
        threadId={p.location.id}
        onWrite={() => setWriteWithAi(false)}
      />
    );
  return (
    <ConversationFileMentions
      {...p}
      sourceChannelId={channelId}
      source={fileQuery === undefined ? body : "[["}
    >
      <div
        ref={focus.container}
        className="flex min-h-0 flex-col"
        inert={pending}
        onFocusCapture={(event) => focus.onFocus(event.target)}
        onBlurCapture={(event) => focus.onBlur(event.relatedTarget)}
      >
        {mention && (
          <fieldset
            aria-label="Mention a member"
            className="flex flex-wrap gap-1"
          >
            {roster.data?.map((member) => (
              <Button
                key={member.id}
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChange(
                    body +
                      ` [@${member.name.replaceAll("]", "\\]")}](member://${member.id}) `,
                  );
                  setMention(false);
                }}
              >
                {member.name}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setMention(false)}>
              Close
            </Button>
          </fieldset>
        )}
        {fileQuery !== undefined && (
          <ReviewFilePicker
            query={fileQuery}
            onQuery={setFileQuery}
            onPick={(link) => onChange(`${body} ${link} `)}
            close={() => setFileQuery(undefined)}
          />
        )}
        <Composer
          placeholder={placeholder}
          state={focus.focused ? "focus" : "default"}
          size={
            p.placement === "split"
              ? "compact"
              : p.placement === "floating" || p.placement === "drawer"
                ? "floating"
                : "standard"
          }
          contextBar={{
            context: "pull-request",
            reviewAction: {
              value:
                verdict === "request_changes" ? "request-changes" : verdict,
              commentOnlyReason,
              onValueChange: choose,
            },
            writingMode: {
              value: "write",
              onValueChange: (mode) => {
                if (mode === "write-with-ai") setWriteWithAi(true);
              },
            },
          }}
          showPrivate={showPrivate}
          isPrivate={isPrivate}
          onPrivateChange={onPrivateChange}
          showSendToChannel={false}
          onMention={() => setMention(!mention)}
          onAttach={() => setFileQuery("")}
          sendKey={mod ? "mod-enter" : "enter"}
          onSendKeyChange={(value) =>
            saveKey.mutate(value === "mod-enter" ? "mod_enter" : "enter")
          }
          onSend={() => {
            if (canSubmit) onSubmit();
          }}
          sendDisabled={!canSubmit || pending}
          editor={
            <div
              onKeyDownCapture={(e) => {
                if (
                  e.nativeEvent.isComposing ||
                  e.nativeEvent.keyCode === 229 ||
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  !(e.target instanceof Element) ||
                  !e.target.closest("[contenteditable=true]") ||
                  e.target.closest("pre") ||
                  e.target.closest("[aria-expanded=true]")
                )
                  return;
                if (mod && !(e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                if (canSubmit && !pending) onSubmit();
              }}
            >
              {inlineComments}
              <MarkdownEditor
                layout="message"
                value={body}
                onChange={onChange}
                ariaLabel="Review"
                placeholder={placeholder}
              />
            </div>
          }
        />
        {(saveKey.error || roster.error) && (
          <p role="alert">{(saveKey.error ?? roster.error)?.message}</p>
        )}
      </div>
    </ConversationFileMentions>
  );
}

/**
 * Write with AI beside a PR's review actions (04 2-1): the same composer
 * switches in place to an Agent composer that replies under the PR thread,
 * and choosing Write brings the review composer back.
 */
function ReviewAgentComposer({
  p,
  threadId,
  onWrite,
}: {
  p: ScreenProps;
  threadId: string;
  onWrite: () => void;
}) {
  const thread = useQuery({
    queryKey: [...key(p), "thread", threadId],
    queryFn: ({ signal }) =>
      p.command(conversationCommands.getThread, { threadId }, signal),
  });
  const channelId = thread.data?.thread.channelId;
  const channel = useQuery({
    queryKey: [...key(p), "channel", channelId],
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.getChannel,
        { channelId: channelId ?? "" },
        signal,
      ),
    enabled: !!channelId,
  });
  const error = thread.error ?? channel.error;
  if (error)
    return (
      <LoadErrorLine
        className="p-4"
        message="Couldn't open Write with AI."
        error={error}
        onRetry={() => {
          if (thread.error) void thread.refetch();
          else void channel.refetch();
        }}
      />
    );
  if (!thread.data || !channel.data) return null;
  return (
    <PostComposer
      {...p}
      channel={channel.data}
      parent={thread.data.thread}
      startWithAi
      onWrite={onWrite}
    />
  );
}

function ReviewFilePicker({
  query,
  onQuery,
  onPick,
  close,
}: {
  query: string;
  onQuery: (query: string) => void;
  onPick: (link: string) => void;
  close: () => void;
}) {
  const files = useMarkdownFiles() ?? {};
  const options = pickerFiles(files, query);
  return (
    <fieldset className="grid gap-1" aria-label="Attach a project file">
      <Input
        aria-label="Find project file"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
      />
      <FilePickerMenu
        state={files.pickerState ?? "ready"}
        files={options}
        onSelect={(item) => {
          const file = options.find(
            (f) => f.path === item.path && f.project === item.project,
          );
          if (!file) return;
          const link = file.href
            ? `[${file.path.replaceAll("]", "\\]")}](<${file.href}>)`
            : `[[${pickerWikiTarget(file, files)}]]`;
          onPick(link);
          close();
        }}
      />
      <Button variant="ghost" size="sm" onClick={() => close()}>
        Cancel
      </Button>
    </fieldset>
  );
}
