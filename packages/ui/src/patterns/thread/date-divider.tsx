import { Button, buttonVariants } from "@work-system/ui/components/ui/button";
import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import { ChevronDownIcon } from "lucide-react";

export interface DateDividerProps {
  /** Formatted as `Tuesday, November 10th`. */
  label: string;
  onClick?: () => void;
  /** A timeline provides its own scrolling rule behind the sticky pill. */
  pillOnly?: boolean;
}

/**
 * Marks where the date changes in a thread list. Takes the place of the
 * separator between two rows, and the button overlaps both rows.
 */
export function DateDivider({ label, onClick, pillOnly }: DateDividerProps) {
  const control = pillOnly
    ? "absolute z-10 rounded-full border-input bg-background bg-clip-border shadow-xs dark:bg-background dark:hover:bg-muted"
    : "absolute z-10";
  return (
    <div
      data-slot={pillOnly ? "date-pill" : "date-divider"}
      className="relative flex h-px shrink-0 items-center justify-center"
    >
      {!pillOnly && <Separator className="absolute inset-x-0 top-0" />}
      {onClick ? (
        <Button
          variant="outline"
          size="sm"
          className={control}
          onClick={onClick}
        >
          {label}
          <ChevronDownIcon />
        </Button>
      ) : (
        <span
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "pointer-events-none",
            control,
          )}
        >
          {label}
        </span>
      )}
    </div>
  );
}
