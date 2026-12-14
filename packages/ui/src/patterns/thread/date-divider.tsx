import { Button, buttonVariants } from "@work-system/ui/components/ui/button";
import { Separator } from "@work-system/ui/components/ui/separator";
import { ChevronDownIcon } from "lucide-react";

export interface DateDividerProps {
  /** Formatted as `Tuesday, November 10th`. */
  label: string;
  onClick?: () => void;
}

/**
 * Marks where the date changes in a thread list. Takes the place of the
 * separator between two rows, and the button overlaps both rows.
 */
export function DateDivider({ label, onClick }: DateDividerProps) {
  return (
    <div
      data-slot="date-divider"
      className="relative flex h-px shrink-0 items-center justify-center"
    >
      <Separator className="absolute inset-x-0 top-0" />
      {onClick ? (
        <Button
          variant="outline"
          size="sm"
          className="absolute z-10"
          onClick={onClick}
        >
          {label}
          <ChevronDownIcon />
        </Button>
      ) : (
        <span
          className={buttonVariants({
            variant: "outline",
            size: "sm",
            className: "pointer-events-none absolute z-10",
          })}
        >
          {label}
        </span>
      )}
    </div>
  );
}
