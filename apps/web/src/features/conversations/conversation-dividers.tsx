import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { ReactNode, Ref } from "react";

// DateDivider centers an absolute button on a one-pixel line. Give it its
// own space so the following unread boundary and touch targets stay clear.
export function ConversationDay({
  size,
  children,
}: {
  size: ThreadSize;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="conversation-day"
      className={cn(
        "flex min-h-10 shrink-0 flex-col justify-center [&_[data-slot=separator]]:bg-input dark:[&_button]:bg-background dark:[&_[data-slot=date-divider]>span]:bg-background",
        threadPaddingX[size],
      )}
    >
      {children}
    </div>
  );
}

export function UnreadBoundary({
  size,
  afterDay,
  detail,
  ref,
}: {
  size: ThreadSize;
  afterDay: boolean;
  detail: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      data-slot="unread-boundary"
      className={cn(
        "pointer-events-none flex shrink-0 items-center gap-2 text-xs font-semibold text-badge-blue-foreground",
        "before:h-px before:flex-1 before:bg-[color-mix(in_srgb,var(--badge-blue)_42%,transparent)] after:h-px after:flex-1 after:bg-[color-mix(in_srgb,var(--badge-blue)_42%,transparent)]",
        threadPaddingX[size],
        afterDay ? "min-h-5 scroll-mt-12" : "min-h-6 scroll-mt-1",
        detail && "scroll-mt-[calc(var(--reply-tabs-height,0px)+4px)]",
      )}
    >
      <hr className="sr-only" aria-label="New" />
      <span aria-hidden>New</span>
    </div>
  );
}
