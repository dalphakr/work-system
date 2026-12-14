import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node, type ResolvedPos } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Selection,
  TextSelection,
} from "@tiptap/pm/state";

// Title and body containers are structural parts of their parent, not blocks
// the user can remove separately. Keep a nested callout independently targetable.
export function blockAtCursor(pos: ResolvedPos) {
  for (let d = pos.depth; d > 1; d--) {
    if (["callout", "details", "blockquote"].includes(pos.node(d).type.name))
      return pos.before(d);
  }
  return pos.depth ? pos.before(1) : pos.pos;
}

export function changeCallout(state: EditorState, pos: number, name: string) {
  const node = state.doc.nodeAt(pos);
  if (node?.type.name !== "callout" || node.attrs.name === name) return;
  const tr = closeHistory(state.tr);
  tr.setNodeAttribute(pos, "name", name);
  tr.setNodeAttribute(pos + 1, "name", name);
  return tr;
}

function plainCallout(node: Node, paragraph: Node) {
  const title = node.firstChild;
  let blocks = node.content.cut(title?.nodeSize ?? 0);
  if (title?.content.size) {
    if (blocks.childCount === 1 && blocks.firstChild?.eq(paragraph))
      blocks = Fragment.empty;
    blocks = blocks.addToStart(paragraph.copy(title.content));
  }
  return blocks;
}

export type BlockAction = "delete" | "duplicate" | "unwrap";

export function blockAction(
  state: EditorState,
  pos: number,
  action: BlockAction,
) {
  if (pos < 0 || pos >= state.doc.content.size) return;
  const from = state.doc.resolve(pos);
  const node = from.nodeAfter;
  if (!node?.isBlock) return;
  const index = from.index();
  const end = pos + node.nodeSize;
  const tr = closeHistory(state.tr);
  const paragraph = state.schema.nodes.paragraph?.create();
  if (!paragraph) return;
  if (action === "duplicate") {
    if (!from.parent.canReplaceWith(index + 1, index + 1, node.type)) return;
    // Tiptap tracks the hovered node by identity. Sharing nodes would leave
    // the handle on the original when moving directly onto its duplicate.
    tr.insert(end, state.schema.nodeFromJSON(node.toJSON()));
    return tr.setSelection(Selection.near(tr.doc.resolve(end + 1)));
  }
  let replacement = Fragment.empty;
  if (action === "unwrap") {
    if (node.type.name !== "callout") return;
    replacement = plainCallout(node, paragraph);
  }
  if (!from.parent.canReplace(index, index + 1, replacement)) {
    if (
      replacement.size ||
      !from.parent.canReplaceWith(index, index + 1, paragraph.type)
    )
      return;
    replacement = Fragment.from(paragraph);
  }
  tr.replaceWith(pos, end, replacement);
  return tr.setSelection(Selection.near(tr.doc.resolve(pos)));
}

// A callout requires a title and at least one body block. At its leading edge
// Backspace removes only the wrapper; Delete in the menu removes the subtree.
export function backspaceCallout(state: EditorState) {
  const selection = state.selection;
  if (!(selection instanceof TextSelection) || !selection.empty) return;
  const p = selection.$from;
  if (p.depth < 2 || p.parentOffset || p.node(-1).type.name !== "callout")
    return;
  const node = p.node(-1);
  if (
    p.index(-1) !== 0 &&
    !(
      p.index(-1) === 1 &&
      p.parent.type.name === "paragraph" &&
      !node.firstChild?.content.size
    )
  )
    return;
  return blockAction(state, p.before(-1), "unwrap");
}
