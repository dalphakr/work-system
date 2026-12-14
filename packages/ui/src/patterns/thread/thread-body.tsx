import { cn } from "@work-system/ui/lib/utils";
import type * as React from "react";
import "./thread-body.css";

export interface ThreadBodyProps {
  /** Rendered Markdown. ThreadBody only sets its typography. */
  children: React.ReactNode;
  className?: string;
}

/** A post's Markdown and embedded widgets share one block flow. */
export function ThreadBody({ children, className }: ThreadBodyProps) {
  return (
    <div
      data-slot="thread-body"
      className={cn(
        "min-w-0 text-paragraph-small wrap-break-word text-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}
