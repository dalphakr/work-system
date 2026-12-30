import { Menu } from "@base-ui/react/menu";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor, type MarkdownEditorHandle } from "@work-system/editor";
import { conversationCommands } from "@work-system/protocol/conversations";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import {
  Composer,
  type ComposerProps,
  type ComposerRowAnchor,
  type ComposerSize,
} from "@work-system/ui/patterns/composer/composer";
import { FileIcon, LayoutGridIcon, UploadIcon } from "lucide-react";
import { type MouseEvent, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { useComposerFileDrop } from "../conversations/composer-file-drop";
import { useComposerFocus } from "../conversations/composer-focus";
import { key } from "../conversations/data";
import type { useFileMentionSelection } from "../conversations/file-mention-selection";
import { ConversationFileMentions } from "../conversations/file-mentions";
import type { PluginDraftAuthor } from "../conversations/plugin-composer";
import {
  UploadCancelled,
  type useUploads,
} from "../conversations/upload-queue";
import { createAppPicker } from "../plugins/app-picker";
import { InstalledAppIcon } from "../plugins/installed-app-icon";
import { msg } from "./client";

type Props = Pick<ScreenProps, "session" | "command" | "navigate"> & {
  projectId?: string;
  size?: ComposerSize;
  contextBarContext?: "channel" | "data-channel";
  quote?: ComposerProps["quote"];
  onRemoveQuote?: ComposerProps["onRemoveQuote"];
  rowAnchor?: ComposerRowAnchor;
  value: string;
  onChange: (value: string) => void;
  mentions: ReturnType<typeof useFileMentionSelection>;
  uploads: ReturnType<typeof useUploads>;
  onSend: () => void;
  label: string;
  disabled: boolean;
  isPrivate: boolean;
  onPrivateChange: (value: boolean) => void;
  /** The comment channel once it exists. Apps attribute their posts to it (07 PW-06, PW-07). */
  channelId?: string | null;
  /** The app whose view put a draft in this field (07 AG-06). */
  draftedBy?: PluginDraftAuthor;
};

export function ReplyEditor(p: Props) {
  const client = useQueryClient(),
    focus = useComposerFocus(),
    queryKey = [...key(p), "send-key"];
  const pref = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      p.command(conversationCommands.getSendKey, {}, signal),
  });
  const [error, setError] = useState("");
  const [attachOpen, setAttachOpen] = useState(false);
  const attachButton = useRef<HTMLButtonElement>(null);
  const pendingAppPicker = useRef(false);
  const editor = useRef<MarkdownEditorHandle>(null),
    input = useRef<HTMLInputElement>(null);
  const sendKey = pref.data?.sendKey ?? "enter",
    blocked = p.disabled || p.uploads.busy || !p.value.trim();
  const openAppPicker = useMemo(
    () => (p.channelId ? createAppPicker(p.channelId) : undefined),
    [p.channelId],
  );
  function send() {
    if (!blocked) p.onSend();
  }
  function uploadError(error: unknown) {
    if (!(error instanceof UploadCancelled)) setError(msg(error));
  }
  function upload(files: File[], source: "drop" | "picker") {
    if (!files.length) return;
    setError("");
    editor.current?.insertFiles(files, source);
  }
  const dropOverlay = useComposerFileDrop(focus.container, (files) => {
    upload(files, "drop");
  });
  return (
    <div
      ref={focus.container}
      className="[&_.work-markdown-editor-content:focus]:outline-none"
      onFocusCapture={(event) => focus.onFocus(event.target)}
      onBlurCapture={(event) => focus.onBlur(event.relatedTarget)}
    >
      {dropOverlay}
      <Composer
        size={p.size}
        state={focus.focused || attachOpen || p.value ? "focus" : "default"}
        placeholder={p.label}
        contextBar={{ context: p.contextBarContext ?? "channel" }}
        quote={p.quote}
        onRemoveQuote={p.onRemoveQuote}
        rowAnchor={p.rowAnchor}
        draftedBy={
          p.draftedBy?.pluginId
            ? {
                ...p.draftedBy,
                icon: (
                  <InstalledAppIcon
                    pluginId={p.draftedBy.pluginId}
                    session={p.session}
                  />
                ),
              }
            : p.draftedBy
        }
        editor={
          <ConversationFileMentions
            {...p}
            source={p.value}
            uploads={p.uploads.body}
          >
            <MarkdownEditor
              ref={editor}
              layout="message"
              ariaLabel={p.label}
              placeholder={p.label}
              value={p.value}
              onChange={p.onChange}
              fileMentions={p.mentions.files}
              onFileMentionsChange={p.mentions.change}
              onInsertFiles={p.uploads.insert}
              onInsertFilesError={uploadError}
              onRemoveUpload={p.uploads.removeById}
              hostPicker={openAppPicker}
              hostPickerScope="app"
              sendKey={sendKey}
              onSend={send}
            />
          </ConversationFileMentions>
        }
        isPrivate={p.isPrivate}
        onPrivateChange={p.onPrivateChange}
        showSendToChannel={false}
        sendDisabled={blocked}
        sendDisabledReason={p.uploads.sendDisabledReason}
        notice={p.uploads.notice}
        uploads={p.uploads.status}
        sendKey={sendKey === "mod_enter" ? "mod-enter" : "enter"}
        onSendKeyChange={(value) => {
          void p
            .command(conversationCommands.setSendKey, {
              sendKey: value === "mod-enter" ? "mod_enter" : "enter",
            })
            .then((setting) => client.setQueryData(queryKey, setting))
            .catch((e) => setError(msg(e)));
        }}
        onAttach={(event?: MouseEvent<HTMLButtonElement>) => {
          if (!event) return;
          attachButton.current = event.currentTarget;
          attachButton.current.setAttribute("aria-haspopup", "menu");
          attachButton.current.setAttribute("aria-expanded", "true");
          setAttachOpen(true);
        }}
        onSend={send}
      />
      <Menu.Root
        open={attachOpen}
        onOpenChange={(open) => {
          setAttachOpen(open);
          attachButton.current?.setAttribute("aria-expanded", String(open));
        }}
        onOpenChangeComplete={(open) => {
          if (open || !pendingAppPicker.current) return;
          // The app menu needs a focused editor, which the open menu would
          // take back, so it starts once the attach menu has closed.
          pendingAppPicker.current = false;
          editor.current?.openAppPicker();
        }}
      >
        <Menu.Portal>
          <Menu.Positioner
            anchor={attachButton}
            side="top"
            align="start"
            sideOffset={4}
            className="isolate z-50"
          >
            <Menu.Popup
              aria-label="Attach"
              finalFocus={false}
              className="min-w-44 rounded-lg bg-popover p-1 shadow-md ring-1 ring-border"
            >
              <DropdownMenuItem
                onClick={() => editor.current?.openFilePicker()}
              >
                <FileIcon /> Link to file
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => input.current?.click()}>
                <UploadIcon /> Upload from computer
              </DropdownMenuItem>
              {openAppPicker && (
                <DropdownMenuItem
                  onClick={() => {
                    pendingAppPicker.current = true;
                  }}
                >
                  <LayoutGridIcon /> Add app…
                </DropdownMenuItem>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <input
        type="file"
        ref={input}
        hidden
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          upload(files, "picker");
        }}
      />
      {error && (
        <p role="alert" className="px-4 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
