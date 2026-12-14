import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";

/** Body line widths of the loading rows, enough for the five of a list screen. */
const rowLines = [
  ["w-3/5", "w-2/5"],
  ["w-4/5", "w-3/5", "w-1/3"],
  ["w-1/2"],
  ["w-2/3", "w-1/4"],
  ["w-3/4"],
];

/**
 * Thread-shaped rows while a feed loads: avatar, header line, and body lines,
 * with the paddings of ThreadRow.
 */
export function ThreadRowSkeletons({
  size,
  count,
}: {
  size: ThreadSize;
  count: 3 | 5;
}) {
  return rowLines.slice(0, count).map((lines) => (
    <div
      key={lines.join()}
      aria-hidden="true"
      data-slot="thread-row-skeleton"
      className={cn("flex items-start gap-2.5 py-4", threadPaddingX[size])}
    >
      <Skeleton
        className={cn(
          "shrink-0 rounded-full",
          size === "floating" ? "size-6" : "size-8",
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="h-4 w-40" />
        <div className="flex flex-col gap-2 pt-2">
          {lines.map((width) => (
            <Skeleton key={width} className={cn("h-4", width)} />
          ))}
        </div>
      </div>
    </div>
  ));
}
