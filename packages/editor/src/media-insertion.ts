import type { Editor, EditorEvents, JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Mapping, type Step } from "@tiptap/pm/transform";
import { attachmentReference, safeUrl } from "@work-system/markdown/syntax";

import { toMarkdown } from "mdast-util-to-markdown";

export type MarkdownMedia = {
  kind: "link" | "image";
  uri: string;
  label: string;
};

export type MediaInsertion = {
  /** Inserts at the tracked position, leaving the active editor selection in place. */
  insert: (media: readonly MarkdownMedia[]) => boolean;
  cancel: () => void;
};

export type StagedMediaInsertion = MediaInsertion & {
  signal: AbortSignal;
  complete: () => void;
};

export type PendingAttachment = {
  id: string;
  label: string;
};

export type AttachmentUploadPlacement = {
  /** Inserts placeholder nodes at the tracked position, leaving the active selection in place. */
  place: (items: readonly PendingAttachment[]) => boolean;
  /** Replaces one placeholder node in place with the finished attachment node. */
  resolve: (id: string, media: MarkdownMedia) => boolean;
  /** Removes one placeholder node and any redundant adjacent hard break. */
  remove: (id: string) => boolean;
  cancel: () => void;
};

type InsertionRange = { from: number; to: number };

function mediaNode({
  kind,
  label,
  uri,
}: MarkdownMedia): JSONContent | undefined {
  const attachment = attachmentReference(uri);
  const url = attachment
    ? `attachment://${attachment.id}${attachment.page ? `#page=${attachment.page}` : ""}`
    : safeUrl(uri, kind === "image");
  if (!url) return;
  if (kind === "image")
    return { type: "image", attrs: { src: url, alt: label } };
  if (attachment) {
    const raw = toMarkdown({
      type: "link",
      url,
      children: [{ type: "text", value: label || url }],
    }).trimEnd();
    return {
      type: "rawInline",
      attrs: { path: url, label: label || url, raw },
    };
  }
  return {
    type: "text",
    text: label || url,
    marks: [{ type: "link", attrs: { href: url } }],
  };
}

// Preserve chooser order as separate lines in the saved Markdown as well as the editor.
function mediaNodes(media: readonly MarkdownMedia[]) {
  return media.flatMap((item, index) => {
    const node = mediaNode(item);
    if (
      index > 0 &&
      attachmentReference(item.uri) &&
      attachmentReference(media[index - 1]?.uri)
    )
      return [{ type: "hardBreak" }, node];
    return [node];
  });
}

export function reserveMediaInsertion(
  editor: Editor,
  range: InsertionRange = editor.state.selection,
): MediaInsertion {
  let { from, to }: InsertionRange = range;
  const original = editor.state.doc.slice(from, to).content;
  let active = true;

  function remap({ transaction }: EditorEvents["transaction"]) {
    if (from === to) {
      from = transaction.mapping.map(from, -1);
      to = from;
    } else {
      const start = transaction.mapping.map(from, 1);
      from = start;
      to = Math.max(start, transaction.mapping.map(to, -1));
    }
  }
  function cancel() {
    if (!active) return;
    active = false;
    editor.off("transaction", remap);
    editor.off("destroy", cancel);
  }

  editor.on("transaction", remap);
  editor.on("destroy", cancel);

  return {
    cancel,
    insert(media) {
      if (!active || editor.isDestroyed || !editor.isEditable) {
        cancel();
        return false;
      }
      cancel();
      const content = mediaNodes(media);
      if (!content.length || content.some((node) => !node)) return false;
      const selection = editor.state.doc.slice(from, to).content.eq(original)
        ? { from, to }
        : from;
      return editor.commands.insertContentAt(selection, content, {
        updateSelection: false,
      });
    },
  };
}

function matchesAttachmentNode(node: ProseMirrorNode, id: string): boolean {
  if (node.type.name === "attachmentUpload") return node.attrs.id === id;
  if (node.type.name === "rawInline" && node.attrs.wiki !== true) {
    const path: unknown = node.attrs.path;
    return typeof path === "string" && attachmentReference(path)?.id === id;
  }
  if (node.type.name === "image") {
    const src: unknown = node.attrs.src;
    return typeof src === "string" && attachmentReference(src)?.id === id;
  }
  return false;
}

export function removeAttachmentNodes(
  editor: Editor,
  id: string,
  options?: { addToHistory?: boolean },
): boolean {
  if (editor.isDestroyed || !editor.isEditable || !id) return false;
  const matches: { from: number; to: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (matchesAttachmentNode(node, id))
      matches.push({ from: pos, to: pos + node.nodeSize });
    return true;
  });
  if (!matches.length) return false;
  const tr = editor.state.tr;
  for (const match of matches.reverse()) {
    let from = match.from;
    let to = match.to;
    const $from = tr.doc.resolve(from);
    const $to = tr.doc.resolve(to);
    if (
      $to.nodeAfter?.type.name === "hardBreak" &&
      ($from.parentOffset === 0 || $from.nodeBefore?.type.name === "hardBreak")
    ) {
      to += $to.nodeAfter.nodeSize;
    } else if (
      $from.nodeBefore?.type.name === "hardBreak" &&
      ($to.parentOffset === $to.parent.content.size ||
        $to.nodeAfter?.type.name === "hardBreak")
    ) {
      from -= $from.nodeBefore.nodeSize;
    } else if (
      $to.parentOffset === $to.parent.content.size &&
      $from.nodeBefore?.isText &&
      $from.nodeBefore.text?.endsWith(" ")
    ) {
      from -= 1;
    } else if (
      $from.parentOffset === 0 &&
      $to.nodeAfter?.isText &&
      $to.nodeAfter.text?.startsWith(" ")
    ) {
      to += 1;
    } else if (
      $from.nodeBefore?.isText &&
      $from.nodeBefore.text?.endsWith(" ") &&
      $to.nodeAfter?.isText &&
      $to.nodeAfter.text?.startsWith(" ")
    ) {
      from -= 1;
    }
    tr.delete(from, to);
  }
  if (options?.addToHistory === false) tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
  return true;
}

