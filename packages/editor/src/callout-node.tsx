import { InputRule, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
  ReactNodeViewRenderer,
} from "@tiptap/react";
import { calloutLabel, calloutStyle } from "@work-system/markdown/callout";
import { CalloutIcon } from "@work-system/markdown/callout-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { ChevronRight } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { changeCallout } from "./block-actions";

const kinds = [
  "note",
  "abstract",
  "info",
  "todo",
  "tip",
  "success",
  "question",
  "warning",
  "failure",
  "danger",
  "bug",
  "example",
  "quote",
];
export function CalloutChoices({
  name,
  choose,
}: {
  name: string;
  choose: (name: string) => void;
}) {
  return (
    <DropdownMenuRadioGroup value={calloutStyle(name)} onValueChange={choose}>
      {kinds.map((kind) => (
        <DropdownMenuRadioItem key={kind} value={kind} closeOnClick>
          <CalloutIcon style={kind} />
          {calloutLabel(kind)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function CalloutView({ node, editor, getPos }: NodeViewProps) {
  const name = String(node.attrs.name);
  const style = calloutStyle(name);
  const resumeEditing = useRef(false);
  const fold = node.attrs.fold;
  const [expanded, setExpanded] = useState(fold !== "-");
  useEffect(() => setExpanded(fold !== "-"), [fold]);
  const collapsible = fold === "+" || fold === "-";
  return (
    <NodeViewWrapper
      className="work-callout work-callout-editor"
      onKeyDownCapture={(event: KeyboardEvent<HTMLDivElement>) => {
        if (
          collapsible &&
          !expanded &&
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          event.target instanceof Element &&
          event.target.closest("[data-callout-title]")
        )
          setExpanded(true);
      }}
      data-callout={style}
      data-collapsed={(collapsible && !expanded) || undefined}
    >
      <div className="work-callout-control" contentEditable={false}>
        {editor.isEditable ? (
          <DropdownMenu
            modal={false}
            onOpenChange={(open, details) => {
              resumeEditing.current =
                !open &&
                (details.reason === "escape-key" ||
                  details.reason === "item-press") &&
                !editor.isDestroyed &&
                editor.isEditable;
              if (resumeEditing.current)
                editor.commands.focus(null, { scrollIntoView: false });
            }}
          >
            <DropdownMenuTrigger
              type="button"
              aria-label="Change callout icon"
              onMouseDown={(event) => event.preventDefault()}
            >
              <CalloutIcon style={style} />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-max min-w-40"
              finalFocus={() => !resumeEditing.current}
            >
              <CalloutChoices
                name={name}
                choose={(next) => {
                  if (
                    editor.isDestroyed ||
                    !editor.isEditable ||
                    editor.view.composing
                  )
                    return;
                  const pos = getPos();
                  if (
                    pos === undefined ||
                    pos < 0 ||
                    pos >= editor.state.doc.content.size ||
                    editor.state.doc.nodeAt(pos) !== node
                  )
                    return;
                  const tr = changeCallout(editor.state, pos, next);
                  if (tr) editor.view.dispatch(tr);
                }}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <CalloutIcon style={style} />
        )}
        {collapsible && (
          <button
            type="button"
            aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
            aria-expanded={expanded}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRight aria-hidden="true" className="work-callout-chevron" />
          </button>
        )}
      </div>
      <NodeViewContent className="work-callout-content" />
    </NodeViewWrapper>
  );
}

export const CalloutTitle = Node.create({
  name: "calloutTitle",
  content: "inline*",
  defining: true,
  addAttributes() {
    return {
      name: {
        default: "note",
        rendered: false,
        parseHTML: (el) => el.getAttribute("data-name") ?? "note",
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-callout-title]" }];
  },
  renderHTML({ node }) {
    const name = String(node.attrs.name);
    return [
      "div",
      {
        "data-callout-title": "",
        "data-name": name,
        "data-empty-label": calloutLabel(name),
      },
      0,
    ];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        const { $from } = this.editor.state.selection;
        if (
          $from.parent.type !== this.type ||
          $from.parentOffset !== $from.parent.content.size
        )
          return false;
        const state = this.editor.state;
        const after = state.doc.resolve($from.after());
        this.editor.view.dispatch(
          state.tr.setSelection(TextSelection.near(after, 1)),
        );
        return true;
      },
    };
  },
});

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "calloutTitle block+",
  defining: true,
  addAttributes() {
    return {
      name: {
        default: "note",
        parseHTML: (el) => el.getAttribute("data-name") ?? "note",
        rendered: false,
      },
      fold: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-fold") ?? "",
        rendered: false,
      },
    };
  },
  parseHTML() {
    return [{ tag: "aside[data-callout]" }];
  },
  renderHTML({ node }) {
    return [
      "aside",
      {
        "data-callout": calloutStyle(String(node.attrs.name)),
        "data-name": node.attrs.name,
        "data-fold": node.attrs.fold,
      },
      0,
    ];
  },
  addInputRules() {
    return [
      new InputRule({
        find: /^\[!([^\s[\]]+)\]([+-]?) $/u,
        handler: ({ state, range, match }) => {
          const pos = state.doc.resolve(range.from);
          if (
            pos.depth < 2 ||
            pos.parent.type.name !== "paragraph" ||
            pos.node(-1).type.name !== "blockquote" ||
            pos.index(-1) !== 0
          )
            return null;
          const name = match[1],
            fold = match[2];
          const quote = pos.node(-1);
          const { calloutTitle, paragraph } = state.schema.nodes;
          if (!calloutTitle || !paragraph) return null;
          const title = calloutTitle.create(
            { name },
            pos.parent.content.cut(range.to - pos.start()),
          );
          const content = quote.content.cut(quote.firstChild?.nodeSize ?? 0);
          const start = pos.before(-1);
          const callout = this.type.create(
            { ...quote.attrs, name, fold },
            (content.size
              ? content
              : Fragment.from(paragraph.create())
            ).addToStart(title),
          );
          const tr = state.tr.replaceWith(
            start,
            start + quote.nodeSize,
            callout,
          );
          tr.setSelection(TextSelection.create(tr.doc, start + 2));
        },
      }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView);
  },
});
