import type { Editor, EditorEvents } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { MarkdownBlockTransfer } from "@work-system/markdown/block-links";
import { readDocument, writeDocument } from "./document.ts";

type Source = ReturnType<typeof readDocument>;

export function selectedBlockText(
  editor: Pick<Editor, "state" | "schema">,
  source: Source,
  slice: Slice,
) {
  const { $from, $to } = editor.state.selection;
  if (
    !slice.size ||
    ((slice.openStart || slice.openEnd) &&
      ($from.parentOffset !== 0 ||
        $to.parentOffset !== $to.parent.content.size))
  )
    return;
  const top = editor.schema.topNodeType;
  if (top.validContent(slice.content))
    return writeDocument(
      { ...source, prefix: "", suffix: "" },
      top.create(null, slice.content),
    );
}

export function takeTransferredBlocks(
  editor: Editor,
  event: ClipboardEvent | DragEvent,
  transfer: MarkdownBlockTransfer | undefined,
  getSource: () => Source,
  projectPictures: boolean,
  position?: number,
) {
  if (!transfer || !editor.isEditable) return false;
  const source = getSource();
  const result = transfer.read(event);
  if (!result) return false;
  event.preventDefault();
  let { from, to } =
    position === undefined
      ? editor.state.selection
      : { from: position, to: position };
  const original = editor.state.doc.slice(from, to);
  const mapRange = ({
    transaction,
    appendedTransactions,
  }: EditorEvents["transaction"]) => {
    for (const { mapping } of [transaction, ...appendedTransactions]) {
      const start = mapping.map(from, 1);
      to = from === to ? start : Math.max(start, mapping.map(to, -1));
      from = start;
    }
  };
  editor.on("transaction", mapRange);
  void result
    .then((text) => {
      if (
        !text ||
        editor.isDestroyed ||
        !editor.isEditable ||
        getSource() !== source ||
        !editor.state.doc.slice(from, to).eq(original)
      )
        return;
      const parsed = readDocument(text, undefined, projectPictures);
      const offset = source.blocks.length;
      const nodes = (parsed.content.content ?? []).map((json) => {
        const node = editor.schema.nodeFromJSON(json);
        const id: unknown = node.attrs.sourceBlock;
        if (typeof id !== "number") return node;
        const block = parsed.blocks[id];
        if (!block) return node;
        const bound = node.type.create(
          { ...node.attrs, sourceBlock: id + offset },
          node.content,
          node.marks,
        );
        block.nodes.push(bound);
        return bound;
      });
      const transaction = editor.state.tr.replaceRange(
        from,
        to,
        new Slice(Fragment.fromArray(nodes), 0, 0),
      );
      if (!transaction.docChanged) return;
      for (const block of parsed.blocks)
        source.blocks.push({
          ...block,
          id: block.id + offset,
          lines: undefined,
        });
      const end = transaction.mapping.map(to, 1);
      transaction.setSelection(
        Selection.near(transaction.doc.resolve(end), -1),
      );
      editor.view.dispatch(transaction.setMeta("paste", true).scrollIntoView());
    })
    .catch(() => {})
    .finally(() => editor.off("transaction", mapRange));
  return true;
}
