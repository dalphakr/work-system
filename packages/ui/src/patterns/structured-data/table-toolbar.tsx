import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import { Input } from "@work-system/ui/components/ui/input";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  BoxIcon,
  Columns3Icon,
  GripVerticalIcon,
  ListFilterIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import {
  DisabledHint,
  EDIT_UNAVAILABLE_HINT,
  formatCount,
  pluralize,
} from "./structured-data-parts";
import type {
  DataColumn,
  DataFilter,
  DataFilterOperator,
} from "./structured-data-types";

/**
 * enabled: Insert row and Delete rows work. disabled: the local runtime is disconnected (08 DV-16).
 * hidden: editing is blocked by Require review, membership, or a read-only table.
 */
export type TableEditControls = "enabled" | "disabled" | "hidden";

/**
 * The rows linked to one Entity key, opened by Show all of the Entity detail
 * (08 EN-05). The condition is kept apart from the filters.
 */
export type TableLinkedEntity = {
  entityDisplayName: string;
  /** The key's label value, or the key values joined by `, ` (`Ada`, `west, 7`). */
  keyLabel: string;
  /** Opens the table without the condition. */
  onClear?: () => void;
};

export type TableToolbarProps = {
  /** All columns of the table in display order, hidden ones included. */
  columns: DataColumn[];
  hiddenColumns: readonly string[];
  onColumnsChange?: (order: string[], hidden: string[]) => void;
  filters: DataFilter[];
  onFiltersChange?: (filters: DataFilter[]) => void;
  linkedEntity?: TableLinkedEntity;
  /** Rows that match the filters. Undefined while loading. */
  rowCount?: number;
  /** Over a million rows the count is an estimate with `~` (08 DQ-02). */
  rowCountEstimated?: boolean;
  rowCountLowerBound?: boolean;
  selectedCount: number;
  deletingRows?: boolean;
  controls: TableEditControls;
  onInsertRow?: () => void;
  onDeleteRows?: () => void;
  onCopyRows?: () => void;
};

/** The tool row above the Data view (08 Table 탭의 도구 줄). */
export function TableToolbar({
  columns,
  hiddenColumns,
  onColumnsChange,
  filters,
  onFiltersChange,
  linkedEntity,
  rowCount,
  rowCountEstimated = false,
  rowCountLowerBound = false,
  selectedCount,
  deletingRows = false,
  controls,
  onInsertRow,
  onDeleteRows,
  onCopyRows,
}: TableToolbarProps) {
  if (selectedCount > 0) {
    return (
      <div
        data-slot="table-toolbar"
        className="flex h-11 shrink-0 items-center gap-2 px-4"
      >
        <span className="text-sm font-medium">
          {formatCount(selectedCount)} selected
        </span>
        {controls === "enabled" && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={deletingRows}
                  onClick={onDeleteRows}
                />
              }
            >
              {deletingRows && <Spinner aria-hidden />}
              {deletingRows ? "Deleting rows…" : "Delete rows"}
            </TooltipTrigger>
            <TooltipContent side="bottom">
              Delete rows
              <Kbd>⌘⌫</Kbd>
            </TooltipContent>
          </Tooltip>
        )}
        <Button variant="outline" size="sm" onClick={onCopyRows}>
          Copy
        </Button>
      </div>
    );
  }

  return (
    <div
      data-slot="table-toolbar"
      className="flex h-11 shrink-0 items-center gap-1 px-4"
    >
      <FilterPopover
        columns={columns}
        filters={filters}
        onFiltersChange={onFiltersChange}
      />
      <ColumnsPopover
        columns={columns}
        hiddenColumns={hiddenColumns}
        onColumnsChange={onColumnsChange}
      />
      {linkedEntity && <LinkedEntityChip {...linkedEntity} />}
      <span className="flex-1" />
      {rowCount !== undefined && (
        <span className="shrink-0 px-2 text-sm text-muted-foreground">
          {rowCountLowerBound
            ? `${formatCount(rowCount)}+ rows`
            : `${rowCountEstimated ? "~" : ""}${pluralize(rowCount, "row", "rows")}`}
        </span>
      )}
      {controls === "disabled" && (
        <Tooltip>
          <TooltipTrigger render={<Badge variant="secondary" />}>
            Read only
          </TooltipTrigger>
          <TooltipContent>{EDIT_UNAVAILABLE_HINT}</TooltipContent>
        </Tooltip>
      )}
      {controls === "enabled" && (
        <Tooltip>
          <TooltipTrigger
            render={<Button size="sm" className="ml-1" onClick={onInsertRow} />}
          >
            <PlusIcon />
            Insert row
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Insert row
            <Kbd>⌘I</Kbd>
          </TooltipContent>
        </Tooltip>
      )}
      {controls === "disabled" && (
        <DisabledHint hint={EDIT_UNAVAILABLE_HINT}>
          <Button size="sm" className="ml-1" disabled>
            <PlusIcon />
            Insert row
          </Button>
        </DisabledHint>
      )}
    </div>
  );
}

const operators: DataFilterOperator[] = [
  "=",
  "≠",
  ">",
  "<",
  "contains",
  "is null",
  "is not null",
];

