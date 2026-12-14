import type { MarkViewProps } from "@tiptap/core";
import { Link } from "@tiptap/extension-link";
import { DOMSerializer } from "@tiptap/pm/model";
import { MarkViewContent, ReactMarkView } from "@tiptap/react";
import { useMarkdownFiles } from "@work-system/markdown";
import { threadReference } from "@work-system/markdown/syntax";
import { useRef } from "react";
import { matchFormatShortcut } from "./selection-toolbar";

type EditReference = (href: string, position: number) => void;

class ThreadReferenceMarkView extends ReactMarkView {
  destroy() {
    this.renderer.destroy();
  }
}

/** Keep the link mark as the editable and serializable source of the chip. */
export function linkWithThreadReferences(onEdit?: EditReference) {
  if (!onEdit) return Link;

  function Reference({ mark, view, editor }: MarkViewProps) {
    const source = useRef<HTMLSpanElement>(null);
    const render = useMarkdownFiles()?.renderConversationLink;
    const href: unknown = mark.attrs.href;
    if (typeof href !== "string") return <MarkViewContent />;
    if (!render) return <MarkViewContent as="a" href={href} />;
    return (
      <>
        <span
          contentEditable={false}
          data-editor-thread-reference-control=""
          onMouseDownCapture={(event) => {
            // Activation belongs to the chip; WebKit otherwise selects its editable ancestor.
            if (
              (event.button === 0 || event.button === 1) &&
              event.nativeEvent.composedPath().includes(event.currentTarget)
            )
              event.preventDefault();
          }}
          onKeyDownCapture={(event) => {
            const label = source.current?.querySelector(
              "[data-mark-view-content]",
            );
            if (!label || matchFormatShortcut(event) !== "link") return;
            event.preventDefault();
            event.stopPropagation();
            const from = view.posAtDOM(label, 0);
            const to = view.posAtDOM(label, label.childNodes.length);
            editor.commands.setTextSelection({ from, to });
            onEdit?.(href, from);
          }}
        >
          {render(href, <span>Thread</span>)}
        </span>
        <span ref={source} className="sr-only" aria-hidden="true">
          <MarkViewContent />
        </span>
      </>
    );
  }

  return Link.extend({
    addMarkView() {
      return (props) => {
        if (
          typeof props.mark.attrs.href === "string" &&
          threadReference(props.mark.attrs.href)
        )
          return new ThreadReferenceMarkView(Reference, props);
        // Use the ordinary link tag and its editor selection behavior for other URLs.
        return DOMSerializer.renderSpec(
          props.view.dom.ownerDocument,
          props.mark.type.spec.toDOM?.(props.mark, props.inline) ?? ["a", 0],
        );
      };
    },
  });
}
