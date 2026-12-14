import { Badge } from "@work-system/ui/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { LaptopIcon } from "lucide-react";
import type { ReactNode } from "react";
import type {
  DataBranch,
  DatabaseSummary,
  DataEditBlock,
  DataObjectStatus,
  StructuredDataClient,
} from "./structured-data-types";

/**
 * Added, Deleted, or Renamed after a table or schema on a data branch (08 DV-06, P-282),
 * as the file tree marks files. Renamed shows the original name in a Tooltip.
 */
export function DataObjectBadge({
  status,
  previousName,
}: {
  status: DataObjectStatus;
  previousName?: string;
}) {
  if (status === "added") return <Badge variant="green">Added</Badge>;
  if (status === "deleted") return <Badge variant="destructive">Deleted</Badge>;
  if (previousName === undefined) return <Badge variant="green">Renamed</Badge>;
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="green" />}>
        Renamed
      </TooltipTrigger>
      <TooltipContent>Renamed from {previousName}</TooltipContent>
    </Tooltip>
  );
}

/** Tooltip of the local changes notes and their first-time Alert (08 DV-17). */
export const LOCAL_ONLY_HINT =
  "These changes aren't backed up. They'll be lost if you remove the app or this workspace from this device. Apply them or add them to a pull request to keep them.";

export const STALE_CHANGES_HINT = "Local changes older than 7 days";

const countFormat = new Intl.NumberFormat("en-US");

/** 1,284 */
export function formatCount(count: number) {
  return countFormat.format(count);
}

/** "1 row", "1,284 rows" */
export function pluralize(count: number, singular: string, plural: string) {
  return `${formatCount(count)} ${count === 1 ? singular : plural}`;
}

export type EditBlockInput = {
  client: StructuredDataClient;
  database: Pick<DatabaseSummary, "readOnly" | "joined" | "reviewRequired">;
  branch: DataBranch;
  /** The `work_system` schema or one of its tables. */
  productData?: boolean;
  /** A view or materialized view. */
  view?: boolean;
  /**
   * A table whose definition the server can't compute row changes for (DE-13 5-1).
   * Pass it only for row editing; structure editing leaves it out.
   */
  unsupportedDefinition?: boolean;
  /**
   * Row tracking the server hasn't attached to the table (DE-13 5-2): pending while it
   * will within a minute, unavailable when it can't. Pass it only for editing and
   * deleting existing rows; Insert row and structure editing leave it out.
   */
  rowTracking?: "pending" | "unavailable";
};

/** The first reason of 08 DE-13 that applies, or undefined when the data can be edited. */
export function resolveEditBlock({
  client,
  database,
  branch,
  productData = false,
  view = false,
  unsupportedDefinition = false,
  rowTracking,
}: EditBlockInput): DataEditBlock | undefined {
  if (client === "runtime-disconnected") return "runtime-disconnected";
  if (productData) return "product-data";
  if (view) return "view";
  if (database.readOnly) return "read-only-connection";
  if (!database.joined) return "not-member";
  if (unsupportedDefinition) return "unsupported-definition";
  if (rowTracking) return `row-tracking-${rowTracking}`;
  if (branch.kind === "original" && database.reviewRequired) {
    return "review-required";
  }
  return undefined;
}

/**
 * DE-13 line 1 and DV-16: the Tooltip of every edit control while the app isn't
 * connected to its local runtime, and the Sonner of a cell edit.
 */
export const EDIT_UNAVAILABLE_HINT =
  "Editing is unavailable. Restart Work System to edit.";

/** The line of 08 DE-13 for the reason. */
export function editBlockMessage(block: DataEditBlock, databaseName: string) {
  const messages: Record<DataEditBlock, string> = {
    "runtime-disconnected": EDIT_UNAVAILABLE_HINT,
    "product-data": "Product data is read-only.",
    view: "Views are read-only.",
    "read-only-connection": "This database connection is read-only.",
    "not-member": "Join this database to edit",
    "unsupported-definition":
      "This table's definition isn't supported for editing rows.",
    "row-tracking-pending":
      "Editing existing rows is being set up for this table. Try again in a minute.",
    "row-tracking-unavailable":
      "Existing rows in this table can't be edited or deleted. Ask a database administrator to let Work System track changes to it.",
    "review-required": `Changes to ${databaseName} go through pull requests. Choose an issue to edit.`,
  };
  return messages[block];
}

/**
 * Tooltip of an edit item that is disabled for the reason: the DE-13 line, or
 * Choose an issue to edit on a reviewed Original branch (08 화면의 Require review).
 */
export function disabledEditHint(block: DataEditBlock) {
  if (block === "review-required") return "Choose an issue to edit";
  return editBlockMessage(block, "");
}

/** Wraps a disabled control so its Tooltip still shows on hover. */
export function DisabledHint({
  hint,
  side = "top",
  children,
}: {
  hint: string;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<div />}>{children}</TooltipTrigger>
      <TooltipContent side={side}>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** Amber badge of an RDB whose Require review is off (08 화면의 Require review). */
export function ReviewOffBadge() {
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant="amber" />}>
        Review off
      </TooltipTrigger>
      <TooltipContent>Changes can be applied without review.</TooltipContent>
    </Tooltip>
  );
}

/** `laptop` and Saved on this device only, with the DV-17 Tooltip. */
export function LocalOnlyNote() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" />
        }
      >
        Saved on this device only
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{LOCAL_ONLY_HINT}</TooltipContent>
    </Tooltip>
  );
}

/** `laptop` (12) and `{n} local changes`. */
export function LocalChangesCount({ count }: { count: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      <LaptopIcon className="size-3" />
      {pluralize(count, "local change", "local changes")}
    </span>
  );
}

/** Amber dot of a branch whose oldest local change is older than 7 days (08 DV-17). */
export function StaleChangesDot() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={STALE_CHANGES_HINT}
            className="size-1.5 shrink-0 rounded-full bg-badge-amber-foreground"
          />
        }
      />
      <TooltipContent>{STALE_CHANGES_HINT}</TooltipContent>
    </Tooltip>
  );
}
