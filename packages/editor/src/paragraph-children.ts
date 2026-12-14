import { type Editor, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";

function canHoldChildren(name: string) {
  return name === "paragraphChildren" || name === "blockquote";
}

function move(editor: Editor, outdent: boolean) {
  const { state, view } = editor;
  const { selection } = state;
  const { $from } = selection;
  if (
    view.composing ||
    !(selection instanceof TextSelection || selection instanceof NodeSelection)
  )
    return false;
  if (selection instanceof TextSelection && !$from.sameParent(selection.$to))
    return false;
  for (let d = $from.depth; d > 0; d--) {
    const type = $from.node(d).type;
    if (type.spec.code || type.spec.tableRole) return false;
  }
  let depth = $from.depth;
  while (depth > 0 && !canHoldChildren($from.node(depth).type.name)) depth--;
  // Editing a group's label moves the whole group with its descendants.
  if (depth && $from.index(depth) === 0) {
    depth--;
    while (depth > 0 && !canHoldChildren($from.node(depth).type.name)) depth--;
  }
  const parent = $from.node(depth);
  const index = $from.index(depth);
  const current = parent.maybeChild(index);
  if (
    !current ||
    (depth && !index) ||
    (selection instanceof NodeSelection && selection.node !== current)
  )
    return false;
  const list = ["orderedList", "bulletList", "taskList"].includes(
    current.type.name,
  );
  if (
    !(selection instanceof NodeSelection) &&
    list &&
    (outdent ||
      $from.depth !== depth + 3 ||
      $from.index(depth + 1) !== 0 ||
      $from.index(depth + 2) !== 0)
  )
    return false;
  if (
    !(selection instanceof NodeSelection) &&
    !list &&
    !(current.type.name === "paragraph" || canHoldChildren(current.type.name))
  )
    return false;
  const pos = $from.posAtIndex(index, depth);
  let target: number;
  const tr = state.tr;
  if (outdent) {
    if (!depth) return false;
    const rest = parent.content
      .cut(0, pos - $from.start(depth))
      .append(parent.content.cut(pos - $from.start(depth) + current.nodeSize));
    const head = rest.firstChild;
    if (!head) return false;
    const remaining =
      parent.type.name === "paragraphChildren" && rest.childCount === 1
        ? parent.attrs.paragraphColor || parent.attrs.paragraphColorOpen
          ? head.type.create(
              {
                ...head.attrs,
                paragraphColor: parent.attrs.paragraphColor,
                paragraphColorRole: parent.attrs.paragraphColorRole ?? null,
                paragraphColorOpen: parent.attrs.paragraphColorOpen ?? null,
                paragraphColorClose: parent.attrs.paragraphColorClose ?? null,
                paragraphColorOpenSuffix: null,
                paragraphColorClosePrefix: null,
              },
              head.content,
              head.marks,
            )
          : head
        : parent.copy(rest);
    const start = $from.before(depth);
    target = start + remaining.nodeSize;
    tr.replaceWith(start, start + parent.nodeSize, [remaining, current]);
  } else {
    const previous = parent.maybeChild(index - 1);
    if (
      !previous ||
      !(
        previous.type.name === "paragraph" ||
        canHoldChildren(previous.type.name)
      )
    )
      return false;
    const moved = previous.content.append(Fragment.from(current));
    const plainHead =
      previous.type.name === "paragraph" &&
      (previous.attrs.paragraphColor || previous.attrs.paragraphColorOpen)
        ? previous.type.create(
            {
              ...previous.attrs,
              paragraphColor: null,
              paragraphColorRole: null,
              paragraphColorOpen: null,
              paragraphColorClose: null,
              paragraphColorOpenSuffix: null,
              paragraphColorClosePrefix: null,
            },
            previous.content,
            previous.marks,
          )
        : previous;
    const group =
      previous.type.name === "paragraph"
        ? state.schema.nodes.paragraphChildren?.create(previous.attrs, [
            plainHead,
            current,
          ])
        : previous.type.name === "blockquote"
          ? previous.type.create({ ...previous.attrs, htmlQuote: true }, moved)
          : previous.copy(moved);
    if (!group) return false;
    const start = pos - previous.nodeSize;
    target = start + group.nodeSize - current.nodeSize - 1;
    tr.replaceWith(start, pos + current.nodeSize, group);
  }
  const at = target + selection.from - pos;
  tr.setSelection(
    selection instanceof NodeSelection
      ? NodeSelection.create(tr.doc, at)
      : TextSelection.create(
          tr.doc,
          target + selection.anchor - pos,
          target + selection.head - pos,
        ),
  );
  view.dispatch(tr.scrollIntoView());
  return true;
}

export const ParagraphChildren = Node.create({
  name: "paragraphChildren",
  group: "block",
  content: "paragraph block+",
  priority: 90,
  parseHTML() {
    return [{ tag: "div[data-paragraph-children]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-paragraph-children": "" }),
      0,
    ];
  },
  addKeyboardShortcuts() {
    return {
      Tab: () => move(this.editor, false),
      "Shift-Tab": () => move(this.editor, true),
    };
  },
});