export function reserveAttachmentUploads(
  editor: Editor,
  range: InsertionRange = editor.state.selection,
): AttachmentUploadPlacement {
  let { from, to }: InsertionRange = range;
  const original = editor.state.doc.slice(from, to).content;
  let active = true;

  function remap({ transaction }: EditorEvents["transaction"]) {
    if (from === to) {
      from = transaction.mapping.map(from, -1);
      to = from;
    } else {
      const start = transaction.mapping.map(from, 1);
      from = start;
      to = Math.max(start, transaction.mapping.map(to, -1));
    }
  }
  function cancel() {
    if (!active) return;
    active = false;
    editor.off("transaction", remap);
    editor.off("destroy", cancel);
  }

  editor.on("transaction", remap);
  editor.on("destroy", cancel);

  return {
    cancel,
    place(items) {
      if (!active || editor.isDestroyed || !editor.isEditable) {
        cancel();
        return false;
      }
      cancel();
      if (!items.length) return false;
      const content: JSONContent[] = items.flatMap((item, index) => {
        const node: JSONContent = {
          type: "attachmentUpload",
          attrs: { id: item.id, label: item.label },
        };
        return index > 0 ? [{ type: "hardBreak" }, node] : [node];
      });
      const selection = editor.state.doc.slice(from, to).content.eq(original)
        ? { from, to }
        : from;
      const updateSelection =
        editor.state.selection.from === from &&
        editor.state.selection.to === to;
      return editor
        .chain()
        .setMeta("addToHistory", false)
        .insertContentAt(selection, content, { updateSelection })
        .run();
    },
    resolve(id, media) {
      if (editor.isDestroyed || !editor.isEditable) return false;
      const replacement = mediaNode(media);
      if (!replacement) return false;
      let found: { from: number; to: number } | undefined;
      editor.state.doc.descendants((node, pos) => {
        if (found) return false;
        if (node.type.name === "attachmentUpload" && node.attrs.id === id) {
          found = { from: pos, to: pos + node.nodeSize };
          return false;
        }
        return true;
      });
      if (!found) return false;
      const node = editor.schema.nodeFromJSON(replacement);
      const removeTr = editor.state.tr
        .delete(found.from, found.to)
        .setMeta("addToHistory", false);
      editor.view.dispatch(removeTr);
      if (editor.isDestroyed) return false;
      editor.view.dispatch(editor.state.tr.insert(found.from, node));
      return true;
    },
    remove(id) {
      return removeAttachmentNodes(editor, id, { addToHistory: false });
    },
  };
}

export function stageMediaInsertion(
  editor: Editor,
  range: InsertionRange = editor.state.selection,
): StagedMediaInsertion {
  const controller = new AbortController();
  const selection = editor.state.selection;
  const mapping = new Mapping();
  let inverse: Step | undefined;
  let insertion: Transaction | undefined;
  let applied = false;
  let active = true;

  function track({
    transaction,
    appendedTransactions,
  }: EditorEvents["transaction"]) {
    if (transaction === insertion) {
      applied = true;
      for (const appended of appendedTransactions)
        mapping.appendMapping(appended.mapping);
    } else if (applied) {
      mapping.appendMapping(transaction.mapping);
      for (const appended of appendedTransactions)
        mapping.appendMapping(appended.mapping);
    } else if (transaction.docChanged || !transaction.selection.eq(selection))
      cancel();
  }

  function complete() {
    if (!active) return;
    active = false;
    editor.off("transaction", track);
    editor.off("destroy", cancel);
    inverse = undefined;
  }

  function cancel() {
    if (!active) return;
    const restore = applied ? inverse?.map(mapping) : undefined;
    complete();
    if (restore && !editor.isDestroyed) {
      const rollback = editor.state.tr.setMeta("addToHistory", false);
      if (!rollback.maybeStep(restore).failed) editor.view.dispatch(rollback);
    }
    controller.abort();
  }

  editor.on("transaction", track);
  editor.on("destroy", cancel);
  return {
    signal: controller.signal,
    complete,
    cancel,
    insert(media) {
      if (!active || inverse || editor.isDestroyed || !editor.isEditable)
        return false;
      const content = mediaNodes(media);
      if (!content.length || content.some((node) => !node)) return false;
      const staged = editor.state.tr.replaceWith(
        range.from,
        range.to,
        content.flatMap((node) =>
          node ? [editor.schema.nodeFromJSON(node)] : [],
        ),
      );
      const step = staged.steps[0];
      const doc = staged.docs[0];
      if (staged.steps.length !== 1 || !step || !doc) return false;
      inverse = step.invert(doc);
      insertion = staged;
      editor.view.dispatch(closeHistory(staged));
      return applied;
    },
  };
}
