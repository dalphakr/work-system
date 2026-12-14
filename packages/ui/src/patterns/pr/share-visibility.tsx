import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { ReplyListEmpty } from "@work-system/ui/patterns/thread/reply-list";

export function PullShareVisibility({
  total,
  visible,
}: {
  total: number;
  visible?: number;
}) {
  if (visible === undefined)
    return <Skeleton aria-label="Loading shares" className="mx-4 h-10" />;
  if (total === 0 && visible === 0)
    return <ReplyListEmpty>Not shared yet</ReplyListEmpty>;
  const hidden = total - visible;
  return hidden > 0 ? (
    <p className="mx-4 text-xs text-muted-foreground">
      {hidden} more in conversations you can't see.
    </p>
  ) : null;
}
