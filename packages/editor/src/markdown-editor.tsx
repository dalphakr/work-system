import "@work-system/markdown/styles.css";
import "./styles.css";
import type { ChainedCommands, Editor } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import { closeHistory } from "@tiptap/pm/history";
import type { ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { isInTable, selectedRect } from "@tiptap/pm/tables";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import {
  type MarkdownFileContext,
  type MarkdownFileOption,
  pickerFiles,
  pickerWikiTarget,
  revealNamedAnchor,
  useMarkdownFiles,
} from "@work-system/markdown";
import type { MarkdownBlockTransfer } from "@work-system/markdown/block-links";
import {
  imageUrl,
  type SkillReference,
  wikiFileName,
} from "@work-system/markdown/syntax";
import type { TeamMention } from "@work-system/markdown/team-mentions";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import { Input } from "@work-system/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@work-system/ui/components/ui/native-select";
import type {
  ComposerEditorSlashMenu,
  ComposerHarnessSkillInput,
} from "@work-system/ui/patterns/composer/composer-harness-menu";
import {
  ComposerSlashEmpty,
  ComposerSlashMenu,
  type ComposerSlashOption,
  composerSlashOptionDomId,
  filterComposerSlashOptions,
} from "@work-system/ui/patterns/composer/composer-slash-menu";
import { FilePickerMenu } from "@work-system/ui/patterns/files/file-picker";
import { Plus } from "lucide-react";
import {
  type Ref,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { backspaceCallout, blockAtCursor } from "./block-actions";
import {
  canOpenFilePicker,
  getActiveTurnIntoBlockId,
  getSlashBlockCommandSpecs,
  hasContextFilePicker,
} from "./block-commands";
import { BlockMenu } from "./block-menu";
import { BlockOptionIcon } from "./block-option-icon";
import { selectedBlockText, takeTransferredBlocks } from "./block-transfer";
import {
  applyConversationLink,
  codeBlockTypes,
  dropConversationLink,
  pasteMarkdownOrConversationLink,
} from "./conversation-links";
import { bindSource, writeDocument } from "./document";
import { EditorOverlay } from "./editor-overlay";
import {
  editorExtensions,
  inlineReferencesChanged,
  placeholderChanged,
} from "./extensions";
import {
  openFileMentions,
  resolveTypedWiki,
  writeFileMentions,
} from "./file-mentions";
import { queryBlockName, runQueryEvent } from "./file-query-code-view";
import { FormatToolbar } from "./format-toolbar";
import {
  bindHostPicker,
  type HostPickerScope,
  type MarkdownHostPicker,
} from "./host-picker";
import { canApplyLinkInput } from "./link-input";
import {
  type AttachmentUploadPlacement,
  type MarkdownMedia,
  type MediaInsertion,
  removeAttachmentNodes,
  reserveAttachmentUploads,
  reserveMediaInsertion,
  type StagedMediaInsertion,
  stageMediaInsertion,
} from "./media-insertion";
import {
  getSelectionToolbarState,
  isFocusToolbarShortcut,
  matchFormatShortcut,
} from "./selection-toolbar";
import { composerSkills } from "./skill-chip";

const nestedBlocks = {
  defaultRules: false,
  rules: [
    {
      id: "whole-blocks",
      evaluate: ({
        depth,
        node,
      }: {
        depth: number;
        node: { isBlock: boolean; type: { name: string } };
      }) =>
        node.isBlock &&
        (depth === 1 ||
          ["callout", "details", "blockquote"].includes(node.type.name))
          ? 0
          : 1000,
    },
  ],
};

const blockHandlePosition = { placement: "left" } as const;
// The document selection extends 6px into the gutter. Keep a 4px gap
// between it and the grip for both DragHandle and keyboard positioning.
const documentHandleOffset = 10;

function blockTextAnchor(editor: Editor, pos: number) {
  const { view } = editor;
  if (pos < 0 || pos >= view.state.doc.content.size) return;
  const element = view.nodeDOM(pos);
  const block = view.state.doc.nodeAt(pos);
  if (!(element instanceof HTMLElement) || !block) return;
  let textPos = block.isTextblock ? pos + 1 : undefined;
  if (textPos === undefined) {
    block.descendants((node, offset) => {
      if (textPos !== undefined) return false;
      if (!node.isTextblock) return true;
      textPos = pos + offset + 2;
      return false;
    });
  }
  const anchor = textPos;
  const documentLayout = view.dom.closest('[data-layout="document"]');
  return {
    contextElement: element,
    getBoundingClientRect() {
      const bounds = element.getBoundingClientRect();
      const line = anchor === undefined ? bounds : view.coordsAtPos(anchor);
      const left =
        documentLayout && element.matches("li") && element.parentElement
          ? element.parentElement.getBoundingClientRect().left
          : bounds.left;
      return new DOMRect(
        left - (documentLayout ? documentHandleOffset : 0),
        (line.top + line.bottom) / 2,
        bounds.width,
        0,
      );
    },
  };
}

function positionBlockControls(
  editor: Editor,
  pos: number,
  controls: HTMLElement | null,
  keyboard: boolean,
) {
  const wrapper = controls?.parentElement;
  const anchor = blockTextAnchor(editor, pos)?.getBoundingClientRect();
  if (!controls || !wrapper || !anchor) return;
  const origin = wrapper.getBoundingClientRect();
  const x = `${anchor.left - origin.left - controls.offsetWidth}px`;
  const y = `${anchor.top - origin.top - controls.offsetHeight / 2}px`;
  if (keyboard) {
    controls.dataset.keyboard = "";
    controls.style.setProperty("--block-keyboard-x", x);
    controls.style.setProperty("--block-keyboard-y", y);
  } else {
    controls.style.left = x;
    controls.style.top = y;
  }
}

export interface MarkdownEditorHandle {
  /** Start the same inline file picker as typing [[ at the current selection. */
  openFilePicker: () => boolean;
  /** Start the host's app menu as typing $ at the current selection (07 PW-07). */
  openAppPicker: () => boolean;
  /**
   * Replace the typed mention at the caret and leave the caret after the chip. A
   * cloud Agent passes its agent:// href (P-249); members use member://{id}.
   */
  insertMemberMention: (
    person: { id: string; name: string; href?: string },
    token?: string,
  ) => boolean;
  insertTeamMention: (team: TeamMention, token?: string) => boolean;
  mentionToken: () => string | undefined;
  insertFiles: (
    files: readonly File[],
    source?: "paste" | "drop" | "picker",
  ) => boolean;
  removeAttachment: (id: string) => boolean;
  reserveMediaInsertion: (point?: {
    left: number;
    top: number;
  }) => MediaInsertion | undefined;
  stageMediaInsertion: (point: {
    left: number;
    top: number;
  }) => StagedMediaInsertion | undefined;
}

export type MarkdownTextSelection = Pick<TextSelection, "anchor" | "head">;

function textSelection(editor: Editor): MarkdownTextSelection | undefined {
  const { selection } = editor.state;
  if (selection instanceof TextSelection)
    return { anchor: selection.anchor, head: selection.head };
}

function restoreTextSelection(
  editor: Editor,
  selection?: MarkdownTextSelection,
) {
  if (!selection) return;
  const { anchor, head } = selection;
  const { doc } = editor.state;
  if (
    [anchor, head].some(
      (pos) =>
        !Number.isInteger(pos) ||
        pos < 0 ||
        pos > doc.content.size ||
        !doc.resolve(pos).parent.inlineContent,
    )
  )
    return;
  editor.commands.setTextSelection({ from: anchor, to: head });
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Authorised selections for this value, including when reopening a message. */
  fileMentions?: readonly SelectedFileMention[];
  onFileMentionsChange?: (
    body: string,
    mentions: SelectedFileMention[],
  ) => void;
  placeholder?: string;
  revealLine?: number;
  revealAnchor?: string;
  ariaLabel?: string;
  layout?: "document" | "message";
  sendKey?: "enter" | "mod_enter";
  onSend?: () => void;
  onKeyDown?: (event: KeyboardEvent) => boolean;
  blockTransfer?: MarkdownBlockTransfer;
  hostPicker?: MarkdownHostPicker;
  /** Use "app" when the composer provides its own member and file menus. */
  hostPickerScope?: HostPickerScope;
  ref?: Ref<MarkdownEditorHandle>;
  onSelectionChange?: () => void;
  /** A message draft can survive the editor being unmounted or moved to a new gateway. */
  draftTextSelection?: {
    read: () => MarkdownTextSelection | undefined;
    save: (selection: MarkdownTextSelection | undefined) => void;
  };
  /**
   * An IME composition started or ended, including a cancelled one. WebKit adds composed
   * text to the value only when composition ends.
   */
  onComposingChange?: (composing: boolean) => void;
  onImagePaste?: (
    event: ClipboardEvent,
    images: readonly File[],
    insertion: StagedMediaInsertion,
  ) => void;
  onInsertFiles?: (
    files: readonly File[],
    source: "paste" | "drop" | "picker",
    signal: AbortSignal,
    placement?: AttachmentUploadPlacement,
  ) => Promise<readonly MarkdownMedia[]>;
  onInsertFilesError?: (error: unknown) => void;
  /** Called when an in-flight upload placeholder is removed directly inside the editor. */
  onRemoveUpload?: (id: string) => void;
  slashMenu?: ComposerEditorSlashMenu;
  /** The harness that advertised the current slash menu's skills. */
  skillHarness?: SkillReference["harness"];
  onSkillsChange?: (skills: readonly ComposerHarnessSkillInput[]) => void;
  /** Advance on a successful send or explicit reset, including an empty Markdown draft. */
  draftRevision?: number;
  /** Overrides MarkdownFileContext.resolveConversationLink when no file provider wraps the editor. */
  resolveConversationLink?: MarkdownFileContext["resolveConversationLink"];
  teamMentions?: readonly TeamMention[];
  selfMentionId?: string;
  /** File-document inline comment action shown in the selection formatting toolbar (06 FA-02). */
  onComment?: () => void;
}

interface PickerTrigger {
  kind: "block" | "file";
  query: string;
  from: number;
  to: number;
  splitFrom?: number;
}

function currentLine(position: ResolvedPos) {
  const { parent, parentOffset } = position;
  let lineStart = 0;
  let lineEnd = parent.content.size;
  parent.forEach((node, offset) => {
    if (node.type.name !== "hardBreak") return;
    if (offset < parentOffset) lineStart = offset + node.nodeSize;
    else lineEnd = Math.min(lineEnd, offset);
  });
  const before = parent.textBetween(lineStart, parentOffset, "\n", "\ufffc");
  return { lineStart, before, atLineEnd: parentOffset === lineEnd };
}

function insertMention(
  editor: Editor | null,
  label: string,
  token: string | undefined,
  href?: string,
) {
  if (!editor?.isEditable || editor.isDestroyed || editor.view.composing)
    return false;
  const { selection, schema, storedMarks, tr } = editor.state;
  const { $to } = selection;
  const mention = schema.marks.mention;
  if (
    !mention ||
    !$to.parent.isTextblock ||
    $to.parent.type.spec.code ||
    editor.isActive("code")
  )
    return false;
  const { before } = currentLine($to);
  if (token && (!selection.empty || !before.endsWith(token))) return false;

  const marks = (storedMarks ?? $to.marks()).filter(
    (mark) => !["mention", "link", "preservedAddress"].includes(mark.type.name),
  );
  const content = [
    schema.text(label, href ? [...marks, mention.create({ href })] : marks),
    schema.text(" ", marks),
  ];
  if (!token && before && !/\s$/u.test(before))
    content.unshift(schema.text(" ", marks));
  tr.replaceWith($to.pos - (token?.length ?? 0), $to.pos, content);
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map($to.pos)));
  tr.setStoredMarks(marks).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

function pickerTrigger(
  editor: Editor | null,
  harness: boolean,
): PickerTrigger | null {
  if (!editor) return null;
  const { empty, $from } = editor.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code)
    return null;
  const { lineStart, before, atLineEnd } = currentLine($from);
  if ($from.parent.type.name === "paragraph") {
    const slash = harness ? /^\/([^/\n\ufffc]*)$/u : /^\/([\w -]*)$/;
    const block = slash.exec(before)?.[1];
    if (block !== undefined && atLineEnd && $from.depth === 1) {
      const from = $from.start() + lineStart;
      return {
        kind: "block",
        query: block,
        from,
        to: $from.pos,
        splitFrom: lineStart ? from - 1 : undefined,
      };
    }
  }
  if (editor.isActive("code")) return null;
  const file = /(?<!\\)\[\[([^[\]\n]*)$/.exec(before);
  if (file && file[1] !== undefined) {
    return {
      kind: "file",
      query: file[1],
      from: $from.pos - file[0].length,
      to: $from.pos,
    };
  }
  return null;
}

function isBlankEditor(editor: Editor | null) {
  return (
    editor?.isEmpty &&
    editor.state.doc.children.every((node) => node.type.name === "paragraph")
  );
}

function clearBlockTrigger(editor: Editor, range: PickerTrigger) {
  const chain = editor
    .chain()
    .focus()
    .deleteRange({ from: range.splitFrom ?? range.from, to: range.to });
  return range.splitFrom === undefined ? chain : chain.splitBlock();
}

function shiftLineBreak(editor: Editor): boolean {
  const { empty, $from } = editor.state.selection;
  if (editor.isActive("codeBlock"))
    return editor.commands.command(({ tr }) => {
      tr.insertText("\n");
      return true;
    });
  if (!empty) return false;
  if (editor.isActive("heading")) {
    const position = $from.after();
    const next = editor.state.doc.resolve(position).nodeAfter;
    if (next?.type.name === "paragraph" && !next.content.size)
      return editor.commands.setTextSelection(position + 1);
    return editor
      .chain()
      .insertContentAt(
        position,
        { type: "paragraph" },
        { updateSelection: false },
      )
      .setTextSelection(position + 1)
      .run();
  }

  const previousBreak = $from.nodeBefore?.type.name === "hardBreak";
  const nextBreak = $from.nodeAfter?.type.name === "hardBreak";
  const emptyLine = previousBreak && (!$from.nodeAfter || nextBreak);
  if (editor.isActive("blockquote")) {
    if ($from.parent.content.size === 0)
      return editor.commands.lift("blockquote");
    if (emptyLine)
      return editor
        .chain()
        .deleteRange({ from: $from.pos - 1, to: $from.pos })
        .splitBlock()
        .lift("blockquote")
        .run();
  }
  if ($from.depth === 1 && $from.parent.type.name === "paragraph" && emptyLine)
    return editor
      .chain()
      .deleteRange({
        from: $from.pos - 1,
        to: $from.pos + (nextBreak ? 1 : 0),
      })
      .splitBlock()
      .run();
  return false;
}

const wrappedLineShortcuts: Record<
  string,
  (chain: ChainedCommands) => ChainedCommands
> = {
  "- ": (chain) => chain.toggleBulletList(),
  "1. ": (chain) => chain.toggleOrderedList(),
  "[] ": (chain) => chain.toggleTaskList(),
  "> ": (chain) => chain.setBlockquote(),
  "```": (chain) => chain.setCodeBlock(),
};

function afterLineBreakShortcut(
  editor: Editor,
  position: number,
  text: string,
) {
  if (text !== " " && text !== "`") return false;
  const cursor = editor.state.doc.resolve(position);
  if (cursor.depth !== 1 || cursor.parent.type.name !== "paragraph")
    return false;
  const { lineStart, before } = currentLine(cursor);
  if (!lineStart) return false;
  const marker = before + text;
  const levels = [1, 2, 3, 4, 5, 6] as const;
  const level = /^#{1,6} $/.test(marker)
    ? levels[before.length - 1]
    : undefined;
  const command = Object.hasOwn(wrappedLineShortcuts, marker)
    ? wrappedLineShortcuts[marker]
    : undefined;
  if (!command && !level) return false;

  const from = cursor.start() + lineStart;
  const chain = clearBlockTrigger(editor, {
    kind: "block",
    query: "",
    from,
    splitFrom: from - 1,
    to: position,
  });
  return (
    (level ? chain.setHeading({ level }) : command?.(chain))?.run() ?? false
  );
}

function insertFile(
  editor: Editor,
  range: PickerTrigger,
  file: MarkdownFileOption,
  context: NonNullable<ReturnType<typeof useMarkdownFiles>>,
  trackSelection: boolean,
) {
  const label = file.path.split("/").at(-1) ?? file.path;
  const wiki = pickerWikiTarget(file, context);
  const path =
    file.href ??
    (trackSelection && /\.md$/i.test(file.path) && wiki === file.path
      ? wikiFileName(file.path)
      : wiki);
  const projectId = file.projectId ?? context.currentProjectId;
  const selectedFile =
    trackSelection && projectId
      ? { projectId, path: file.path, ...(file.line && { line: file.line }) }
      : null;
  const raw = file.href
    ? `[${label.replace(/[\\[\]]/g, "\\$&")}](<${file.href}>)`
    : `[[${path}]]`;
  editor
    .chain()
    .focus()
    .insertContentAt(
      { from: range.from, to: range.to },
      {
        type: "rawInline",
        attrs: { raw, path, label, wiki: !file.href, selectedFile },
      },
    )
    .run();
}

function setColumnAlignment(editor: Editor, align: string) {
  const { state, view } = editor;
  if (!isInTable(state)) return;
  const rect = selectedRect(state);
  const positions = rect.map.cellsInRect({
    ...rect,
    top: 0,
    bottom: rect.map.height,
  });
  const transaction = state.tr;
  for (const offset of positions) {
    const position = rect.tableStart + offset;
    const cell = transaction.doc.nodeAt(position);
    if (cell)
      transaction.setNodeMarkup(position, undefined, {
        ...cell.attrs,
        align: align || null,
      });
  }
  view.dispatch(transaction);
  editor.commands.focus();
}

export function MarkdownEditor(props: MarkdownEditorProps) {
  return <EditorDraft key={props.draftRevision} {...props} />;
}

function EditorDraft({
  value,
  onChange,
  fileMentions,
  onFileMentionsChange,
  placeholder = "Write something…",
  revealLine,
  revealAnchor,
  ariaLabel = "Markdown editor",
  layout = "document",
  sendKey,
  onSend,
  onKeyDown,
  blockTransfer,
  hostPicker,
  hostPickerScope = "all",
  ref,
  onSelectionChange,
  draftTextSelection,
  onComposingChange,
  onImagePaste,
  onInsertFiles,
  onInsertFilesError,
  onRemoveUpload,
  slashMenu,
  skillHarness,
  onSkillsChange,
  resolveConversationLink,
  teamMentions,
  selfMentionId,
  onComment,
}: MarkdownEditorProps) {
  const files = useMarkdownFiles();
  const pickerId = useId();
  const linkInputId = useId();
  const filePicker = useRef<HTMLDivElement>(null);
  const formatToolbarRef = useRef<HTMLDivElement>(null);
  const toolbarRangeRef = useRef<{ from: number; to: number } | null>(null);
  const hoveredBlock = useRef(-1);
  const dragged = useRef(false);
  const blockGrip = useRef<HTMLButtonElement>(null);
  const keyboardBlock = useRef<number | null>(null);
  const latest = useRef({
    onChange,
    onFileMentionsChange,
    placeholder,
    files,
    blockTransfer,
    hostPicker,
    hostPickerScope,
    resolveConversationLink,
    teamMentions,
    selfMentionId,
    onComment,
    sendKey,
    onSend,
    onKeyDown,
    onSkillsChange,
    onInsertFiles,
    onInsertFilesError,
    onRemoveUpload,
    onImagePaste,
    onSelectionChange,
    draftTextSelection,
    onComposingChange,
  });
  const [initial] = useState(() =>
    openFileMentions(
      value,
      fileMentions,
      files?.origin,
      files?.projectPictures,
    ),
  );
  const mentionSnapshot = useRef(JSON.stringify(fileMentions ?? []));
  const restoredMentions = useRef(mentionSnapshot.current);
  const restoredProjectPictures = useRef(!!files?.projectPictures);
  const source = useRef({ value, document: initial });
  const skillsSnapshot = useRef("[]");
  const uploadIdsRef = useRef<Set<string>>(new Set());
  const pickerKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const hostPickerKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const [activeOption, setActiveOption] = useState(0);
  const [addedBlock, setAddedBlock] = useState<number>();
  const [mediaError, setMediaError] = useState<string>();
  const [dismissed, setDismissed] = useState<{ from: number; to: number }>();
  const [dismissedToolbar, setDismissedToolbar] = useState<{
    from: number;
    to: number;
  }>();
  const [linkInput, setLinkInput] = useState<{
    value: string;
    href: string;
    position: number;
    kind?: "image";
  }>();

  useLayoutEffect(() => {
    latest.current = {
      onChange,
      onFileMentionsChange,
      placeholder,
      files,
      blockTransfer,
      hostPicker,
      hostPickerScope,
      resolveConversationLink,
      teamMentions,
      selfMentionId,
      onComment,
      sendKey,
      onSend,
      onKeyDown,
      onSkillsChange,
      onInsertFiles,
      onInsertFilesError,
      onRemoveUpload,
      onImagePaste,
      onSelectionChange,
      draftTextSelection,
      onComposingChange,
    };
  }, [
    onChange,
    onFileMentionsChange,
    placeholder,
    files,
    blockTransfer,
    hostPicker,
    hostPickerScope,
    resolveConversationLink,
    teamMentions,
    selfMentionId,
    onComment,
    sendKey,
    onSend,
    onKeyDown,
    onSkillsChange,
    onInsertFiles,
    onInsertFilesError,
    onRemoveUpload,
    onImagePaste,
    onSelectionChange,
    draftTextSelection,
    onComposingChange,
  ]);

  const updateSkills = useCallback((instance: Editor) => {
    const skills = composerSkills(instance.state.doc);
    const snapshot = JSON.stringify(skills);
    if (snapshot === skillsSnapshot.current) return;
    skillsSnapshot.current = snapshot;
    latest.current.onSkillsChange?.(skills);
  }, []);

  const syncUploads = useCallback((instance: Editor) => {
    const next = new Set<string>();
    instance.state.doc.descendants((node) => {
      if (
        node.type.name === "attachmentUpload" &&
        typeof node.attrs.id === "string" &&
        node.attrs.id
      )
        next.add(node.attrs.id);
      return true;
    });
    const removed: string[] = [];
    for (const id of uploadIdsRef.current) {
      if (!next.has(id)) removed.push(id);
    }
    uploadIdsRef.current = next;
    for (const id of removed) latest.current.onRemoveUpload?.(id);
  }, []);

  useLayoutEffect(() => {
    latest.current.onSkillsChange?.([]);
  }, []);

  const insertFiles = useCallback(
    (
      instance: Editor,
      list: readonly File[],
      source: "paste" | "drop" | "picker",
      position?: number,
    ) => {
      const apply = latest.current.onInsertFiles;
      if (!apply || !list.length) return false;
      const range =
        position === undefined
          ? instance.state.selection
          : { from: position, to: position };
      const insertion = reserveMediaInsertion(instance, range);
      const rawPlacement = reserveAttachmentUploads(instance, range);
      let placed = false;
      const placement: AttachmentUploadPlacement = {
        place(items) {
          const ok = rawPlacement.place(items);
          if (ok) {
            placed = true;
            insertion.cancel();
          }
          return ok;
        },
        resolve: rawPlacement.resolve,
        remove: rawPlacement.remove,
        cancel: rawPlacement.cancel,
      };
      const controller = new AbortController();
      const abort = () => controller.abort();
      instance.on("destroy", abort);
      setMediaError(undefined);
      void Promise.resolve()
        .then(() => apply(list, source, controller.signal, placement))
        .then((media) => {
          if (placed || controller.signal.aborted) return;
          if (!insertion.insert(media))
            throw new Error("Couldn't insert the attachment.");
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (latest.current.onInsertFilesError)
            latest.current.onInsertFilesError(error);
          else
            setMediaError(
              error instanceof Error
                ? error.message
                : "Couldn't insert the attachment.",
            );
        })
        .finally(() => {
          insertion.cancel();
          placement.cancel();
          instance.off("destroy", abort);
        });
      return true;
    },
    [],
  );

  const editor: Editor | null = useEditor({
    immediatelyRender: false,
    extensions: editorExtensions(
      () => latest.current.placeholder,
      (url) => imageUrl(url, latest.current.files),
      (raw) =>
        latest.current.onFileMentionsChange
          ? resolveTypedWiki(raw, latest.current.files)
          : undefined,
      () => latest.current.files?.projectIssueLinks,
      Boolean(files?.renderQueryResult),
      (id) =>
        latest.current.selfMentionId === id ||
        latest.current.files?.resolveMemberMention?.(id)?.isSelf === true,
      () => latest.current.teamMentions ?? [],
      files?.renderConversationLink
        ? (href, position) => setLinkInput({ href, value: href, position })
        : undefined,
    ),
    content: initial.content,
    editorProps: {
      attributes: {
        class: "work-markdown-body work-markdown-editor-content",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel,
      },
      handleDOMEvents: {
        keydown(_view, event) {
          // Enter activates the focused reference chip; it must not send the draft.
          return (
            event.target instanceof Element &&
            !!event.target.closest("[data-editor-thread-reference-control]")
          );
        },
        copy(view, event) {
          const transfer = latest.current.blockTransfer;
          if (!transfer || !editor) return false;
          const text = selectedBlockText(
            editor,
            source.current.document,
            view.state.selection.content(),
          );
          if (!text || !transfer.write(event, text)) return false;
          event.preventDefault();
          return true;
        },
      },
      handleKeyDown: (view, event) => {
        if (event.isComposing || event.keyCode === 229) return false;
        if (
          event.key === "Backspace" &&
          !event.metaKey &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !view.composing &&
          view.editable
        ) {
          const tr = backspaceCallout(view.state);
          if (tr) {
            view.dispatch(tr.scrollIntoView());
            return true;
          }
        }
        const { onSend, onKeyDown, sendKey } = latest.current;
        const enter = event.key === "Enter";
        const modEnter =
          enter && !event.shiftKey && (event.metaKey || event.ctrlKey);
        if (onSend && modEnter) {
          event.preventDefault();
          onSend();
          return true;
        }
        if (
          hostPickerKey.current(event) ||
          pickerKey.current(event) ||
          onKeyDown?.(event)
        )
          return true;
        if (
          modEnter &&
          !event.altKey &&
          latest.current.files?.renderQueryResult
        ) {
          const { $head } = view.state.selection;
          if (queryBlockName($head.parent)) {
            const node = view.nodeDOM($head.before());
            const query =
              node instanceof HTMLElement
                ? node.querySelector("[data-file-query]")
                : null;
            if (query) {
              event.preventDefault();
              query.dispatchEvent(new Event(runQueryEvent));
              return true;
            }
          }
        }
        if (
          editor &&
          enter &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey
        ) {
          if (editor.isActive("table")) return editor.commands.setHardBreak();
          if (event.shiftKey && shiftLineBreak(editor)) return true;
          if (
            onSend &&
            sendKey === "enter" &&
            !event.shiftKey &&
            !["listItem", "taskItem", ...codeBlockTypes].some((type) =>
              editor.isActive(type),
            )
          ) {
            event.preventDefault();
            onSend();
            return true;
          }
        }
        if (isFocusToolbarShortcut(event) && toolbarRangeRef.current) {
          const target =
            formatToolbarRef.current?.querySelector<HTMLButtonElement>(
              'button[data-toolbar-item="true"][tabindex="0"]:not([disabled])',
            ) ??
            formatToolbarRef.current?.querySelector<HTMLButtonElement>(
              'button[data-toolbar-item="true"]:not([disabled])',
            );
          if (target) {
            event.preventDefault();
            event.stopPropagation();
            target.focus();
            return true;
          }
        }
        if (event.key === "Escape" && toolbarRangeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          setDismissedToolbar(toolbarRangeRef.current);
          return true;
        }
        const formatAction = matchFormatShortcut(event);
        if (formatAction === "strike") {
          event.preventDefault();
          if (!editor) return false;
          return editor.chain().focus().toggleStrike().run();
        }
        if (formatAction === "link") {
          const href = editor?.getAttributes("link").href;
          const url = typeof href === "string" ? href : "";
          event.preventDefault();
          if (!editor) return false;
          setLinkInput({
            value: url,
            href: url,
            position: editor.state.selection.head,
          });
          return true;
        }
        return false;
      },
      handleTextInput: (view, from, to, text) =>
        Boolean(
          editor &&
            !view.composing &&
            from === to &&
            afterLineBreakShortcut(editor, from, text),
        ),
      handlePaste: (_view, event) => {
        if (!editor) return false;
        const files = Array.from(event.clipboardData?.files ?? []);
        const onImagePaste = latest.current.onImagePaste;
        if (onImagePaste) {
          const images = files.filter((file) => file.type.startsWith("image/"));
          if (images.length) {
            event.preventDefault();
            onImagePaste(event, images, stageMediaInsertion(editor));
            return true;
          }
        }
        if (insertFiles(editor, files, "paste")) return true;
        if (
          takeTransferredBlocks(
            editor,
            event,
            latest.current.blockTransfer,
            () => source.current.document,
            !!latest.current.files?.projectPictures,
          )
        )
          return true;
        return pasteMarkdownOrConversationLink(
          editor,
          event.clipboardData,
          latest.current.resolveConversationLink ??
            latest.current.files?.resolveConversationLink,
        );
      },
      handleDrop: (view, event, _slice, moved) => {
        if (!editor || moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (
          latest.current.onImagePaste &&
          files.some((file) => file.type.startsWith("image/"))
        ) {
          event.preventDefault();
          return true;
        }
        const position = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        })?.pos;
        if (insertFiles(editor, files, "drop", position)) return true;
        if (
          position !== undefined &&
          takeTransferredBlocks(
            editor,
            event,
            latest.current.blockTransfer,
            () => source.current.document,
            !!latest.current.files?.projectPictures,
            position,
          )
        )
          return true;
        if (
          dropConversationLink(
            editor,
            event.dataTransfer,
            position,
            latest.current.resolveConversationLink ??
              latest.current.files?.resolveConversationLink,
          )
        ) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    },
    onSelectionUpdate: ({ editor: instance, transaction }) => {
      setAddedBlock(undefined);
      setDismissedToolbar(undefined);
      latest.current.onSelectionChange?.();
      if (!transaction.docChanged)
        latest.current.draftTextSelection?.save(textSelection(instance));
    },
    onUpdate: ({ editor: instance }) => {
      setAddedBlock(undefined);
      setDismissed(undefined);
      setDismissedToolbar(undefined);
      const current = source.current;
      const frame = latest.current;
      const tracked = frame.onFileMentionsChange
        ? writeFileMentions(current.document, instance.state.doc, frame.files)
        : undefined;
      const next =
        tracked?.body ?? writeDocument(current.document, instance.state.doc);
      const changed = next !== current.value;
      current.value = next;
      if (changed) frame.onChange(next);
      frame.draftTextSelection?.save(textSelection(instance));
      if (tracked) {
        const snapshot = JSON.stringify(tracked.mentions);
        if (changed || snapshot !== mentionSnapshot.current) {
          mentionSnapshot.current = snapshot;
          frame.onFileMentionsChange?.(next, tracked.mentions);
        }
      }
      updateSkills(instance);
      syncUploads(instance);
    },
  });

  useLayoutEffect(() => {
    if (!editor || !hostPicker) return;
    const picker = bindHostPicker(editor, hostPicker, hostPickerScope);
    hostPickerKey.current = picker.key;
    return () => {
      hostPickerKey.current = () => false;
      picker.destroy();
    };
  }, [editor, hostPicker, hostPickerScope]);

  useLayoutEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    let composing = false;
    function report(next: boolean) {
      if (composing === next) return;
      composing = next;
      latest.current.onComposingChange?.(next);
    }
    const compositionStart = () => report(true);
    const compositionEnd = () => report(false);
    dom.addEventListener("compositionstart", compositionStart);
    dom.addEventListener("compositionend", compositionEnd);
    return () => {
      dom.removeEventListener("compositionstart", compositionStart);
      dom.removeEventListener("compositionend", compositionEnd);
      report(false);
    };
  }, [editor]);

  useLayoutEffect(() => {
    if (!editor || !blockTransfer) return;
    const doc = editor.view.dom.ownerDocument;
    function drag(event: DragEvent) {
      if (!editor || !event.dataTransfer) return;
      const path = event.composedPath();
      const grip = blockGrip.current?.parentElement;
      if (!path.includes(editor.view.dom) && (!grip || !path.includes(grip)))
        return;
      const slice = editor.view.dragging?.slice;
      const text =
        slice && selectedBlockText(editor, source.current.document, slice);
      if (text) blockTransfer?.write(event, text);
    }
    doc.addEventListener("dragstart", drag);
    return () => doc.removeEventListener("dragstart", drag);
  }, [editor, blockTransfer]);

  useImperativeHandle(
    ref,
    () => ({
      openFilePicker: () => {
        if (
          !editor?.isEditable ||
          editor.isDestroyed ||
          !canOpenFilePicker({
            files: latest.current.files,
            hostPicker: latest.current.hostPicker,
            hostPickerScope: latest.current.hostPickerScope,
          })
        )
          return false;
        const { $from, $to } = editor.state.selection;
        if (
          !$from.parent.isTextblock ||
          $from.parent.type.spec.code ||
          !$to.parent.isTextblock ||
          $to.parent.type.spec.code ||
          editor.isActive("code")
        )
          return false;
        setDismissed(undefined);
        setActiveOption(0);
        const chain = editor.chain().focus();
        if (pickerTrigger(editor, false)?.kind === "file") return chain.run();
        return chain.insertContent({ type: "text", text: "[[" }).run();
      },
      openAppPicker: () => {
        if (
          !editor?.isEditable ||
          editor.isDestroyed ||
          !latest.current.hostPicker
        )
          return false;
        const { $from, $to } = editor.state.selection;
        if (
          !$from.parent.isTextblock ||
          $from.parent.type.spec.code ||
          !$to.parent.isTextblock ||
          $to.parent.type.spec.code ||
          editor.isActive("code")
        )
          return false;
        // $ opens the app menu at the start of a line or after a space.
        const before = $from.parent.textBetween(
          0,
          $from.parentOffset,
          "\n",
          "\ufffc",
        );
        const text = before === "" || /[\s(\ufffc]$/.test(before) ? "$" : " $";
        // The host picker opens only for a focused editor, and the chained
        // focus() lands a frame after the insert. Focus first.
        editor.view.focus();
        return editor.chain().insertContent({ type: "text", text }).run();
      },
      insertMemberMention: (person, token) => {
        return insertMention(
          editor,
          `@${person.name}`,
          token,
          person.href ?? `member://${person.id}`,
        );
      },
      insertTeamMention: ({ organization, slug }, token) =>
        insertMention(editor, `@${organization}/${slug}`, token),
      mentionToken: () => {
        if (!editor) return;
        const { empty, $to } = editor.state.selection;
        if (
          !empty ||
          !$to.parent.isTextblock ||
          $to.parent.type.spec.code ||
          editor.isActive("code") ||
          editor.isActive("mention") ||
          editor.isActive("preservedAddress") ||
          editor.isActive("link")
        )
          return;
        return /(?:^|\s)(@[^\s@]*)$/u.exec(currentLine($to).before)?.[1];
      },
      insertFiles: (list, source = "picker") =>
        editor ? insertFiles(editor, list, source) : false,
      removeAttachment: (id) =>
        editor ? removeAttachmentNodes(editor, id) : false,
      reserveMediaInsertion: (point) => {
        if (!editor) return;
        if (!point) return reserveMediaInsertion(editor);
        const target = editor.view.posAtCoords(point);
        if (target)
          return reserveMediaInsertion(editor, {
            from: target.pos,
            to: target.pos,
          });
      },
      stageMediaInsertion: (point) => {
        const target = editor?.view.posAtCoords(point);
        if (editor && target)
          return stageMediaInsertion(editor, {
            from: target.pos,
            to: target.pos,
          });
      },
    }),
    [editor, insertFiles],
  );

  useLayoutEffect(() => {
    if (!editor) return;
    bindSource(initial, editor.state.doc);
    const draftSelection = latest.current.draftTextSelection;
    if (draftSelection) restoreTextSelection(editor, draftSelection.read());
    latest.current.onSelectionChange?.();
  }, [editor, initial]);

  useLayoutEffect(() => {
    if (!editor) return;
    const incoming = JSON.stringify(fileMentions ?? []);
    const changedMentions = incoming !== restoredMentions.current;
    restoredMentions.current = incoming;
    const projectPictures = !!files?.projectPictures;
    const changedPictures = projectPictures !== restoredProjectPictures.current;
    restoredProjectPictures.current = projectPictures;
    if (
      !changedPictures &&
      value === source.current.value &&
      (!changedMentions || incoming === mentionSnapshot.current)
    )
      return;
    mentionSnapshot.current = incoming;
    const document = openFileMentions(
      value,
      fileMentions,
      files?.origin,
      files?.projectPictures,
    );
    source.current = { value, document };
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setContent(document.content, { emitUpdate: false })
      .run();
    bindSource(document, editor.state.doc);
    updateSkills(editor);
  }, [
    editor,
    value,
    fileMentions,
    files?.origin,
    files?.projectPictures,
    updateSkills,
  ]);

  // A restored legacy draft can already contain typed references when the
  // authorized working tree arrives. It can be sent without another edit.
  useLayoutEffect(() => {
    if (
      !editor ||
      !onFileMentionsChange ||
      files?.pickerState !== "ready" ||
      !source.current.value
    )
      return;
    const { body, mentions } = writeFileMentions(
      source.current.document,
      editor.state.doc,
      files,
    );
    const snapshot = JSON.stringify(mentions);
    if (snapshot !== mentionSnapshot.current) {
      mentionSnapshot.current = snapshot;
      onFileMentionsChange(body, mentions);
    }
  }, [editor, files, onFileMentionsChange]);

  useLayoutEffect(() => {
    if (!editor || !revealAnchor) return;
    const frame = requestAnimationFrame(() =>
      revealNamedAnchor(editor.view.dom, revealAnchor),
    );
    return () => cancelAnimationFrame(frame);
  }, [editor, revealAnchor]);
  useLayoutEffect(() => {
    if (!editor || revealLine === undefined) return;
    const block = source.current.document.blocks.find(
      ({ lines }) =>
        lines && revealLine >= lines.start && revealLine <= lines.end,
    );
    if (!block) return;
    const doc = editor.state.doc;
    let offset = 0;
    for (let i = 0; i < doc.childCount; i++) {
      const node = doc.child(i);
      if (node.attrs.sourceBlock === block.id) {
        const element = editor.view.nodeDOM(offset);
        if (element instanceof HTMLElement)
          element.scrollIntoView({ block: "nearest" });
        return;
      }
      offset += node.nodeSize;
    }
  }, [editor, revealLine]);

  const editorState = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      const selection = instance?.state.selection;
      const activeBlockId = instance
        ? getActiveTurnIntoBlockId(instance)
        : null;
      return {
        trigger: pickerTrigger(instance, layout === "message" && !!slashMenu),
        blank: isBlankEditor(instance),
        emptyParagraph:
          selection?.empty &&
          selection.$from.depth === 1 &&
          selection.$from.parent.type.name === "paragraph" &&
          !selection.$from.parent.childCount
            ? selection.from
            : undefined,
        tablePosition:
          instance && isInTable(instance.state)
            ? selectedRect(instance.state).tableStart
            : null,
        align:
          instance?.getAttributes("tableCell").align ??
          instance?.getAttributes("tableHeader").align ??
          "",
        selectionFrom: selection?.from ?? 0,
        selectionTo: selection?.to ?? 0,
        marks: {
          bold: Boolean(instance?.isActive("bold")),
          italic: Boolean(instance?.isActive("italic")),
          strike: Boolean(instance?.isActive("strike")),
          code: Boolean(instance?.isActive("code")),
          link: Boolean(instance?.isActive("link")),
        },
        activeBlockId,
      };
    },
  });
  const canLinkFile = canOpenFilePicker({
    files,
    hostPicker,
    hostPickerScope,
  });
  const contextFilePicker = hasContextFilePicker(files);
  const trigger =
    editorState?.trigger ??
    (addedBlock !== undefined && editorState?.emptyParagraph === addedBlock
      ? { kind: "block" as const, query: "", from: addedBlock, to: addedBlock }
      : null);
  const picker =
    trigger &&
    !(hostPicker && hostPickerScope === "all" && trigger.kind === "file") &&
    !(dismissed?.from === trigger.from && dismissed?.to === trigger.to)
      ? trigger
      : null;
  const grouped =
    layout === "message" &&
    !!slashMenu &&
    picker?.kind === "block" &&
    picker.from < picker.to;
  let options: ComposerSlashOption[] = [];
  if (editor && picker?.kind === "block") {
    const current = () => {
      if (editor.isDestroyed || editor.view.composing) return false;
      const range = pickerTrigger(editor, true);
      return (
        range?.kind === "block" &&
        range.from === picker.from &&
        range.to === picker.to &&
        range.query === picker.query
      );
    };
    const actions = grouped
      ? slashMenu.getOptions({
          clear: () =>
            current() &&
            editor
              .chain()
              .focus()
              .deleteRange({ from: picker.from, to: picker.to })
              .run(),
          insertSkill(skill) {
            if (!current() || !skillHarness) return;
            editor
              .chain()
              .focus()
              .command(({ tr }) => {
                closeHistory(tr);
                return true;
              })
              .insertContentAt(
                { from: picker.from, to: picker.to },
                // A space follows the chip, as Codex adds after a skill, so the
                // next words stay apart in the sent prompt.
                [
                  {
                    type: "composerSkill",
                    attrs: {
                      name: skill.name,
                      harness: skillHarness,
                      path: skill.path,
                      slash: skill.slash,
                    },
                  },
                  { type: "text", text: " " },
                ],
              )
              .run();
          },
        })
      : [];
    const blocks: ComposerSlashOption[] = getSlashBlockCommandSpecs(
      canLinkFile,
    ).map((spec) => {
      const option = {
        id: spec.id,
        group: "Blocks" as const,
        label: spec.label,
        blockIcon: <BlockOptionIcon id={spec.id} />,
      };
      if (spec.kind === "image") {
        return {
          ...option,
          onSelect() {
            clearBlockTrigger(editor, picker).run();
            setLinkInput({
              value: "",
              href: "",
              position: editor.state.selection.head,
              kind: "image",
            });
          },
        };
      }
      if (spec.kind === "file") {
        return {
          ...option,
          onSelect() {
            setDismissed(undefined);
            setActiveOption(0);
            clearBlockTrigger(editor, picker)
              .insertContent({ type: "text", text: "[[" })
              .run();
          },
        };
      }
      return {
        ...option,
        onSelect: () => spec.slash?.(clearBlockTrigger(editor, picker)).run(),
      };
    });
    options = filterComposerSlashOptions(
      [
        ...actions.filter(({ group }) => skillHarness || group !== "Skills"),
        ...blocks,
      ],
      picker.query,
    );
  }
  const selectable = options.filter(({ disabled }) => !disabled);
  const fileOptions =
    picker?.kind === "file" && contextFilePicker && files
      ? pickerFiles(files, picker.query)
      : [];
  const choiceCount =
    picker?.kind === "file" ? fileOptions.length : selectable.length;
  const showPicker = Boolean(
    picker && (picker.kind === "block" || contextFilePicker),
  );
  const active = Math.min(activeOption, Math.max(0, choiceCount - 1));
  const optionId = selectable[active]?.id;
  const toolbarRange = getSelectionToolbarState(editor, {
    linkInputOpen: Boolean(linkInput),
    pickerOpen: showPicker,
    hasCommentAction: Boolean(onComment),
    dismissed: dismissedToolbar,
  });

  useLayoutEffect(() => {
    toolbarRangeRef.current = toolbarRange
      ? { from: toolbarRange.from, to: toolbarRange.to }
      : null;
  }, [toolbarRange]);

  useLayoutEffect(() => {
    if (!editor) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(inlineReferencesChanged, true),
    );
  }, [editor, files?.projectIssueLinks, teamMentions]);

  useLayoutEffect(() => {
    if (!editor) return;
    editor.view.dom.setAttribute("aria-label", ariaLabel);
    const previousPlaceholder =
      editor.view.dom.getAttribute("aria-placeholder");
    editor.view.dom.setAttribute("aria-placeholder", placeholder);
    if (previousPlaceholder !== null && previousPlaceholder !== placeholder) {
      editor.view.dispatch(editor.state.tr.setMeta(placeholderChanged, true));
    }
    if (showPicker) editor.view.dom.setAttribute("aria-controls", pickerId);
    else editor.view.dom.removeAttribute("aria-controls");
    const activeDomId =
      picker?.kind === "file"
        ? filePicker.current?.querySelector(
            '[role="option"][aria-selected="true"]',
          )?.id
        : optionId
          ? grouped
            ? composerSlashOptionDomId(pickerId, optionId)
            : `${pickerId}-${active}`
          : undefined;
    if (showPicker && activeDomId)
      editor.view.dom.setAttribute("aria-activedescendant", activeDomId);
    else editor.view.dom.removeAttribute("aria-activedescendant");
  }, [
    active,
    ariaLabel,
    editor,
    grouped,
    optionId,
    fileOptions,
    picker?.kind,
    pickerId,
    placeholder,
    showPicker,
  ]);

  useLayoutEffect(() => {
    pickerKey.current = (event) => {
      if (!editor || !picker || !showPicker) return false;
      function chooseFile() {
        if (!editor || !picker || !files || !fileOptions[active]) return false;
        insertFile(
          editor,
          picker,
          fileOptions[active],
          files,
          !!onFileMentionsChange,
        );
        setActiveOption(0);
        return true;
      }
      switch (event.key) {
        case "Escape":
          setAddedBlock(undefined);
          setDismissed(picker);
          break;
        case "ArrowDown":
          setActiveOption((active + 1) % Math.max(1, choiceCount));
          break;
        case "ArrowUp":
          setActiveOption(
            (active - 1 + choiceCount) % Math.max(1, choiceCount),
          );
          break;
        case "Tab":
          if (picker.kind !== "file" || !chooseFile()) return false;
          break;
        case "Enter":
          if (picker.kind === "file") {
            chooseFile();
          } else {
            selectable[active]?.onSelect();
            setActiveOption(0);
          }
          break;
        default:
          setActiveOption(0);
          return false;
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
  }, [
    active,
    choiceCount,
    editor,
    fileOptions,
    files,
    onFileMentionsChange,
    selectable,
    picker,
    showPicker,
  ]);

  function applyLink() {
    if (!editor || !linkInput || !canApplyLinkInput(linkInput)) return;
    if (linkInput.kind === "image") {
      if (linkInput.value)
        editor
          .chain()
          .focus()
          .insertContent({ type: "image", attrs: { src: linkInput.value } })
          .run();
      setLinkInput(undefined);
      return;
    }
    if (
      applyConversationLink(
        editor,
        linkInput.value,
        linkInput.href,
        latest.current.resolveConversationLink ??
          latest.current.files?.resolveConversationLink,
      )
    ) {
      editor.commands.focus();
      setLinkInput(undefined);
      return;
    }
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!linkInput.value) chain.unsetLink().run();
    else if (editor.state.selection.empty && !linkInput.href) {
      chain
        .insertContent({
          type: "text",
          text: linkInput.value,
          marks: [{ type: "link", attrs: { href: linkInput.value } }],
        })
        .run();
    } else {
      chain.setLink({ href: linkInput.value }).run();
    }
    setLinkInput(undefined);
  }

  useLayoutEffect(() => {
    if (!editor) return;
    // Tiptap repositions on a different hovered node. A pane can reflow the
    // same node when a preceding heading wraps, without changing that hover.
    const refresh = () => {
      const pos = keyboardBlock.current ?? hoveredBlock.current;
      const controls = blockGrip.current?.parentElement;
      if (pos >= 0 && controls)
        positionBlockControls(
          editor,
          pos,
          controls,
          keyboardBlock.current !== null,
        );
    };
    // Rewrapping a long draft can move the caret outside the scrollable
    // field. Only adjust that field on width changes, never on manual scroll.
    const field = editor.view.dom.closest<HTMLElement>(
      '[data-slot="composer-field"]',
    );
    let width = field?.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field && width !== field.clientWidth) {
        width = field.clientWidth;
        const { view, state } = editor;
        if (
          width &&
          view.hasFocus() &&
          state.selection.empty &&
          !view.composing
        ) {
          const caret = view.coordsAtPos(state.selection.head);
          const bounds = field.getBoundingClientRect();
          if (caret.bottom > bounds.bottom)
            field.scrollTop += Math.ceil(caret.bottom - bounds.bottom);
          else if (caret.top < bounds.top)
            field.scrollTop -= Math.ceil(bounds.top - caret.top);
        }
      }
      refresh();
    });
    observer.observe(editor.view.dom);
    const doc = editor.view.dom.ownerDocument;
    doc.addEventListener("scroll", refresh, true);
    return () => {
      observer.disconnect();
      doc.removeEventListener("scroll", refresh, true);
    };
  }, [editor]);

  function focusBlockControls(editor: Editor, button: HTMLButtonElement) {
    if (!button.matches(":focus-visible")) return;
    // Keyboard focus can arrive before any pointer hover moved the controls
    // out of the scrollable composer field, where they would be clipped. The
    // move drops focus, so focus the same button again at its new place.
    if (moveControlsOutOfComposerField(editor)) {
      button.focus({ preventScroll: true });
      return;
    }
    const selection = editor.state.selection;
    keyboardBlock.current =
      selection instanceof NodeSelection && selection.node.isBlock
        ? selection.from
        : blockAtCursor(selection.$from);
    positionBlockControls(
      editor,
      keyboardBlock.current,
      button.parentElement,
      true,
    );
  }

  function blurBlockControls(
    button: HTMLButtonElement,
    next: EventTarget | null,
  ) {
    const controls = button.parentElement;
    if (next instanceof Node && controls?.contains(next)) return;
    keyboardBlock.current = null;
    if (controls) delete controls.dataset.keyboard;
    controls?.style.removeProperty("--block-keyboard-x");
    controls?.style.removeProperty("--block-keyboard-y");
  }

  function moveControlsOutOfComposerField(editor: Editor) {
    if (!messageLayout) return false;
    const composer = editor.view.dom.closest('[data-slot="composer-editor"]');
    const wrapper = blockGrip.current?.parentElement?.parentElement;
    if (!wrapper || !composer || wrapper.parentElement === composer)
      return false;
    composer.append(wrapper);
    return true;
  }

  function addBlock(editor: Editor, from: number) {
    const block = from < 0 ? null : editor.state.doc.nodeAt(from);
    if (!block) return;
    const position = from + block.nodeSize;
    const cursor = position + 1;
    const added = editor
      .chain()
      .focus()
      .insertContentAt(
        position,
        { type: "paragraph" },
        { updateSelection: false },
      )
      .setTextSelection(cursor)
      .run();
    if (added) {
      setActiveOption(0);
      setDismissed(undefined);
      setAddedBlock(cursor);
    }
  }

  const messageLayout = layout === "message";
  const blankMessage =
    messageLayout && (editorState?.blank ?? isBlankEditor(editor)) === true;
  return (
    <div
      className="work-markdown-editor"
      data-layout={layout}
      data-empty-message={blankMessage || undefined}
    >
      {mediaError && (
        <p role="alert" className="text-xs text-destructive">
          {mediaError}
        </p>
      )}
      {editor && editorState?.tablePosition != null && (
        <EditorOverlay
          editor={editor}
          position={editorState.tablePosition}
          avoidComposerContext={messageLayout}
          className="flex flex-wrap items-center gap-1"
        >
          <NativeSelect
            aria-label="Column alignment"
            size="sm"
            value={
              typeof editorState.align === "string" ? editorState.align : ""
            }
            onChange={(event) => setColumnAlignment(editor, event.target.value)}
          >
            <NativeSelectOption value="">Default alignment</NativeSelectOption>
            <NativeSelectOption value="left">Left</NativeSelectOption>
            <NativeSelectOption value="center">Center</NativeSelectOption>
            <NativeSelectOption value="right">Right</NativeSelectOption>
          </NativeSelect>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => editor.chain().focus().addRowAfter().run()}
          >
            Add row
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => editor.chain().focus().addColumnAfter().run()}
          >
            Add column
          </Button>
        </EditorOverlay>
      )}
      {editor?.isEditable && !blankMessage && (
        <DragHandle
          editor={editor}
          className="work-markdown-message-controls"
          computePositionConfig={blockHandlePosition}
          nested={nestedBlocks}
          onElementDragStart={() => {
            dragged.current = true;
          }}
          getReferencedVirtualElement={() =>
            hoveredBlock.current < 0
              ? null
              : (blockTextAnchor(editor, hoveredBlock.current) ?? null)
          }
          onNodeChange={({ editor: instance, pos }) => {
            hoveredBlock.current = pos;
            if (pos >= 0) moveControlsOutOfComposerField(instance);
          }}
        >
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Add block"
            aria-haspopup="listbox"
            title="Add block"
            onFocus={(event) => focusBlockControls(editor, event.currentTarget)}
            onBlur={(event) =>
              blurBlockControls(event.currentTarget, event.relatedTarget)
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() =>
              addBlock(editor, keyboardBlock.current ?? hoveredBlock.current)
            }
          >
            <Plus />
          </Button>
          <BlockMenu
            editor={editor}
            grip={blockGrip}
            keyboard={keyboardBlock}
            pointer={hoveredBlock}
            dragged={dragged}
            onFocus={(event) => focusBlockControls(editor, event.currentTarget)}
            onBlur={(event) =>
              blurBlockControls(event.currentTarget, event.relatedTarget)
            }
          />
        </DragHandle>
      )}
      <EditorContent editor={editor} />
      {editor && toolbarRange && (
        <FormatToolbar
          editor={editor}
          range={toolbarRange}
          marks={
            editorState?.marks ?? {
              bold: false,
              italic: false,
              strike: false,
              code: false,
              link: false,
            }
          }
          activeBlockId={editorState?.activeBlockId ?? null}
          toolbarRef={formatToolbarRef}
          onOpenLink={() => {
            const href = editor.getAttributes("link").href;
            const url = typeof href === "string" ? href : "";
            setLinkInput({
              value: url,
              href: url,
              position: editor.state.selection.head,
            });
          }}
          onComment={onComment}
          onDismiss={() =>
            setDismissedToolbar({
              from: toolbarRange.from,
              to: toolbarRange.to,
            })
          }
        />
      )}
      {editor && picker?.kind === "file" && contextFilePicker && files && (
        <EditorOverlay
          editor={editor}
          position={picker.from}
          onDismiss={() => setDismissed(picker)}
        >
          <div id={pickerId} ref={filePicker}>
            <FilePickerMenu
              state={files.pickerState ?? "ready"}
              files={fileOptions}
              highlighted={fileOptions[active]}
              onHighlightedChange={(item) => {
                const index = fileOptions.findIndex(
                  (file) =>
                    file.path === item.path && file.project === item.project,
                );
                if (index >= 0) setActiveOption(index);
              }}
              onSelect={(item) => {
                const file = fileOptions.find(
                  (file) =>
                    file.path === item.path && file.project === item.project,
                );
                if (file)
                  insertFile(
                    editor,
                    picker,
                    file,
                    files,
                    !!onFileMentionsChange,
                  );
              }}
            />
          </div>
        </EditorOverlay>
      )}
      {editor && picker?.kind === "block" && (
        <EditorOverlay
          editor={editor}
          position={picker.from}
          avoidComposerContext={messageLayout && !options.length}
          onDismiss={() => setDismissed(picker)}
        >
          {grouped ? (
            <ComposerSlashMenu
              id={pickerId}
              options={options}
              activeId={optionId ?? null}
              onActiveChange={(id) => {
                const index = selectable.findIndex(
                  (option) => option.id === id,
                );
                if (index >= 0) setActiveOption(index);
              }}
            />
          ) : (
            <>
              <div id={pickerId} role="listbox" aria-label="Markdown blocks">
                {options.map((option, index) => (
                  <Button
                    id={`${pickerId}-${index}`}
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    tabIndex={-1}
                    variant={index === active ? "secondary" : "ghost"}
                    className="font-normal"
                    data-work-system-file-picker={
                      option.id === "block:link-to-file" ? "" : undefined
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={option.onSelect}
                  >
                    {option.blockIcon}
                    <span className="truncate">{option.label}</span>
                  </Button>
                ))}
              </div>
              {!options.length &&
                (messageLayout ? (
                  <ComposerSlashEmpty />
                ) : (
                  <span role="status">No results</span>
                ))}
            </>
          )}
        </EditorOverlay>
      )}
      {editor && linkInput && (
        <EditorOverlay
          editor={editor}
          position={linkInput.position}
          className="work-markdown-link"
          autoFocus
          onDismiss={() => setLinkInput(undefined)}
        >
          {linkInput.kind === "image" && onInsertFiles && (
            <input
              type="file"
              accept="image/*"
              aria-label="Upload image"
              onChange={(event) => {
                if (
                  insertFiles(
                    editor,
                    Array.from(event.target.files ?? []),
                    "picker",
                    linkInput.position,
                  )
                )
                  setLinkInput(undefined);
              }}
            />
          )}
          <label htmlFor={linkInputId}>
            {linkInput.kind === "image" ? "Image address" : "Link address"}
          </label>
          <Input
            id={linkInputId}
            // biome-ignore lint/a11y/noAutofocus: Opening this transient editor explicitly moves focus to the address.
            autoFocus
            value={linkInput.value}
            onChange={(event) =>
              setLinkInput({ ...linkInput, value: event.target.value })
            }
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                applyLink();
              }
              if (event.key === "Escape") {
                event.stopPropagation();
                setLinkInput(undefined);
                editor?.commands.focus();
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            onClick={applyLink}
            disabled={!canApplyLinkInput(linkInput)}
          >
            Apply
          </Button>
        </EditorOverlay>
      )}
    </div>
  );
}
