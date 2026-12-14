import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import type * as React from "react";

export interface FeedEmptyProps {
  /** A lucide icon in the icon box, or an Avatar with `mediaVariant` default. */
  media: React.ReactNode;
  mediaVariant?: "default" | "icon";
  title: string;
  description?: string;
  titleClassName?: string;
  /** Usually a Retry button. */
  action?: React.ReactNode;
}

/** Empty, error, and caught-up states in place of a feed or list. */
export function FeedEmpty({
  media,
  mediaVariant = "icon",
  title,
  titleClassName,
  description,
  action,
}: FeedEmptyProps) {
  return (
    <Empty data-slot="feed-empty" className="min-h-0 flex-1 p-8">
      <EmptyHeader className="max-w-none gap-1">
        <EmptyMedia variant={mediaVariant} className="mb-3">
          {media}
        </EmptyMedia>
        <EmptyTitle className={titleClassName}>{title}</EmptyTitle>
        {description && (
          <EmptyDescription className="leading-5">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
