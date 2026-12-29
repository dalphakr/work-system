import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  BotIcon,
  BoxIcon,
  ChartLineIcon,
  ChevronDownIcon,
  EyeIcon,
  KeyRoundIcon,
  LayersIcon,
  type LucideIcon,
  PlusIcon,
  Table2Icon,
  Undo2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { valueText } from "./data-grid";
import type {
  DataChangeCounts,
  DataChangeTarget,
  DataChangeTargetKind,
  DataColumn,
  DataColumnChange,
  DataConflictKind,
  DataDiffFilter,
  DataDiffRow,
  DataStructureDiff,
  DataStructureEdit,
  DataValue,
} from "./structured-data-types";

/** Icon of each target kind in data change lists (08 화면의 PR 스레드에 더하는 것). */
export const dataTargetIcon: Record<DataChangeTargetKind, LucideIcon> = {
  table: Table2Icon,
  schema: LayersIcon,
  entity: BoxIcon,
  "metric-view": ChartLineIcon,
};

/** `{RDB} · {schema}`, or the RDB alone for a target outside a schema. */
export function dataTargetPath(
  target: Pick<DataChangeTarget, "databaseName" | "schemaName">,
) {
  if (target.schemaName === undefined) return target.databaseName;
  return `${target.databaseName} · ${target.schemaName}`;
}

/** Added, modified, and deleted row counts, for example "+12 ~3 -1". Zero counts are left out. */
export function DataChangeCountsLabel({
  counts,
}: {
  counts: DataChangeCounts;
}) {
  return (
    <span
      data-slot="data-change-counts"
      className="flex shrink-0 items-center gap-2 text-xs font-medium"
    >
      {counts.added > 0 && (
        <span className="text-success-foreground">+{counts.added}</span>
      )}
      {counts.modified > 0 && (
        <span className="text-badge-amber-foreground">~{counts.modified}</span>
      )}
      {counts.deleted > 0 && (
        <span className="text-destructive">-{counts.deleted}</span>
      )}
    </span>
  );
}

export type DataTargetItemProps = {
  target: DataChangeTarget;
  /** Makes the row open the target, for example in the Diff section. */
  onSelect?: (id: string) => void;
  /** Before the icon, such as a Checkbox. */
  leading?: ReactNode;
  /** In place of the kind icon, such as `laptop` in the composer. */
  media?: ReactNode;
  /** After the counts and Badges, such as a more menu or the collapse button. */
  trailing?: ReactNode;
  className?: string;
};

/**
 * One target: kind icon, name, `{RDB} · {schema}`, counts, and the `Schema` and
 * `Conflict` Badges. Rows of Data changes and the header of a data diff share it,
 * as Changed Files and the Diff file header share ChangedFileItem.
 */
export function DataTargetItem({
  target,
  onSelect,
  leading,
  media,
  trailing,
  className,
}: DataTargetItemProps) {
  const Icon =
    target.tableKind === "view" ? EyeIcon : dataTargetIcon[target.kind];
  let title: ReactNode = <span className="truncate">{target.name}</span>;
  if (onSelect !== undefined) {
    title = (
      <button
        type="button"
        onClick={() => onSelect(target.id)}
        className="truncate outline-none after:absolute after:inset-0"
      >
        {target.name}
      </button>
    );
  }
  return (
    <Item
      data-slot="data-target"
      size="xs"
      layout="horizontal"
      className={cn(
        "flex-nowrap",
        onSelect !== undefined &&
          "relative hover:bg-muted has-[button:focus-visible]:border-ring has-[button:focus-visible]:ring-3 has-[button:focus-visible]:ring-ring",
        className,
      )}
    >
      {leading}
      <ItemMedia className="size-7">
        {media ?? <Icon aria-hidden className="size-4" />}
      </ItemMedia>
      <ItemContent>
        <ItemTitle title={target.name} className="min-w-0 shrink">
          {title}
        </ItemTitle>
        {/* The path gives way first and ends with an ellipsis, never a cut letter. */}
        <ItemDescription className="truncate">
          {dataTargetPath(target)}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0">
        <DataChangeCountsLabel counts={target.counts} />
        {target.schemaChanged && <Badge variant="secondary">Schema</Badge>}
        {target.conflict && <Badge variant="amber">Conflict</Badge>}
        {target.recordedBy !== undefined && (
          <RecordedByMark name={target.recordedBy} />
        )}
        {trailing}
      </ItemActions>
    </Item>
  );
}

