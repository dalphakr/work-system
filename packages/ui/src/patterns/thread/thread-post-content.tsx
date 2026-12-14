import { cn } from "@work-system/ui/lib/utils";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ThreadBody } from "./thread-body";

export function ThreadPostContent({
  slot,
  children,
  editor,
  attachments,
  actions,
  className,
  collapseLongBody,
}: {
  slot: "thread-row" | "parent-thread" | "root-post";
  children?: ReactNode;
  editor?: ReactNode;
  attachments?: ReactNode;
  actions?: ReactNode;
  className?: string;
  collapseLongBody?: boolean;
}) {
  return (
    <>
      {editor ? (
        <div data-slot={`${slot}-editor`} className={cn("pt-4", className)}>
          {editor}
        </div>
      ) : children ? (
        collapseLongBody ? (
          <FoldedBody>{children}</FoldedBody>
        ) : (
          <ThreadBody className={cn("pt-4", className)}>{children}</ThreadBody>
        )
      ) : null}
      {attachments ? (
        <div
          data-slot={`${slot}-attachments`}
          className={cn("flex flex-col pt-4", className)}
        >
          {attachments}
        </div>
      ) : null}
      {actions ? (
        <div data-slot={`${slot}-actions`} className={cn("pt-4", className)}>
          {actions}
        </div>
      ) : null}
    </>
  );
}

/** 01 T-09. Clips the body at 20 lines until the reader asks for the rest. */
function FoldedBody({ children }: { children: ReactNode }) {
  const clip = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const box = clip.current;
    const body = box?.firstElementChild;
    if (expanded || !box || !body) return;
    // Images and widgets grow after the first paint, so the check follows the body's size.
    const measure = () => setOverflows(body.scrollHeight > box.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div data-slot="thread-row-folded-body" className="flex flex-col pt-4">
      {/* 20 lines of the body's paragraph-small type (1.25rem each). */}
      {/* The cut can't meet a line boundary between paragraphs, so the last two
          lines fade out: the folded box is 400px, and its last 10% is 2.5rem. */}
      <div
        ref={clip}
        className={cn(
          !expanded && "max-h-100 overflow-hidden",
          overflows && !expanded && "mask-b-from-90%",
        )}
      >
        <ThreadBody>{children}</ThreadBody>
      </div>
      {overflows && !expanded && (
        <button
          type="button"
          data-slot="thread-row-show-more"
          className="self-start pt-2 text-paragraph-small font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setExpanded(true)}
        >
          Show more
        </button>
      )}
    </div>
  );
}
