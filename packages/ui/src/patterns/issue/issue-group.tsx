import { cn } from "@work-system/ui/lib/utils";
import type { ReactNode } from "react";
import { IssueStatusIcon } from "./issue-status-icon";
import { type IssueStatus, issueStatusLabel } from "./issue-types";

export type ListGroupProps = {
  /** A muted 16px icon before the label. */
  icon: ReactNode;
  label: string;
  count: number;
  /** Row elements, such as IssueRow or PullRequestRow. */
  children: ReactNode;
  className?: string;
};

/** Rows under a title row with an icon, a label, and a count. Shared by Issues and Reviews. */
export function ListGroup({
  icon,
  label,
  count,
  children,
  className,
}: ListGroupProps) {
  return (
    <section
      data-slot="issue-group"
      aria-label={label}
      className={cn("@container w-full pt-4", className)}
    >
      <div
        data-slot="issue-group-title"
        className="flex items-center gap-2 rounded-md p-2"
      >
        {icon}
        <span className="truncate text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <span className="text-xs text-muted-foreground">{count}</span>
      </div>
      <ul
        data-slot="issue-list"
        className="grid min-w-0 grid-cols-list-item rounded-lg border"
      >
        {children}
      </ul>
    </section>
  );
}

export type IssueGroupProps = Omit<ListGroupProps, "icon" | "label"> & {
  status: IssueStatus;
};

/** Issues of one status under a title row. Figma: Issue Group (candidate pattern of My issues). */
export function IssueGroup({ status, ...props }: IssueGroupProps) {
  return (
    <ListGroup
      icon={<IssueStatusIcon status={status} variant="group" />}
      label={issueStatusLabel[status]}
      {...props}
    />
  );
}
