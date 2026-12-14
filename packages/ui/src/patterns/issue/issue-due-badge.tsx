import { Badge } from "@work-system/ui/components/ui/badge";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { Calendar, CalendarX } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import {
  type IssueDue,
  type IssueDueState,
  issueDueDescription,
} from "./issue-types";

const dueVariant: Record<IssueDueState, "secondary" | "amber" | "destructive"> =
  {
    upcoming: "secondary",
    soon: "amber",
    overdue: "destructive",
  };

export type IssueDueBadgeProps = Omit<
  ComponentProps<typeof Badge>,
  "variant" | "children"
> & {
  due: IssueDue;
};

/** Due date badge. Secondary when there is time left, Amber when soon, Destructive when overdue. */
export function IssueDueBadge({ due, ...props }: IssueDueBadgeProps) {
  const Icon = due.state === "overdue" ? CalendarX : Calendar;
  return (
    <Badge
      variant={dueVariant[due.state]}
      aria-label={issueDueDescription(due)}
      title={issueDueDescription(due)}
      {...props}
    >
      <Icon />
      {due.label}
    </Badge>
  );
}

/** A dated issue opens the existing picker when the host can change it. */
export function IssueDueDateBadge({
  due,
  picker,
  disabled,
}: {
  due?: IssueDue;
  picker?: ReactNode;
  disabled?: boolean;
}) {
  if (!due) return null;
  if (!picker) return <IssueDueBadge due={due} />;
  return (
    <Popover>
      <PopoverTrigger
        disabled={disabled}
        render={
          <IssueDueBadge
            className="relative z-10"
            due={due}
            render={<button type="button" />}
          />
        }
      />
      {picker}
    </Popover>
  );
}