/** The bot icon of a change an Agent recorded, with `Recorded by {name}` (08 DA-06). */
function RecordedByMark({ name }: { name: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={`Recorded by ${name}`}
            className="flex size-6 items-center justify-center text-muted-foreground"
          />
        }
      >
        <BotIcon className="size-4" />
      </TooltipTrigger>
      <TooltipContent>Recorded by {name}</TooltipContent>
    </Tooltip>
  );
}

const filters: { value: DataDiffFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "added", label: "Added" },
  { value: "modified", label: "Modified" },
  { value: "deleted", label: "Deleted" },
];

/**
 * Whose change a conflict compares with the original data.
 * mine: the device's local changes. Buttons are Keep original and Keep mine.
 * pull-request: a pull request's data changes. Buttons are Keep original and Keep pull request.
 */
export type DataConflictOwner = "mine" | "pull-request";

export type DataDiffProps = {
  target: DataChangeTarget;
  /** All columns of the table in table order. Leave it out for a target without rows. */
  columns?: DataColumn[];
  /** Loaded rows for the current filter, 100 at a time. */
  rows?: DataDiffRow[];
  /** Before and after of the column list, when the structure changed. */
  structure?: DataStructureDiff;
  /** YAML line diff of an Entity or Metric View definition, drawn with `@pierre/diffs`. */
  definition?: ReactNode;
  /** Filter the loaded snapshot when the host has no server-side filter. */
  filterLoaded?: boolean;
  filter?: DataDiffFilter;
  onFilterChange?: (filter: DataDiffFilter) => void;
  /** More rows are left for the filter. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** Whether the diff is shown. Uncontrolled diffs use defaultOpen. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Checkbox in the header. Leave onSelectedChange out to hide it. */
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  /** A more menu after the counts. */
  menu?: ReactNode;
  conflictOwner?: DataConflictOwner;
  /** Resolves a conflicting row. Leave both out for people who can't resolve conflicts. */
  onKeepOriginal?: (rowKey: string) => void;
  onKeepChange?: (rowKey: string) => void;
  /**
   * Pull requests in the desktop app: a conflict without a Keep pull request button
   * opens the row on the Issue branch (08 DR-14).
   */
  onEditConflict?: (rowKey: string) => void;
  /** Issue ID in `Edit on {Issue ID}`. */
  issueKey?: string;
  /** Local changes: the `Discard` button at the end of a hovered row. */
  onDiscardRow?: (rowKey: string) => void;
  /** Pull requests: the `plus` buttons of a hovered row and cell (08 DR-09). */
  onCommentRow?: (rowKey: string) => void;
  onCommentCell?: (rowKey: string, column: string) => void;
  /** Inline comments under rows, by row key. Pass DiffCommentThread elements. */
  comments?: Record<string, ReactNode>;
  className?: string;
};

/** Identity columns first, then changed columns. Keep all columns when no row is modified. */
function changedColumns(columns: DataColumn[], rows: DataDiffRow[]) {
  const changed = new Set(
    rows.flatMap((row) => Object.keys(row.previousValues ?? {})),
  );
  const identity = new Set(
    rows.flatMap((row) =>
      row.change === "added" ? [] : (row.identityColumns ?? []),
    ),
  );
  const byName = new Map(columns.map((column) => [column.name, column]));
  return [
    ...[...identity].flatMap((name) => {
      const column = byName.get(name);
      return column ? [column] : [];
    }),
    ...columns.filter(
      (column) =>
        !identity.has(column.name) &&
        (changed.size === 0 ||
          column.primaryKey === true ||
          changed.has(column.name)),
    ),
  ];
}

/**
 * The data changes of one target under a header that repeats its row in Data
 * changes (08 DR-07). The structure comes first, then the rows. Local changes,
 * History, and the Diff section of a pull request use it.
 */
