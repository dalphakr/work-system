import { Button } from "@work-system/ui/components/ui/button";
import { Calendar } from "@work-system/ui/components/ui/calendar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { cn } from "@work-system/ui/lib/utils";
import { format } from "date-fns";
import {
  CalendarIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  createLucideIcon,
  GitPullRequestIcon,
  type LucideIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
} from "lucide-react";
import * as React from "react";

// Lucide has no "signal-unknown". The Figma library draws it as five dots on the middle line.
export const SignalUnknownIcon = createLucideIcon({
  name: "signal-unknown",
  node: [
    ["path", { d: "M2 12h.01", key: "dot-1" }],
    ["path", { d: "M7 12h.01", key: "dot-2" }],
    ["path", { d: "M12 12h.01", key: "dot-3" }],
    ["path", { d: "M17 12h.01", key: "dot-4" }],
    ["path", { d: "M22 12h.01", key: "dot-5" }],
  ],
});

export type ComposerIssuePriorityValue =
  | "no-priority"
  | "high"
  | "medium"
  | "low";

export type ComposerIssueStatusValue =
  | "backlog"
  | "to-do"
  | "in-progress"
  | "need-review"
  | "completed"
  | "closed";

interface FieldOption<Value extends string> {
  value: Value;
  label: string;
  icon: LucideIcon;
}

const priorityOptions: ReadonlyArray<FieldOption<ComposerIssuePriorityValue>> =
  [
    { value: "no-priority", label: "No priority", icon: SignalUnknownIcon },
    { value: "high", label: "High", icon: SignalHighIcon },
    { value: "medium", label: "Medium", icon: SignalMediumIcon },
    { value: "low", label: "Low", icon: SignalLowIcon },
  ];

const statusOptions: ReadonlyArray<FieldOption<ComposerIssueStatusValue>> = [
  // Icons follow v0.1 03 and the Issue pattern, which differ from the Figma composer.
  { value: "backlog", label: "Backlog", icon: CircleDashedIcon },
  { value: "to-do", label: "To-do", icon: CircleIcon },
  { value: "in-progress", label: "In progress", icon: CircleDotIcon },
  { value: "need-review", label: "Need review", icon: GitPullRequestIcon },
  { value: "completed", label: "Completed", icon: CircleCheckIcon },
  { value: "closed", label: "Closed", icon: CircleXIcon },
];

interface FieldMenuProps<Value extends string> {
  value: Value;
  onValueChange?: (value: Value) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

// A ghost button that opens a menu of values above it, like the Figma "Menu=Open" variants.
function FieldMenu<Value extends string>({
  value,
  onValueChange,
  open,
  onOpenChange,
  label,
  options,
  align,
}: FieldMenuProps<Value> & {
  label: string;
  options: ReadonlyArray<FieldOption<Value>>;
  align: "start" | "end";
}) {
  const current =
    options.find((option) => option.value === value) ?? options[0];
  const CurrentIcon = current?.icon;

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger render={<Button variant="ghost" />}>
        {CurrentIcon && <CurrentIcon data-icon="inline-start" />}
        {current?.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        sideOffset={8}
        align={align}
        className="w-50"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next) => {
              const selected = options.find((option) => option.value === next);
              if (selected) onValueChange?.(selected.value);
            }}
          >
            {options.map(
              ({ value: optionValue, label: optionLabel, icon: Icon }) => (
                <DropdownMenuRadioItem
                  key={optionValue}
                  value={optionValue}
                  closeOnClick
                >
                  <Icon />
                  {optionLabel}
                </DropdownMenuRadioItem>
              ),
            )}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface ComposerIssuePriorityProps {
  value?: ComposerIssuePriorityValue;
  onValueChange?: (value: ComposerIssuePriorityValue) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function ComposerIssuePriority({
  value = "no-priority",
  ...props
}: ComposerIssuePriorityProps) {
  return (
    <FieldMenu
      value={value}
      label="Priority"
      options={priorityOptions}
      align="start"
      {...props}
    />
  );
}

export interface ComposerIssueStatusProps {
  value?: ComposerIssueStatusValue;
  onValueChange?: (value: ComposerIssueStatusValue) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function ComposerIssueStatus({
  value = "to-do",
  ...props
}: ComposerIssueStatusProps) {
  return (
    <FieldMenu
      value={value}
      label="Status"
      options={statusOptions}
      align="end"
      {...props}
    />
  );
}

export interface ComposerIssueDueDateProps {
  value?: Date | null;
  onValueChange?: (value: Date | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function ComposerIssueDueDate({
  value = null,
  onValueChange,
  open,
  onOpenChange,
}: ComposerIssueDueDateProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const isOpen = open ?? uncontrolledOpen;

  function setOpen(next: boolean) {
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  }

  function choose(next: Date | null) {
    onValueChange?.(next);
    setOpen(false);
  }

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="ghost" />}>
        <CalendarIcon data-icon="inline-start" />
        {value ? format(value, "MMM d") : "Due date"}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={8}
        align="end"
        className="w-auto gap-0 p-3"
      >
        <Calendar
          mode="single"
          selected={value ?? undefined}
          defaultMonth={value ?? undefined}
          onSelect={(date) => choose(date ?? null)}
          className="p-0"
        />
        {value && (
          <Button
            variant="ghost"
            className="w-full"
            onClick={() => choose(null)}
          >
            Clear due date
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export interface ComposerIssueFieldsProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  priority?: ComposerIssuePriorityValue;
  onPriorityChange?: (value: ComposerIssuePriorityValue) => void;
  status?: ComposerIssueStatusValue;
  onStatusChange?: (value: ComposerIssueStatusValue) => void;
  dueDate?: Date | null;
  onDueDateChange?: (value: Date | null) => void;
}

export function ComposerIssueFields({
  priority,
  onPriorityChange,
  status,
  onStatusChange,
  dueDate,
  onDueDateChange,
  className,
  ...props
}: ComposerIssueFieldsProps) {
  return (
    <div
      data-slot="composer-issue-fields"
      className={cn("flex items-center gap-1", className)}
      {...props}
    >
      <ComposerIssuePriority
        value={priority}
        onValueChange={onPriorityChange}
      />
      <ComposerIssueStatus value={status} onValueChange={onStatusChange} />
      <ComposerIssueDueDate value={dueDate} onValueChange={onDueDateChange} />
    </div>
  );
}
