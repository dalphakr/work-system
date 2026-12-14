import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { DataTargetItem } from "@work-system/ui/patterns/structured-data/data-diff";
import { pluralize } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataChangeTarget } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  CheckIcon,
  CircleAlertIcon,
  LaptopIcon,
  LockIcon,
  type LucideIcon,
  RefreshCwIcon,
  Table2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";

/** The RDB name in sentences for people who can't read the RDB (08 DR-21). */
const hiddenDatabase = "a database you can't access";

/**
 * One line under Data changes (08 화면의 PR 스레드에 더하는 것). Leave databaseName
 * out for an RDB the viewer can't read.
 * can-apply, conflicts: the result of the check against the original data (08 DR-13).
 * applied, not-applied: an RDB after a merge or Apply data changes (08 DR-23).
 * needs-approval: an RDB with Require review lacks an approval (08 DR-12).
 * approval-not-counted: the viewer approved, but isn't a member of the RDB, so
 * the approval doesn't count for it (08 DR-12, P-308). One line per RDB.
 * changed-after-approval: the data changes changed after the last approval (08 DR-12).
 */
export type DataChangesStatus =
  | { kind: "can-apply"; databaseName?: string }
  | { kind: "unconfirmed"; databaseName: string }
  | { kind: "conflicts"; count: number }
  | { kind: "applied"; databaseName?: string }
  | { kind: "not-applied"; databaseName?: string }
  | { kind: "needs-approval"; databaseName?: string }
  | { kind: "approval-not-counted"; databaseName?: string }
  | { kind: "changed-after-approval" };

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function StatusLine({
  icon: Icon,
  className,
  children,
}: {
  icon: LucideIcon;
  className?: string;
  children: ReactNode;
}) {
  return (
    <p
      data-slot="data-changes-status"
      className={cn("flex min-w-0 items-start gap-2 text-sm", className)}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

function DataChangesStatusLine({ status }: { status: DataChangesStatus }) {
  switch (status.kind) {
    case "can-apply":
      return (
        <StatusLine icon={CheckIcon} className="text-muted-foreground">
          {status.databaseName
            ? `${status.databaseName} can be applied to original data`
            : "Can be applied to original data"}
        </StatusLine>
      );
    case "unconfirmed":
      return (
        <StatusLine icon={CircleAlertIcon} className="text-muted-foreground">
          Applicability not confirmed for {status.databaseName}
        </StatusLine>
      );
    case "conflicts":
      return (
        <StatusLine icon={TriangleAlertIcon} className="text-destructive">
          {pluralize(
            status.count,
            "conflict with original data",
            "conflicts with original data",
          )}
        </StatusLine>
      );
    case "applied":
      return (
        <StatusLine icon={CheckIcon} className="text-muted-foreground">
          Applied to {status.databaseName ?? hiddenDatabase}
        </StatusLine>
      );
    case "not-applied":
      return (
        <p
          data-slot="data-changes-status"
          className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          <CircleAlertIcon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 wrap-anywhere">
            {status.databaseName ?? capitalize(hiddenDatabase)}
          </span>
          <Badge variant="outline">Not applied</Badge>
        </p>
      );
    case "needs-approval":
      return (
        <StatusLine
          icon={CircleAlertIcon}
          className="font-medium text-badge-amber-foreground"
        >
          {status.databaseName ?? capitalize(hiddenDatabase)} needs approval
          from another member
        </StatusLine>
      );
    case "approval-not-counted":
      return (
        <p
          data-slot="data-changes-status"
          className="flex min-w-0 items-start gap-2 text-sm text-muted-foreground"
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0">
            Your approval doesn't count for{" "}
            {status.databaseName ?? hiddenDatabase} because you aren't a member
            of it.
          </span>
        </p>
      );
    case "changed-after-approval":
      return (
        <StatusLine
          icon={TriangleAlertIcon}
          className="font-medium text-badge-amber-foreground"
        >
          Data changed after the last approval
        </StatusLine>
      );
  }
}

/** One line in place of the changes in an RDB the viewer can't read (08 DR-20). */
export function HiddenDataChanges({ className }: { className?: string }) {
  return (
    <p
      data-slot="hidden-data-changes"
      className={cn(
        "flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground",
        className,
      )}
    >
      <LockIcon aria-hidden className="size-4 shrink-0" />
      Changes in a database you can't access
    </p>
  );
}

export type DataChangesProps = {
  /** Targets in the RDBs the viewer can read, in the order of the Diff section. */
  targets: DataChangeTarget[];
  /** Some changes are in an RDB the viewer can't read (08 DR-20). */
  hiddenChanges?: boolean;
  /**
   * A Private pull request away from the device that keeps its changes. The
   * targets stay hidden until it's opened there (08 DR-17).
   */
  elsewhere?: boolean;
  /** Lines under the list, in the order given. */
  status?: DataChangesStatus[];
  /** Opens the target in the Diff section. Without it the rows are not interactive. */
  onTargetSelect?: (id: string) => void;
  /** Checks the changes against the original data now (08 DR-13). */
  onCheckAgain?: () => void;
  checking?: boolean;
  className?: string;
};

/** Data changes of a pull request, under Files changed (08 DR-06). */
export function DataChanges({
  targets,
  hiddenChanges = false,
  elsewhere = false,
  status = [],
  onTargetSelect,
  onCheckAgain,
  checking = false,
  className,
}: DataChangesProps) {
  return (
    <section
      data-slot="data-changes"
      aria-label="Data changes"
      className={cn("flex w-full max-w-310.5 flex-col pt-4", className)}
    >
      <div
        data-slot="data-changes-title"
        className="flex items-center gap-2 rounded-md p-2"
      >
        <Table2Icon aria-hidden className="size-4" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          Data changes
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Check again"
                disabled={checking}
                onClick={onCheckAgain}
              />
            }
          >
            {checking ? <Spinner /> : <RefreshCwIcon />}
          </TooltipTrigger>
          <TooltipContent>Check again</TooltipContent>
        </Tooltip>
      </div>
      <div
        data-slot="data-target-list"
        className="flex flex-col rounded-lg border"
      >
        {elsewhere ? (
          <p className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground">
            <LaptopIcon aria-hidden className="size-4 shrink-0" />
            Open this on the device with your local changes to see the data
            changes
          </p>
        ) : (
          targets.map((target) => (
            <DataTargetItem
              key={target.id}
              target={target}
              onSelect={onTargetSelect}
            />
          ))
        )}
        {hiddenChanges && (
          <HiddenDataChanges
            className={cn(
              (elsewhere || targets.length > 0) && "border-t border-border",
            )}
          />
        )}
      </div>
      {status.length > 0 && (
        <div className="flex flex-col gap-1.5 px-2 pt-2">
          {status.map((line) => (
            <DataChangesStatusLine
              key={`${line.kind}-${"databaseName" in line ? line.databaseName : ""}`}
              status={line}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export type ApplyDataChangesButtonProps = {
  onApply?: () => void;
  /**
   * Why the button is off, from 08 DR-12, for example "Review required" or
   * "Only members of warehouse can merge its data changes". It shows in a Tooltip.
   */
  disabledReason?: string;
  /** The data is being applied (08 DR-22). */
  pending?: boolean;
};

/**
 * In place of the merge button while the pull request is merged on GitHub and
 * its data is not applied yet (03 MG-09, 08 DR-22).
 */
export function ApplyDataChangesButton({
  onApply,
  disabledReason,
  pending = false,
}: ApplyDataChangesButtonProps) {
  const button = (
    <Button
      data-slot="apply-data-changes"
      variant="success"
      className="@max-[480px]/pr-post:h-auto @max-[480px]/pr-post:min-h-8 @max-[480px]/pr-post:w-full @max-[480px]/pr-post:wrap-anywhere @max-[480px]/pr-post:whitespace-normal"
      onClick={onApply}
      disabled={disabledReason !== undefined || pending}
    >
      {pending && <Spinner />}
      Apply data changes
    </Button>
  );
  if (disabledReason === undefined) return button;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex shrink-0 @max-[480px]/pr-post:w-full" />}
      >
        {button}
      </TooltipTrigger>
      <TooltipContent>{disabledReason}</TooltipContent>
    </Tooltip>
  );
}

/** Under a review post: its data comments the viewer can't read (03 PR-16). */
export function HiddenDataComments({ count }: { count: number }) {
  return (
    <p
      data-slot="hidden-data-comments"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <LockIcon aria-hidden className="size-4 shrink-0" />
      {pluralize(
        count,
        "comment on data you can't access",
        "comments on data you can't access",
      )}
    </p>
  );
}
