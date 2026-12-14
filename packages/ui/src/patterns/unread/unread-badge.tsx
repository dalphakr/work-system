import { Badge } from "@work-system/ui/components/ui/badge";
import { cn } from "@work-system/ui/lib/utils";

/** Counts above 99 read `99+` (05 UR-06). */
export function formatUnreadCount(count: number) {
  return count > 99 ? "99+" : String(count);
}

export interface UnreadBadgeProps {
  count: number;
  /**
   * Default variant for counts that need attention, such as unread mentions
   * and DM notifications. Secondary otherwise.
   */
  emphasized?: boolean;
  className?: string;
}

/** The unread count on a sidebar item (05 UR-06). */
export function UnreadBadge({
  count,
  emphasized = false,
  className,
}: UnreadBadgeProps) {
  return (
    <Badge
      data-slot="unread-badge"
      variant={emphasized ? "default" : "secondary"}
      // The label names the badge. The hidden word keeps "2 unread" in a row's description too,
      // where some name computations read only the text.
      role="img"
      aria-label={`${count} unread`}
      className={className}
    >
      {formatUnreadCount(count)}
      <span className="sr-only"> unread</span>
    </Badge>
  );
}

/** Unread items without a count, such as a muted DM with new threads but no mentions. */
export function UnreadDot({ className }: { className?: string }) {
  return (
    <span
      data-slot="unread-dot"
      role="img"
      aria-label="Unread"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center",
        className,
      )}
    >
      <span className="size-2 rounded-full bg-muted-foreground" />
      <span className="sr-only">Unread</span>
    </span>
  );
}
