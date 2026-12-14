import { Popover } from "@base-ui/react/popover";
import type { Editor } from "@tiptap/core";
import { cn } from "@work-system/ui/lib/utils";
import { type ReactNode, useMemo } from "react";

export function EditorOverlay({
  editor,
  position,
  endPosition,
  side,
  align = "start",
  keepOpen = false,
  avoidComposerContext = false,
  children,
  className,
  onDismiss,
  autoFocus = false,
}: {
  editor: Editor;
  position: number;
  endPosition?: number;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  keepOpen?: boolean;
  avoidComposerContext?: boolean;
  children: ReactNode;
  className?: string;
  onDismiss?: () => void;
  autoFocus?: boolean;
}) {
  const anchor = useMemo(
    () => ({
      contextElement: editor.view.dom,
      getBoundingClientRect() {
        const max = editor.state.doc.content.size;
        const startPos = Math.max(0, Math.min(position, max));
        const start = editor.view.coordsAtPos(startPos);
        if (endPosition !== undefined && endPosition !== position) {
          const endPos = Math.max(0, Math.min(endPosition, max));
          const end = editor.view.coordsAtPos(endPos);
          const left = Math.min(start.left, end.left);
          const right = Math.max(start.right, end.right);
          const top = Math.min(start.top, end.top);
          const bottom = Math.max(start.bottom, end.bottom);
          return new DOMRect(
            left,
            top,
            Math.max(1, right - left),
            Math.max(1, bottom - top),
          );
        }
        // A caret has no width, so the positioner can treat it as clipped.
        return new DOMRect(
          start.left,
          start.top,
          Math.max(1, start.right - start.left),
          start.bottom - start.top,
        );
      },
    }),
    [editor, endPosition, position],
  );

  return (
    <Popover.Root
      open
      onOpenChange={(open, { reason, event }) => {
        if (open) return;
        if (keepOpen && reason === "outside-press") return;
        if (
          reason === "outside-press" &&
          event.target instanceof Node &&
          editor.view.dom.contains(event.target)
        )
          return;
        onDismiss?.();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={anchor}
          side={
            side ??
            (editor.view.dom.closest('[data-slot="composer-editor"]')
              ? "top"
              : "bottom")
          }
          align={align}
          sideOffset={({ side, positioner }) => {
            const gap = 4;
            if (!avoidComposerContext || side !== "top") return gap;
            // Keep the original visibility anchor. Only clear the writing
            // modes when the popup would cover them, including after a scroll.
            const context = editor.view.dom
              .closest('[data-slot="composer"]')
              ?.querySelector('[data-slot="composer-context-area"]');
            if (!context) return gap;
            const bar = context.getBoundingClientRect();
            const top = anchor.getBoundingClientRect().top;
            return top - gap - positioner.height < bar.bottom
              ? Math.max(0, top - bar.top) + gap
              : gap;
          }}
          positionMethod="fixed"
          className="z-50 data-[anchor-hidden]:invisible"
        >
          <Popover.Popup
            className={cn(
              "work-markdown-picker rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-border",
              className,
            )}
            initialFocus={autoFocus}
            finalFocus={false}
          >
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
