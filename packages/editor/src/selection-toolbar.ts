import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { codeBlockTypes } from "./conversation-links.ts";

export interface SelectionToolbarRange {
  mode: "full" | "comment-only";
  from: number;
  to: number;
}

export interface SelectionToolbarOptions {
  linkInputOpen: boolean;
  pickerOpen: boolean;
  hasCommentAction: boolean;
  dismissed?: { from: number; to: number };
}

export function getSelectionToolbarState(
  editor: Editor | null,
  options: SelectionToolbarOptions,
): SelectionToolbarRange | null {
  if (
    !editor ||
    editor.isDestroyed ||
    !editor.isEditable ||
    editor.view.composing ||
    options.linkInputOpen ||
    options.pickerOpen
  )
    return null;

  const { selection, doc } = editor.state;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  if (
    options.dismissed &&
    options.dismissed.from === selection.from &&
    options.dismissed.to === selection.to
  )
    return null;

  const text = doc.textBetween(selection.from, selection.to, "\n", "\ufffc");
  if (!text.length) return null;

  const inCodeBlock = codeBlockTypes.some((type) => editor.isActive(type));
  if (inCodeBlock) {
    return options.hasCommentAction
      ? { mode: "comment-only", from: selection.from, to: selection.to }
      : null;
  }

  return { mode: "full", from: selection.from, to: selection.to };
}

export type FormatShortcutAction = "strike" | "link";

export function matchFormatShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): FormatShortcutAction | null {
  const mod = event.metaKey || event.ctrlKey;
  if (!mod || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "x") return "strike";
  if (event.shiftKey && key === "u") return "link";
  if (!event.shiftKey && key === "k") return "link";
  return null;
}

export function isFocusToolbarShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return (
    event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    event.key === "F10"
  );
}

export function nextToolbarItemIndex(
  current: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
      return (current + 1) % count;
    case "ArrowLeft":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
