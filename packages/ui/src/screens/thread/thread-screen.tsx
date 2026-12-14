import { Button } from "@work-system/ui/components/ui/button";
import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import { ReplyList } from "@work-system/ui/patterns/thread/reply-list";
import { ArrowDownIcon } from "lucide-react";
import type * as React from "react";

export interface ThreadScreenProps {
  /** Tab Header from the shell. Omit it in a floating tab, where the dialog header shows the path. */
  header?: React.ReactNode;
  /** ParentThread items above the opened post, outermost first. */
  parents?: React.ReactNode;
  /** RootPost of the opened thread. */
  rootPost: React.ReactNode;
  /** Rows of the selected section, such as replies. They scroll with the parents and the root post. */
  children: React.ReactNode;
  /** Composer for a reply. Omit it in a floating tab, where the dialog footer holds it. */
  composer?: React.ReactNode;
  /**
   * Shows the New replies button over the bottom of the body while replies
   * arrived below the part in view (01 L-03). Called when it is pressed.
   */
  onShowNewReplies?: () => void;
  className?: string;
}

/**
 * Inside of a thread tab: header, then the parents, root post, and selected
 * section in one scrolling body, then the composer fixed at the bottom.
 */
export function ThreadScreen({
  header,
  parents,
  rootPost,
  children,
  composer,
  onShowNewReplies,
  className,
}: ThreadScreenProps) {
  return (
    <div
      data-slot="thread-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          data-slot="thread-screen-body"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {parents}
          {rootPost}
          <Separator />
          <ReplyList>{children}</ReplyList>
        </div>
        {onShowNewReplies && (
          <Button
            data-slot="thread-screen-new-replies"
            variant="secondary"
            size="sm"
            className="absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full shadow-sm"
            onClick={onShowNewReplies}
          >
            <ArrowDownIcon data-icon="inline-start" />
            New replies
          </Button>
        )}
      </div>
      {composer}
    </div>
  );
}
