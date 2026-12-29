import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  LinkIcon,
  MessageCircleIcon,
  PencilIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { TableScreenGridProps } from "../../screens/structured-data/table-screen";
import { valueText } from "./data-grid";
import type {
  DataCellPosition,
  DataColumn,
  DataRow,
  DataValue,
} from "./structured-data-types";

/** Keep large integers as strings. PostgreSQL still checks range and constraints. */
export function invalidInteger(column: DataColumn, value: string) {
  return (
    column.kind === "number" &&
    /^(smallint|integer|bigint|int[248]?)$/i.test(column.type) &&
    !/^[+-]?\d+$/.test(value.trim())
  );
}

function rowLabel(row: DataRow, columns: DataColumn[], position: number) {
  const keys = columns
    .filter((c) => c.primaryKey)
    .map((c) => row.values[c.name]);
  return keys.length && keys.every((key) => key != null)
    ? keys.map((key) => valueText(key ?? null)).join(", ")
    : String(position + 1);
}

/** The input can be below the keyboard or behind either pinned column. Only
 * scroll this grid. Other panes may have their own active cell and scroll. */
function revealCell(scroll: HTMLElement, cell: HTMLElement) {
  const area = scroll.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const head = scroll.querySelector("thead");
  const top = area.top + (head?.offsetHeight ?? 0) + 3;
  const bottom = area.bottom - 3;
  const left =
    area.left +
    (head?.querySelector<HTMLElement>("th.left-0")?.offsetWidth ?? 0);
  const right =
    area.right -
    (head?.querySelector<HTMLElement>("th.right-0")?.offsetWidth ?? 0);
  if (box.top < top) scroll.scrollTop -= Math.ceil(top - box.top);
  else if (box.bottom > bottom)
    scroll.scrollTop += Math.ceil(box.bottom - bottom);
  if (box.left < left || box.width > right - left)
    scroll.scrollLeft += Math.floor(box.left - left);
  else if (box.right > right) scroll.scrollLeft += Math.ceil(box.right - right);
}

export function useTouchCells(
  grid: TableScreenGridProps | undefined,
  columns: DataColumn[],
  rows: DataRow[] | undefined,
  editable: boolean,
) {
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [invalid, setInvalid] = useState<DataCellPosition>();
  const editing = grid?.editingCell;
  const cell = editing ?? grid?.activeCell;
  const index =
    cell && rows ? rows.findIndex((row) => row.key === cell.rowKey) : -1;
  const row = rows?.[index];
  const column = cell && columns.find((c) => c.name === cell.column);
  const failed = !!editing && invalid === editing;
  useLayoutEffect(() => {
    if (!cell || !row || !column) return;
    const scroll = root.current?.querySelector<HTMLElement>(
      '[data-slot="data-grid"]',
    );
    const current = scroll?.querySelector<HTMLElement>(
      '[data-slot="data-cell"][data-active]',
    );
    if (!scroll || !current) return;
    const reveal = () => revealCell(scroll, current);
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(reveal);
    resize.observe(scroll);
    return () => resize.disconnect();
  }, [cell, !!row, !!column, failed]);
  if (!grid || !row || !column || !cell) return { root };
  const label = rowLabel(row, columns, index);
  const canWrite = editable && (grid.canEditRow?.(row.key) ?? true);
  const value = row.values[column.name] ?? null;
  const original = row.originalValues?.[column.name];
  const pending = !!grid.rowAction;
  const commit = (position: DataCellPosition, next: DataValue) => {
    if (!editing || !canWrite || pending) return;
    if (typeof next === "string" && invalidInteger(column, next)) {
      setInvalid(editing);
      input.current?.focus({ preventScroll: true });
      return;
    }
    setInvalid(undefined);
    grid.onEditCommit?.(position, next);
  };
  const tools = (
    <div data-slot="cell-tools" className="ml-auto flex shrink-0 items-center">
      {editing ? (
        <>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={grid.onEditCancel}
          >
            Cancel
          </Button>
          {(column.kind === "text" || column.kind === "number") && (
            <Button
              size="sm"
              disabled={pending || !canWrite}
              onClick={() => {
                if (input.current) commit(editing, input.current.value);
              }}
            >
              <CheckIcon />
              Save
            </Button>
          )}
        </>
      ) : (
        <>
          {canWrite &&
          grid.onEditStart &&
          (value === null || typeof value !== "object") ? (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => grid.onEditStart?.(cell)}
            >
              <PencilIcon />
              Edit
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon" variant="ghost" aria-label="Cell actions" />
              }
            >
              <EllipsisVerticalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-67">
              <div className="flex flex-col gap-1 border-b p-3 text-xs wrap-anywhere text-muted-foreground">
                {column.name} · Row {label}
                <strong className="max-h-24 overflow-auto text-base font-medium whitespace-pre-wrap text-foreground">
                  {valueText(value)}
                </strong>
                {original !== undefined && (
                  <span>Original · {valueText(original)}</span>
                )}
              </div>
              {grid.onCopyCell && (
                <DropdownMenuItem onClick={() => grid.onCopyCell?.(cell)}>
                  <CopyIcon />
                  Copy cell
                </DropdownMenuItem>
              )}
              {grid.onCopyRowLink && (
                <DropdownMenuItem onClick={() => grid.onCopyRowLink?.(row.key)}>
                  <LinkIcon />
                  Copy row link
                </DropdownMenuItem>
              )}
              {row.canAnchor !== false && grid.onCommentOnRow && (
                <DropdownMenuItem
                  onClick={() => grid.onCommentOnRow?.(row.key)}
                >
                  <MessageCircleIcon />
                  Comment on row
                </DropdownMenuItem>
              )}
              {canWrite && column.nullable && grid.onSetNull && (
                <DropdownMenuItem
                  disabled={pending}
                  onClick={() => grid.onSetNull?.(cell)}
                >
                  Set NULL
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  );
  return {
    root,
    tools,
    editor: {
      input,
      errorId: failed ? errorId : undefined,
      onChange: () => setInvalid(undefined),
    },
    commit,
    message: failed && (
      <div
        id={errorId}
        role="alert"
        className="flex shrink-0 items-center gap-2 border-t px-4 py-2.5 text-sm wrap-anywhere text-destructive"
      >
        <CircleAlertIcon className="size-4 shrink-0" />
        {column.name} · Row {label} · Enter a whole number.
      </div>
    ),
  };
}