function FilterPopover({
  columns,
  filters,
  onFiltersChange,
}: Pick<TableToolbarProps, "columns" | "filters" | "onFiltersChange">) {
  const columnItems = columns.map((column) => ({
    value: column.name,
    label: column.name,
  }));
  const operatorItems = operators.map((operator) => ({
    value: operator,
    label: operator,
  }));
  const update = (id: string, change: Partial<DataFilter>) =>
    onFiltersChange?.(
      filters.map((filter) =>
        filter.id === id ? { ...filter, ...change } : filter,
      ),
    );
  const firstColumn = columns[0]?.name ?? "";

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <ListFilterIcon />
        Filter
        {filters.length > 0 && (
          <Badge variant="secondary" className="ml-0.5">
            {filters.length}
          </Badge>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="@container max-h-80 w-120 max-w-(--available-width) gap-2 overflow-auto p-2"
      >
        {filters.length === 0 && (
          <p className="px-1 py-1.5 text-sm text-muted-foreground">
            No filters
          </p>
        )}
        {filters.map((filter) => (
          <div
            key={filter.id}
            className="grid grid-cols-filter-fields items-center gap-2 @max-md:grid-cols-field-action"
          >
            <Select
              items={columnItems}
              value={filter.column}
              onValueChange={(column) => {
                if (typeof column === "string") update(filter.id, { column });
              }}
            >
              <SelectTrigger
                aria-label="Column"
                size="sm"
                className="w-full min-w-0"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {columnItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Select
              items={operatorItems}
              value={filter.operator}
              onValueChange={(value) => {
                const operator = operators.find(
                  (candidate) => candidate === value,
                );
                if (operator !== undefined) update(filter.id, { operator });
              }}
            >
              <SelectTrigger
                aria-label="Operator"
                size="sm"
                className="w-28 max-w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {operatorItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {filter.operator === "is null" ||
            filter.operator === "is not null" ? (
              <span />
            ) : (
              <Input
                aria-label="Value"
                placeholder="Value"
                value={filter.value}
                className="h-7 min-w-0"
                onChange={(event) =>
                  update(filter.id, { value: event.target.value })
                }
              />
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Remove filter"
              onClick={() =>
                onFiltersChange?.(
                  filters.filter((candidate) => candidate.id !== filter.id),
                )
              }
            >
              <XIcon />
            </Button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              onFiltersChange?.([
                ...filters,
                {
                  id: `filter-${Date.now()}`,
                  column: firstColumn,
                  operator: "=",
                  value: "",
                },
              ])
            }
          >
            <PlusIcon />
            Add filter
          </Button>
          {filters.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onFiltersChange?.([])}
            >
              Clear filters
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Hides and reorders columns. Rows are dragged by their handle (08 DQ-02). */
function ColumnsPopover({
  columns,
  hiddenColumns,
  onColumnsChange,
}: Pick<TableToolbarProps, "columns" | "hiddenColumns" | "onColumnsChange">) {
  const [draggedIndex, setDraggedIndex] = useState<number>();
  const order = columns.map((column) => column.name);

  const toggle = (name: string, visible: boolean) =>
    onColumnsChange?.(
      order,
      visible
        ? hiddenColumns.filter((hidden) => hidden !== name)
        : [...hiddenColumns, name],
    );
  const move = (from: number, targetIndex: number) => {
    if (from === targetIndex || targetIndex < 0 || targetIndex >= order.length)
      return;
    const next = [...order];
    const [moved] = next.splice(from, 1);
    if (moved === undefined) return;
    next.splice(targetIndex, 0, moved);
    onColumnsChange?.(next, [...hiddenColumns]);
    setDraggedIndex(undefined);
  };

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <Columns3Icon />
        Columns
        {hiddenColumns.length > 0 && (
          <Badge variant="secondary" className="ml-0.5">
            {columns.length - hiddenColumns.length}/{columns.length}
          </Badge>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-80 w-60 gap-0 overflow-auto p-1"
      >
        <ul aria-label="Columns">
          {columns.map((column, index) => (
            <li
              key={column.name}
              className={cn(
                "flex h-8 items-center gap-2 rounded-md px-1 hover:bg-muted",
                draggedIndex === index && "opacity-50",
              )}
              onDragStart={() => setDraggedIndex(index)}
              onDragEnd={() => setDraggedIndex(undefined)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (draggedIndex !== undefined) move(draggedIndex, index);
              }}
            >
              <Button
                draggable
                variant="ghost"
                size="icon-xs"
                className="shrink-0 cursor-grab text-muted-foreground"
                aria-label={`Move ${column.name}`}
                onKeyDown={(event) => {
                  if (
                    !event.altKey ||
                    !["ArrowUp", "ArrowDown"].includes(event.key)
                  )
                    return;
                  event.preventDefault();
                  move(index, index + (event.key === "ArrowUp" ? -1 : 1));
                }}
              >
                <GripVerticalIcon aria-hidden="true" />
              </Button>
              <Checkbox
                aria-label={`Show ${column.name}`}
                checked={!hiddenColumns.includes(column.name)}
                onCheckedChange={(checked) => toggle(column.name, checked)}
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                {column.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {column.type}
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The Entity key that limits the rows, with the button that removes it. */
function LinkedEntityChip({
  entityDisplayName,
  keyLabel,
  onClear,
}: TableLinkedEntity) {
  const label = `${entityDisplayName}: ${keyLabel}`;
  return (
    <span
      data-slot="table-linked-entity"
      className="ml-1 flex h-7 min-w-0 items-center gap-1.5 rounded-md bg-muted pr-0.5 pl-2 text-sm"
    >
      <BoxIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate" title={label}>
        {label}
      </span>
      {onClear && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Show all rows"
          onClick={onClear}
        >
          <XIcon />
        </Button>
      )}
    </span>
  );
}
