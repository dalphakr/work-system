import { InputRule, mergeAttributes } from "@tiptap/core";
import { ListItem, OrderedList } from "@tiptap/extension-list";

export const FormattedList = OrderedList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      htmlOrdered: { default: false, rendered: false },
      explicitStart: { default: false, rendered: false },
      hangul: {
        default: false,
        parseHTML: (element) =>
          element.getAttribute("data-format") === "hangul",
        renderHTML: (attrs) =>
          attrs.hangul ? { "data-format": "hangul" } : {},
      },
    };
  },
  renderHTML({ HTMLAttributes }) {
    const { start, ...attrs } = HTMLAttributes;
    return [
      "ol",
      mergeAttributes(
        this.options.HTMLAttributes,
        attrs,
        HTMLAttributes.type ? { "data-ordered-type": HTMLAttributes.type } : {},
        start === 1 ? {} : { start },
      ),
      0,
    ];
  },
  addInputRules() {
    return [
      ...(this.parent?.() ?? []),
      new InputRule({
        find: /^([ai가])\. $/u,
        handler: ({ state, range, match, chain }) => {
          const end = state.doc.resolve(range.to);
          if (
            end.parent.type.name !== "paragraph" ||
            end.parentOffset !== end.parent.content.size
          )
            return null;
          for (let d = end.depth - 1; d > 0; d--)
            if (end.node(d).type.spec.group?.split(" ").includes("list"))
              return null;
          const attrs =
            match[1] === "가" ? { hangul: true } : { type: match[1] };
          chain().deleteRange(range).wrapInList(this.name, attrs).run();
        },
      }),
    ];
  },
});

// Keep the source format on just the moved items when the destination has a different one.
export const FormattedListItem = ListItem.extend({
  addKeyboardShortcuts() {
    const move = (direction: "sinkListItem" | "liftListItem") => {
      const { $from, $to } = this.editor.state.selection;
      const items = $from.blockRange(
        $to,
        (node) => node.firstChild?.type === this.type,
      );
      const source = items?.parent;
      if (
        !items ||
        source?.type.name !== "orderedList" ||
        !(source.attrs.type || source.attrs.hangul)
      )
        return this.editor.commands[direction](this.name);
      return this.editor.commands.command(({ tr, commands }) => {
        if (!commands[direction](this.name)) return false;
        const { $from, $to } = tr.selection;
        const moved = $from.blockRange(
          $to,
          (node) => node.firstChild?.type === this.type,
        );
        if (!moved || moved.parent.type !== source.type) return true;
        const { parent, startIndex, endIndex } = moved;
        if (
          source.attrs.type === parent.attrs.type &&
          source.attrs.hangul === parent.attrs.hangul
        )
          return true;
        const attrs = { ...source.attrs, sourceBlock: null };
        if (endIndex < parent.childCount) tr.split(moved.end, 1);
        if (startIndex)
          tr.split(moved.start, 1, [{ type: source.type, attrs }]);
        else tr.setNodeMarkup($from.before(moved.depth), undefined, attrs);
        return true;
      });
    };
    return {
      ...this.parent?.(),
      Tab: () => move("sinkListItem"),
      "Shift-Tab": () => move("liftListItem"),
    };
  },
});