export function DataDiff({
  target,
  columns,
  rows,
  structure,
  definition,
  filterLoaded,
  filter = "all",
  onFilterChange,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  open,
  defaultOpen = true,
  onOpenChange,
  selected = false,
  onSelectedChange,
  menu,
  conflictOwner = "pull-request",
  onKeepOriginal,
  onKeepChange,
  onEditConflict,
  issueKey,
  onDiscardRow,
  onCommentRow,
  onCommentCell,
  comments,
  className,
}: DataDiffProps) {
  const [localFilter, setLocalFilter] = useState<DataDiffFilter>("all");
  const local = filterLoaded && !onFilterChange;
  const visibleRows =
    local && localFilter !== "all"
      ? rows?.filter((row) => row.change === localFilter)
      : rows;
  const [showAllColumns, setShowAllColumns] = useState(false);
  const shownColumns =
    columns === undefined || rows === undefined || showAllColumns
      ? columns
      : changedColumns(columns, rows);
  const canToggleColumns =
    showAllColumns ||
    (columns !== undefined &&
      shownColumns !== undefined &&
      shownColumns.length < columns.length);
  return (
    <Collapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      render={<section aria-label={target.name} />}
      data-slot="data-diff"
      className={cn(
        "group/data-diff w-full max-w-310.5 rounded-lg border",
        className,
      )}
    >
      <DataTargetItem
        target={target}
        className="sticky top-0 z-10 bg-background group-data-open/data-diff:rounded-b-none group-data-open/data-diff:border-b-border"
        leading={
          onSelectedChange !== undefined && (
            <Checkbox
              aria-label={`Select ${target.name}`}
              checked={selected}
              onCheckedChange={(checked) => onSelectedChange(checked === true)}
            />
          )
        }
        trailing={
          <>
            {menu}
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Toggle diff"
                />
              }
            >
              <ChevronDownIcon className="transition-transform group-data-closed/data-diff:-rotate-90" />
            </CollapsibleTrigger>
          </>
        }
      />
      <CollapsibleContent
        data-slot="data-diff-body"
        className="overflow-hidden rounded-b-lg"
      >
        {structure !== undefined && <StructureDiff structure={structure} />}
        {definition}
        {shownColumns !== undefined && visibleRows !== undefined && (
          <>
            <div
              data-slot="data-diff-toolbar"
              className="flex flex-wrap items-center gap-2 border-b px-3 py-2"
            >
              <Tabs
                value={local ? localFilter : filter}
                onValueChange={(next) => {
                  const picked = filters.find((item) => item.value === next);
                  if (picked !== undefined) {
                    if (local) setLocalFilter(picked.value);
                    else onFilterChange?.(picked.value);
                  }
                }}
              >
                <TabsList size="sm">
                  {filters.map((item) => (
                    <TabsTrigger key={item.value} value={item.value}>
                      {item.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              {canToggleColumns && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="ml-auto"
                  onClick={() => setShowAllColumns(!showAllColumns)}
                >
                  {showAllColumns ? "Show changed columns" : "Show all columns"}
                </Button>
              )}
            </div>
            {visibleRows.length === 0 ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">No rows</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr>
                      <th
                        aria-label="Change"
                        className="h-8 w-8 border-b bg-background"
                      />
                      {shownColumns.map((column) => (
                        <ColumnHeader key={column.name} column={column} />
                      ))}
                      <th
                        aria-label="Actions"
                        className="sticky right-0 h-8 w-full border-b bg-background"
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => (
                      <DiffRow
                        key={row.key}
                        row={row}
                        columns={shownColumns}
                        conflictOwner={conflictOwner}
                        onKeepOriginal={onKeepOriginal}
                        onKeepChange={onKeepChange}
                        onEditConflict={onEditConflict}
                        issueKey={issueKey}
                        onDiscardRow={onDiscardRow}
                        onCommentRow={onCommentRow}
                        onCommentCell={onCommentCell}
                        comment={comments?.[row.key]}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {hasMore && (
              <div className="border-t px-3 py-2">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={loadingMore}
                  onClick={onLoadMore}
                >
                  {loadingMore && <Spinner />}
                  Show 100 more rows
                </Button>
              </div>
            )}
          </>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ColumnHeader({ column }: { column: DataColumn }) {
  return (
    <th
      className={cn(
        "h-8 border-b bg-background px-2 text-left font-medium whitespace-nowrap",
        column.kind === "number" && "text-right",
      )}
    >
      <span className="inline-flex items-center gap-1.5">
        {column.primaryKey && (
          <KeyRoundIcon
            aria-label="Primary key"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
        {column.name}
        <span className="text-xs font-normal text-muted-foreground">
          {column.type}
        </span>
      </span>
    </th>
  );
}

const rowTone: Record<DataDiffRow["change"], string> = {
  added: "bg-success-surface",
  deleted: "bg-destructive-surface",
  modified: "bg-background group-hover/row:bg-muted",
};

const rowMarker: Record<DataDiffRow["change"], ReactNode> = {
  added: <span className="text-success-foreground">+</span>,
  deleted: <span className="text-destructive">-</span>,
  modified: null,
};

// Hover buttons stay hidden until the row or cell is hovered or the button has focus.
const revealOnRowHover =
  "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100";

type DiffRowProps = Pick<
  DataDiffProps,
  | "onKeepOriginal"
  | "onKeepChange"
  | "onEditConflict"
  | "issueKey"
  | "onDiscardRow"
  | "onCommentRow"
  | "onCommentCell"
> & {
  row: DataDiffRow;
  columns: DataColumn[];
  conflictOwner: DataConflictOwner;
  comment?: ReactNode;
};

function DiffRow({
  row,
  columns,
  conflictOwner,
  onKeepOriginal,
  onKeepChange,
  onEditConflict,
  issueKey,
  onDiscardRow,
  onCommentRow,
  onCommentCell,
  comment,
}: DiffRowProps) {
  const tone = rowTone[row.change];
  return (
    <>
      <tr className="group/row">
        <td
          className={cn("h-8 w-8 border-b px-2 text-center font-medium", tone)}
        >
          {rowMarker[row.change]}
        </td>
        {columns.map((column) => (
          <DiffCell
            key={column.name}
            row={row}
            column={column}
            tone={tone}
            onComment={onCommentCell}
          />
        ))}
        <td className={cn("sticky right-0 h-8 w-full border-b px-2", tone)}>
          <div className="flex items-center justify-end gap-1">
            {row.conflict !== undefined && (
              <Badge variant="amber">Conflict</Badge>
            )}
            {row.recordedBy !== undefined && (
              <RecordedByMark name={row.recordedBy} />
            )}
            {onDiscardRow !== undefined && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Discard"
                      className={revealOnRowHover}
                      onClick={() => onDiscardRow(row.key)}
                    />
                  }
                >
                  <Undo2Icon />
                </TooltipTrigger>
                <TooltipContent>Discard</TooltipContent>
              </Tooltip>
            )}
            {onCommentRow !== undefined && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Comment on row"
                className={revealOnRowHover}
                onClick={() => onCommentRow(row.key)}
              >
                <PlusIcon />
              </Button>
            )}
          </div>
        </td>
      </tr>
      {row.conflict !== undefined && (
        <tr>
          <td colSpan={columns.length + 2} className="border-b bg-muted p-3">
            <ConflictPanel
              row={row}
              conflictOwner={conflictOwner}
              onKeepOriginal={onKeepOriginal}
              onKeepChange={onKeepChange}
              onEditConflict={onEditConflict}
              issueKey={issueKey}
            />
          </td>
        </tr>
      )}
      {comment !== undefined && (
        <tr>
          <td colSpan={columns.length + 2} className="border-b">
            {comment}
          </td>
        </tr>
      )}
    </>
  );
}

export function DiffValue({ value }: { value: DataValue | undefined }) {
  if (value === undefined)
    return (
      <Badge
        variant="outline"
        className="border-destructive/30 text-destructive"
      >
        Deleted
      </Badge>
    );
  if (value === null)
    return <span className="text-muted-foreground italic">NULL</span>;
  if (value === "") return <span className="text-muted-foreground">Empty</span>;
  return valueText(value);
}

function diffValueTitle(value: DataValue | undefined) {
  return value === undefined
    ? "Deleted"
    : value === ""
      ? "Empty"
      : valueText(value);
}

function DiffCell({
  row,
  column,
  tone,
  onComment,
}: {
  row: DataDiffRow;
  column: DataColumn;
  tone: string;
  onComment?: (rowKey: string, column: string) => void;
}) {
  const previous = row.previousValues;
  const changed =
    previous !== undefined && Object.hasOwn(previous, column.name);
  const currentValue = Object.hasOwn(row.values, column.name)
    ? row.values[column.name]
    : undefined;
  return (
    <td
      className={cn(
        "group/cell relative h-8 max-w-80 border-b px-2 whitespace-nowrap",
        column.kind === "number" && "text-right",
        tone,
      )}
    >
      {changed ? (
        <div className="py-1">
          <span
            className="block truncate text-muted-foreground line-through"
            title={diffValueTitle(previous[column.name])}
          >
            <DiffValue value={previous[column.name]} />
          </span>
          <span
            className="block truncate text-success-foreground"
            title={diffValueTitle(currentValue)}
          >
            <DiffValue value={currentValue} />
          </span>
        </div>
      ) : (
        <span className="block truncate" title={diffValueTitle(currentValue)}>
          <DiffValue value={currentValue} />
        </span>
      )}
      {onComment !== undefined && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Comment on ${column.name}`}
          className={cn(
            "absolute top-1 bg-background opacity-0 group-hover/cell:opacity-100 focus-visible:opacity-100",
            column.kind === "number" ? "start-1" : "end-1",
          )}
          onClick={() => onComment(row.key, column.name)}
        >
          <PlusIcon />
        </Button>
      )}
    </td>
  );
}

// Conflicts the change can win: Keep mine or Keep pull request (08 DR-14).
const keepableConflicts: DataConflictKind[] = [
  "modified",
  "deleted-modified",
  "added",
];

const conflictMessage: Partial<Record<DataConflictKind, string>> = {
  "modified-deleted": "This row was deleted from the original data.",
  "key-exists": "The new primary key is already in the original data.",
};

/** Columns whose values the conflict compares. */
function comparedColumns(row: DataDiffRow) {
  const original = row.conflict?.originalValues ?? {};
  if (row.change === "modified") return Object.keys(row.previousValues ?? {});
  if (row.change === "deleted") {
    return Object.keys(original).filter(
      (column) => original[column] !== row.values[column],
    );
  }
  return Object.keys(original);
}

function ConflictValue({ label, value }: { label: string; value: ReactNode }) {
  return (
    <dd className="flex min-w-0 items-baseline gap-1.5">
      <span className="w-28 shrink-0 text-xs text-muted-foreground">
        {label}
      </span>
      <span className="min-w-0 break-words">{value}</span>
    </dd>
  );
}

/**
 * The original data's current value, the recorded previous value, and the
 * change side by side, with the buttons of 08 DR-14 for the conflict's kind.
 */
function ConflictPanel({
  row,
  conflictOwner,
  onKeepOriginal,
  onKeepChange,
  onEditConflict,
  issueKey,
}: Pick<
  DiffRowProps,
  "row" | "onKeepOriginal" | "onKeepChange" | "onEditConflict" | "issueKey"
> & { conflictOwner: DataConflictOwner }) {
  const conflict = row.conflict;
  if (conflict === undefined) return null;
  const keepable = keepableConflicts.includes(conflict.kind);
  const changeLabel = conflictOwner === "mine" ? "Mine" : "Pull request";
  const message =
    conflict.kind === "constraint"
      ? `Breaks ${conflict.constraint ?? "a constraint"}`
      : conflictMessage[conflict.kind];
  return (
    <div
      data-slot="data-conflict"
      className="sticky left-0 flex max-w-sm flex-col gap-3 whitespace-normal"
    >
      {message !== undefined ? (
        <p>{message}</p>
      ) : (
        <dl className="flex flex-col gap-3">
          {comparedColumns(row).map((column) => (
            <div key={column} className="flex flex-col gap-1">
              <dt className="font-medium">{column}</dt>
              <ConflictValue
                label="Original now"
                value={<DiffValue value={conflict.originalValues?.[column]} />}
              />
              {row.change !== "added" && (
                <ConflictValue
                  label="Recorded before"
                  value={
                    <DiffValue
                      value={
                        row.change === "modified"
                          ? row.previousValues?.[column]
                          : row.values[column]
                      }
                    />
                  }
                />
              )}
              <ConflictValue
                label={changeLabel}
                value={
                  row.change === "deleted" ? (
                    <DiffValue value={undefined} />
                  ) : (
                    <DiffValue value={row.values[column]} />
                  )
                }
              />
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap gap-2">
        {onKeepOriginal !== undefined && conflict.kind !== "constraint" && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => onKeepOriginal(row.key)}
          >
            Keep original
          </Button>
        )}
        {onKeepChange !== undefined && keepable && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => onKeepChange(row.key)}
          >
            {conflictOwner === "mine" ? "Keep mine" : "Keep pull request"}
          </Button>
        )}
        {onEditConflict !== undefined &&
          !keepable &&
          issueKey !== undefined && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => onEditConflict(row.key)}
            >
              Edit on {issueKey}
            </Button>
          )}
      </div>
    </div>
  );
}

const columnTone: Record<DataColumnChange["change"], string> = {
  added: "bg-success-surface text-success-foreground",
  removed: "bg-destructive-surface text-destructive",
  modified: "bg-badge-amber text-foreground",
  unchanged: "",
};

type ColumnDiffRow = DataColumnChange & {
  oldName?: string;
  changedProperties?: DataStructureEdit[];
};

function ColumnDiffRows({ structure }: { structure: DataStructureDiff }) {
  const columns = new Map<string, ColumnDiffRow>();
  const renames = new Map<string, string>();
  const replacedColumns: ColumnDiffRow[] = [];
  for (const edit of structure.edits ?? []) {
    if (
      edit.label === "Column name" &&
      edit.before !== null &&
      edit.after !== null
    ) {
      renames.set(edit.after, renames.get(edit.before) ?? edit.before);
      renames.delete(edit.before);
    }
  }
  const aliases = (structure.edits ?? []).filter(
    (edit) =>
      edit.label === "Column name" &&
      edit.before !== null &&
      edit.after !== null,
  );
  const finalName = (name: string) =>
    aliases.reduce(
      (current, edit) =>
        current === edit.before ? (edit.after ?? current) : current,
      name,
    );
  for (const [name, oldName] of renames)
    columns.set(name, { name, oldName, change: "modified" });
  for (const column of structure.columns) {
    const name = finalName(column.name);
    const prior = columns.get(name);
    if (
      prior &&
      !prior.oldName &&
      ((prior.change === "added" && column.change === "removed") ||
        (prior.change === "removed" && column.change === "added"))
    ) {
      replacedColumns.push(prior.change === "removed" ? prior : column);
      columns.set(name, prior.change === "added" ? prior : column);
      continue;
    }
    columns.set(name, {
      name,
      change: prior?.oldName ? "modified" : column.change,
      oldName: prior?.oldName,
      before: prior?.before ?? column.before,
      after: column.after ?? prior?.after,
    });
  }
  for (const edit of structure.edits ?? []) {
    if (edit.column === undefined) continue;
    const name = finalName(edit.column);
    const prior = columns.get(name);
    columns.set(name, {
      ...prior,
      name,
      change: prior?.change ?? "modified",
      changedProperties: [...(prior?.changedProperties ?? []), edit],
    });
  }
  const order = (column: ColumnDiffRow) =>
    column.oldName
      ? 0
      : column.change === "modified" || column.change === "unchanged"
        ? 1
        : column.change === "added"
          ? 2
          : 3;
  const rows = [...columns.values(), ...replacedColumns].sort(
    (a, b) => order(a) - order(b),
  );
  return (
    rows.length > 0 && (
      <div className="divide-y rounded-md border">
        {rows.map((column) => (
          <div
            key={`${column.change}:${column.name}`}
            data-slot="column-diff-row"
            data-change={column.change}
            className={cn("px-3 py-1 text-sm", columnTone[column.change])}
          >
            <div className="hidden @min-[640px]:grid @min-[640px]:grid-cols-2 @min-[640px]:gap-3">
              {(["before", "after"] as const).map((side) => {
                const missing =
                  side === "before"
                    ? column.change === "added"
                    : column.change === "removed";
                const definition = column[side];
                const other = column[side === "before" ? "after" : "before"];
                const typeChanged =
                  column.before !== undefined &&
                  column.after !== undefined &&
                  column.before !== column.after;
                return (
                  <div
                    key={side}
                    data-slot="column-definition"
                    data-side={side}
                    className="min-w-0"
                  >
                    {missing ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <>
                        <ColumnDiffName
                          column={column}
                          name={side === "before" ? column.oldName : undefined}
                        />
                        {definition !== undefined && (
                          <div
                            data-slot={
                              typeChanged ? "column-property" : undefined
                            }
                            data-property={typeChanged ? "type" : undefined}
                            className="wrap-anywhere text-xs text-muted-foreground"
                          >
                            {typeChanged && "type "}
                            <DefinitionTokens
                              value={definition}
                              other={other}
                            />
                          </div>
                        )}
                        {column.changedProperties?.map((property, index) => (
                          <div
                            key={`${property.label}:${index}`}
                            data-slot="column-property"
                            data-property={property.label}
                            className="wrap-anywhere text-xs text-muted-foreground"
                          >
                            {property.label}{" "}
                            <DefinitionTokens
                              value={propertyValue(property, side)}
                              other={propertyValue(
                                property,
                                side === "before" ? "after" : "before",
                              )}
                            />
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            <CompactColumnDiff column={column} />
          </div>
        ))}
      </div>
    )
  );
}

function ColumnDiffName({
  column,
  name = column.name,
}: {
  column: ColumnDiffRow;
  name?: string;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1 font-medium">
      {column.change === "added" && (
        <span role="img" aria-label="added">
          +
        </span>
      )}
      {column.change === "modified" && (
        <span
          role="img"
          aria-label="modified"
          className="text-badge-amber-foreground"
        >
          ~
        </span>
      )}
      {column.change === "removed" && (
        <span role="img" aria-label="removed">
          −
        </span>
      )}
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
    </span>
  );
}

function propertyValue(property: DataStructureEdit, side: "before" | "after") {
  return property[side] ?? property.empty ?? "None";
}

// Keep SQL strings and quoted identifiers intact while comparing tokens.
function definitionTokens(text: string) {
  return (
    text.match(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[\p{L}\p{N}_$]+|\s+|./gu) ?? []
  );
}

function definitionParts(
  value: string,
  other: string,
): [string, string, string] {
  const current = definitionTokens(value);
  const previous = definitionTokens(other);
  let start = 0;
  let end = 0;
  const limit = Math.min(current.length, previous.length);
  while (start < limit && current[start] === previous[start]) start++;
  while (
    end < limit - start &&
    current[current.length - 1 - end] === previous[previous.length - 1 - end]
  ) {
    end++;
  }
  return [
    current.slice(0, start).join(""),
    current.slice(start, current.length - end).join(""),
    current.slice(current.length - end).join(""),
  ];
}

function DefinitionTokens({ value, other }: { value: string; other?: string }) {
  if (other === undefined || value === other) return value;
  const [start, changed, end] = definitionParts(value, other);
  const current = definitionTokens(changed);
  const previous = definitionTokens(definitionParts(other, value)[1]);
  const groups: { offset: number; text: string; changed: boolean }[] = [];
  let offset = start.length;
  for (const [index, token] of current.entries()) {
    const marked =
      current.length !== previous.length || token !== previous[index];
    const last = groups.at(-1);
    if (last && last.changed === marked) last.text += token;
    else groups.push({ offset, text: token, changed: marked });
    offset += token.length;
  }
  return (
    <>
      {start}
      {groups.map((group) =>
        group.changed ? (
          <span
            key={group.offset}
            className="rounded-sm bg-badge-amber px-0.5 font-medium text-badge-amber-foreground"
          >
            {group.text}
          </span>
        ) : (
          group.text
        ),
      )}
      {end}
    </>
  );
}

function ColumnTransition({
  before,
  after,
  property,
  definition = false,
}: {
  before: string;
  after: string;
  property: string;
  definition?: boolean;
}) {
  const [, , tail] = definitionParts(before, after);
  // A common type modifier is still part of each type (e.g. numeric(12,2)).
  // Only the shared attributes at the end of a definition are printed once.
  const tailTokens = definitionTokens(tail);
  const attributes = definition
    ? tailTokens.findIndex(
        (token, index) =>
          /^\s+$/u.test(tailTokens[index - 1] ?? "") &&
          (/^(?:DEFAULT|REFERENCES|PRIMARY|UNIQUE|CHECK|COLLATE|GENERATED)$/u.test(
            token,
          ) ||
            (token === "NOT" && tailTokens[index + 2] === "NULL")),
      )
    : -1;
  const shared =
    attributes < 0 ? "" : tailTokens.slice(attributes - 1).join("");
  const oldValue = shared ? before.slice(0, -shared.length) : before;
  return (
    <div
      data-slot="column-property"
      data-property={property}
      className="wrap-anywhere text-xs text-muted-foreground"
    >
      {property}{" "}
      {before === after ? (
        after
      ) : (
        <>
          <span data-side="before">
            <span className="sr-only">Before: </span>
            <del>{oldValue}</del>
          </span>{" "}
          <span aria-hidden="true">→</span>{" "}
          <span data-side="after">
            <span className="sr-only">After: </span>
            <DefinitionTokens value={after} other={before} />
          </span>
        </>
      )}
    </div>
  );
}

function CompactColumnDiff({ column }: { column: ColumnDiffRow }) {
  const { before, after, change, oldName, changedProperties } = column;
  const removed = change === "removed";
  const hasTypeChange =
    before !== undefined && after !== undefined && before !== after;
  const definition = removed ? before : (after ?? before);
  const unchanged = change === "unchanged" && !changedProperties?.length;
  return (
    <div
      data-slot="column-definition"
      data-side={removed ? "before" : "after"}
      className={cn(
        "min-w-0 @min-[640px]:hidden",
        unchanged && "flex min-h-7 flex-wrap items-center gap-x-2",
      )}
    >
      {oldName && (
        <div className="flex min-w-0 items-baseline gap-1">
          <span
            title={oldName}
            className="min-w-0 truncate text-muted-foreground line-through"
          >
            <span className="sr-only">Before: </span>
            {oldName}
          </span>
          <span aria-hidden="true">→</span>
          <span className="sr-only">After: </span>
          <ColumnDiffName column={column} />
        </div>
      )}
      {!oldName && <ColumnDiffName column={column} />}
      {hasTypeChange ? (
        <ColumnTransition
          property="type"
          before={before}
          after={after}
          definition
        />
      ) : (
        definition !== undefined && (
          <div
            className={cn(
              "min-w-0 wrap-anywhere text-xs text-muted-foreground",
              removed && "line-through",
            )}
          >
            {definition}
          </div>
        )
      )}
      {changedProperties?.map((property, index) => (
        <ColumnTransition
          key={`${property.label}:${index}`}
          property={property.label}
          before={propertyValue(property, "before")}
          after={propertyValue(property, "after")}
        />
      ))}
    </div>
  );
}

/**
 * One side of a labelled structure edit. A missing value is muted, and SQL such as a
 * view's SELECT keeps its lines in a code block that scrolls sideways (08 DE-09).
 */
function StructureEditValue({
  edit,
  side,
}: {
  edit: DataStructureEdit;
  side: "before" | "after";
}) {
  const value = edit[side];
  const label = (
    <span className="sr-only">
      {side === "before" ? "Before: " : "After: "}
    </span>
  );
  if (value === null)
    return (
      <dd className="text-sm text-muted-foreground">
        {label}
        {edit.empty ?? "None"}
      </dd>
    );
  if (edit.format === "sql")
    return (
      <dd className="min-w-0">
        {label}
        <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
          {value}
        </pre>
      </dd>
    );
  return (
    <dd className="whitespace-pre-wrap wrap-anywhere text-sm">
      {label}
      {value}
    </dd>
  );
}

/** Column lists before and after a structure change, and its DDL behind Show SQL. */
function StructureDiff({ structure }: { structure: DataStructureDiff }) {
  const [showSql, setShowSql] = useState(false);
  return (
    <div
      data-slot="data-structure-diff"
      className="@container flex flex-col gap-3 border-b p-3"
    >
      <div className="hidden grid-cols-2 gap-3 px-3 text-xs font-medium text-muted-foreground @min-[640px]:grid">
        <p>Before</p>
        <p>After</p>
      </div>
      <ColumnDiffRows structure={structure} />
      {[
        ...(structure.tableDescription
          ? [
              {
                label: "Description",
                empty: "No description",
                ...structure.tableDescription,
              },
            ]
          : []),
        ...(structure.edits ?? []).filter(
          (edit) => edit.label !== "Column name" && edit.column === undefined,
        ),
      ].map((edit, index) => (
        <dl
          key={`${index}:${edit.label}`}
          className="grid min-w-0 grid-cols-1 gap-2 @min-[640px]:grid-cols-2"
        >
          <dt className="col-span-full text-xs text-muted-foreground">
            {edit.label}
          </dt>
          <StructureEditValue edit={edit} side="before" />
          <StructureEditValue edit={edit} side="after" />
        </dl>
      ))}
      <Button
        variant="ghost"
        size="xs"
        className="self-start"
        onClick={() => setShowSql(!showSql)}
      >
        {showSql ? "Hide SQL" : "Show SQL"}
      </Button>
      {showSql && (
        <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
          {structure.sql}
        </pre>
      )}
    </div>
  );
}
