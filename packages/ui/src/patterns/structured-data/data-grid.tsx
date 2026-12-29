import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  KeyRoundIcon,
  LinkIcon,
  MessageCircleIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  CellEditor,
  type CellEditorProps,
  prettyJson,
  type ReferenceOption,
  type ReferenceSearch,
} from "./cell-editor";
import { WorkSystemReferenceChip } from "./reference-chip";
import { DisabledHint, disabledEditHint } from "./structured-data-parts";
import type {
  DataCellPosition,
  DataColumn,
  DataRow,
  DataSort,
  DataValue,
  WorkSystemReference,
} from "./structured-data-types";

/**
 * enabled: cells edit on double-click and Enter.
 * blocked: the table can't be edited now. The screen explains why (08 DE-13, DV-16).
 * no-primary-key: rows of a table without a primary key can't be edited (08 DE-03).
 */
export type DataGridEditState = "enabled" | "blocked" | "no-primary-key";

/** The reason a row the server can't identify can't be edited (08 DE-03). */
export const unidentifiableRowHint =
  "This row can't be identified for this change.";

/**
 * enabled: a checkbox first in each row. disabled: the local runtime is disconnected (08 DV-16).
 * hidden: editing is blocked by Require review or membership.
 */
export type DataGridSelection = "enabled" | "disabled" | "hidden";

export type DataGridRowAction =
  | { kind: "preparing" | "saving"; cell: DataCellPosition }
  | { kind: "deleting"; rowKeys: readonly string[] };

export type DataGridProps = {
  touch?: boolean;
  touchInput?: CellEditorProps["touchInput"];
  /** Visible columns in their order. */
  columns: DataColumn[];
  rows: DataRow[];
  selection: DataGridSelection;
  selectedRowKeys?: readonly string[];
  onSelectedRowKeysChange?: (keys: string[]) => void;
  sort?: DataSort;
  /** A column header click: ascending, then descending (08 DQ-02). */
  onSortChange?: (sort: DataSort) => void;
  columnWidths?: Readonly<Record<string, number>>;
  onColumnWidthChange?: (column: string, width: number) => void;
  /** The selected cell. Arrow keys move it. */
  activeCell?: DataCellPosition;
  onActiveCellChange?: (cell: DataCellPosition) => void;
  editState: DataGridEditState;
  editingCell?: DataCellPosition;
  rowAction?: DataGridRowAction;
  /** Double-click or Enter on a cell. */
  canEditRow?: (key: string) => boolean;
  /**
   * Why a row canEditRow refuses can't be edited, shown when editing starts
   * and on its checkbox (08 DE-03). Rows without a reason stay silent.
   */
  rowEditHint?: (key: string) => string | undefined;
  onEditStart?: (cell: DataCellPosition) => void;
  onEditCommit?: (cell: DataCellPosition, value: DataValue) => void;
  onEditCancel?: () => void;
  /** Double-click or Enter while editState is blocked. */
  onBlockedEdit?: () => void;
  /** Rows a foreign key cell can pick. */
  referenceOptions?: (column: DataColumn) => ReferenceOption[];
  /** Look up a foreign key cell's rows by the typed search (08 DE-02). */
  referenceSearch?: (column: DataColumn) => ReferenceSearch | undefined;
  /** The row of the address that opened the table (08 DQ-09). */
  highlightedRowKey?: string;
  /** Incremented to re-scroll the highlighted row into view (08 DC-08). */
  highlightNonce?: number;
  onOpenRowThreads?: (rowKey: string) => void;
  onOpenReference?: (
    reference: WorkSystemReference,
    cell: DataCellPosition,
  ) => void;
  /** A foreign key value opens the referenced row (08 DQ-10). */
  onOpenForeignKey?: (column: DataColumn, value: DataValue) => void;
  cellLink?: (cell: DataCellPosition) => (() => void) | undefined;
  /** ⌘C on the selected cell. */
  onCopyCell?: (cell: DataCellPosition) => void;
  onCopyRowLink?: (rowKey: string) => void;
  /** Comment on row: opens the table channel in a Drawer pinned to the row (08 DC-08). Tables with a primary key only. */
  onCommentOnRow?: (rowKey: string) => void;
  onSetNull?: (cell: DataCellPosition) => void;
  /** ⌘I. */
  onInsertRow?: () => void;
  /** ⌘⌫ with selected rows. */
  onDeleteRows?: () => void;
  /** The next 100 rows are loading. */
  loadingMore?: boolean;
  /** Scrolling near the end asks for the next 100 rows. */
  onLoadMore?: () => void;
  /** Shown below the header when there are no rows, such as No rows. */
  empty?: ReactNode;
  /** The row thread counts at the row ends. SQL results have none. */
  showRowThreads?: boolean;
};

const arrowMoves: Record<string, [row: number, column: number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

function sameCell(left: DataCellPosition | undefined, right: DataCellPosition) {
  return left?.rowKey === right.rowKey && left.column === right.column;
}

/** The full text of a value, for the Space popover and the original value Tooltip. */
export function valueText(value: DataValue) {
  if (value === null) return "NULL";
  if (typeof value === "object") {
    if (value.reference.access === "restricted") return "Restricted";
    if (value.reference.access === "deleted") return "Deleted";
    return value.reference.label;
  }
  return String(value);
}

function rowTone(row: DataRow, selected: boolean, highlighted: boolean) {
  if (row.branchStatus === "added") return "bg-success-surface";
  if (row.branchStatus === "deleted")
    return "bg-destructive-surface line-through";
  if (selected || highlighted) return "bg-muted";
  return "bg-background group-hover/row:bg-muted";
}

/**
 * The Data view of a table (08 Table 탭의 표). Cells are one line and 32px tall.
 * Rows a data branch added are green, deleted rows red with a strikethrough, and
 * changed cells amber with the original value in a Tooltip (08 DV-06).
 */
export function DataGrid(props: DataGridProps) {
  const {
    columns,
    rows,
    selection,
    selectedRowKeys = [],
    onSelectedRowKeysChange,
    sort,
    onSortChange,
    activeCell,
    onActiveCellChange,
    editState,
    editingCell,
    rowAction,
    canEditRow,
    rowEditHint,
    onEditStart,
    onEditCancel,
    onBlockedEdit,
    onCopyCell,
    onCopyRowLink,
    onCommentOnRow,
    onSetNull,
    onInsertRow,
    onDeleteRows,
    loadingMore = false,
    onLoadMore,
    empty,
    showRowThreads = true,
  } = props;
  const grid = useRef<HTMLTableElement>(null);
  const [expandedCell, setExpandedCell] = useState<DataCellPosition>();
  const [hint, setHint] = useState<{ cell: DataCellPosition; text: string }>();
  const [menuCell, setMenuCell] = useState<DataCellPosition>();

  useEffect(() => {
    if (hint === undefined) return;
    const timeout = setTimeout(() => setHint(undefined), 2000);
    return () => clearTimeout(timeout);
  }, [hint]);

  const startEdit = (cell: DataCellPosition) => {
    if (canEditRow && !canEditRow(cell.rowKey)) {
      const text = rowEditHint?.(cell.rowKey);
      if (text) setHint({ cell, text });
      return;
    }
    if (editState === "enabled") onEditStart?.(cell);
    else if (editState === "no-primary-key")
      setHint({ cell, text: unidentifiableRowHint });
    else onBlockedEdit?.();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (
      props.touch &&
      (event.nativeEvent.isComposing ||
        event.nativeEvent.keyCode === 229 ||
        (event.target !== event.currentTarget && !editingCell))
    )
      return;
    if (event.key === "Escape" && rowAction?.kind === "preparing") {
      event.preventDefault();
      event.stopPropagation();
      onEditCancel?.();
      return;
    }
    if (editingCell !== undefined) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key === "i") {
      event.preventDefault();
      onInsertRow?.();
      return;
    }
    if (command && event.key === "Backspace" && selectedRowKeys.length > 0) {
      event.preventDefault();
      onDeleteRows?.();
      return;
    }
    if (activeCell === undefined) {
      if (
        event.key in arrowMoves &&
        rows[0] &&
        columns[0] &&
        onActiveCellChange
      ) {
        event.preventDefault();
        onActiveCellChange({ rowKey: rows[0].key, column: columns[0].name });
      }
      return;
    }
    if (command && event.key === "c") {
      onCopyCell?.(activeCell);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      startEdit(activeCell);
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      setExpandedCell(activeCell);
      return;
    }
    const move = arrowMoves[event.key];
    if (move === undefined) return;
    event.preventDefault();
    const rowIndex = rows.findIndex((row) => row.key === activeCell.rowKey);
    const columnIndex = columns.findIndex(
      (column) => column.name === activeCell.column,
    );
    const nextRow =
      rows[Math.min(Math.max(rowIndex + move[0], 0), rows.length - 1)];
    const nextColumn =
      columns[Math.min(Math.max(columnIndex + move[1], 0), columns.length - 1)];
    if (nextRow !== undefined && nextColumn !== undefined) {
      const position = { rowKey: nextRow.key, column: nextColumn.name };
      onActiveCellChange?.(position);
      grid.current
        ?.querySelector<HTMLElement>(
          `[data-slot="data-cell"][data-row="${CSS.escape(position.rowKey)}"][data-column="${CSS.escape(position.column)}"]`,
        )
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const cellElement =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-slot=data-cell]")
        : null;
    if (!onCopyCell && !onCopyRowLink && !onCommentOnRow && !onSetNull) {
      event.preventDefault();
      return;
    }
    const rowKey = cellElement?.dataset.row;
    const column = cellElement?.dataset.column;
    if (rowKey === undefined || column === undefined) {
      setMenuCell(undefined);
      return;
    }
    setMenuCell({ rowKey, column });
    onActiveCellChange?.({ rowKey, column });
  };

  const menuColumn = columns.find((column) => column.name === menuCell?.column);
  const menuRow = rows.find((row) => row.key === menuCell?.rowKey);
  const selectableRows = canEditRow
    ? rows.filter((row) => canEditRow(row.key))
    : rows;
  const allSelected =
    selectableRows.length > 0 &&
    selectableRows.every((row) => selectedRowKeys.includes(row.key));
  const someSelected = !allSelected && selectedRowKeys.length > 0;
  const headerCheckbox = (
    <Checkbox
      aria-label="Select all rows"
      checked={allSelected}
      indeterminate={someSelected}
      disabled={
        selection === "disabled" ||
        selectableRows.length === 0 ||
        rowAction?.kind === "deleting"
      }
      onCheckedChange={(checked) =>
        onSelectedRowKeysChange?.(
          checked ? selectableRows.map((row) => row.key) : [],
        )
      }
    />
  );
  const runtimeHint = disabledEditHint("runtime-disconnected");

  return (
    <ContextMenu>
      <ContextMenuTrigger
        data-slot="data-grid"
        className="relative min-h-0 flex-1 overflow-auto"
        onContextMenu={onContextMenu}
        onScroll={(event) => {
          const element = event.currentTarget;
          const nearEnd =
            element.scrollTop + element.clientHeight >=
            element.scrollHeight - 160;
          if (nearEnd && !loadingMore) onLoadMore?.();
        }}
      >
        <table
          ref={grid}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the table takes focus so arrow keys move the selected cell (08 Table 탭의 단축키).
          tabIndex={0}
          aria-rowcount={rows.length}
          className="min-w-full border-separate border-spacing-0 text-sm outline-hidden"
          onKeyDown={onKeyDown}
        >
          <thead>
            <tr>
              {selection !== "hidden" && (
                <th className="sticky top-0 left-0 z-20 h-8 w-10 border-r border-b bg-background px-3">
                  {selection === "disabled" && runtimeHint !== undefined ? (
                    <DisabledHint hint={runtimeHint}>
                      {headerCheckbox}
                    </DisabledHint>
                  ) : (
                    headerCheckbox
                  )}
                </th>
              )}
              {columns.map((column) => (
                <ColumnHeader
                  key={column.name}
                  column={column}
                  sort={
                    sort?.column === column.name ? sort.direction : undefined
                  }
                  width={props.columnWidths?.[column.name]}
                  onWidthChange={props.onColumnWidthChange}
                  onSort={
                    onSortChange &&
                    (() =>
                      onSortChange({
                        column: column.name,
                        direction:
                          sort?.column === column.name &&
                          sort.direction === "asc"
                            ? "desc"
                            : "asc",
                      }))
                  }
                />
              ))}
              <th className="sticky top-0 z-10 w-full border-b bg-background" />
              {showRowThreads && (
                <th className="sticky top-0 right-0 z-20 h-8 border-b bg-background">
                  <span className="sr-only">Comments</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <GridRow
                key={row.key}
                {...props}
                row={row}
                selected={selectedRowKeys.includes(row.key)}
                expandedCell={expandedCell}
                hint={hint}
                onStartEdit={startEdit}
                onCloseExpanded={() => setExpandedCell(undefined)}
              />
            ))}
            {loadingMore && (
              <tr>
                <td colSpan={columns.length + 3} className="h-8 border-b px-2">
                  <Skeleton className="h-4 w-40" />
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {rows.length === 0 && empty}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        {onCopyCell && (
          <ContextMenuItem
            onClick={() => menuCell !== undefined && onCopyCell(menuCell)}
          >
            <CopyIcon aria-hidden />
            Copy
            <ContextMenuShortcut>⌘C</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        {menuRow !== undefined &&
          (onCopyRowLink !== undefined ||
            columns.some((column) => column.primaryKey)) && (
            <ContextMenuItem
              disabled={!onCopyRowLink}
              onClick={() =>
                menuCell !== undefined && onCopyRowLink?.(menuCell.rowKey)
              }
            >
              <LinkIcon aria-hidden />
              Copy link to row
            </ContextMenuItem>
          )}
        {onCommentOnRow !== undefined &&
          menuRow !== undefined &&
          (menuRow.canAnchor ??
            columns.some((column) => column.primaryKey)) && (
            <ContextMenuItem
              onClick={() =>
                menuCell !== undefined && onCommentOnRow(menuCell.rowKey)
              }
            >
              <MessageCircleIcon aria-hidden />
              Comment on row
            </ContextMenuItem>
          )}
        {editState === "enabled" &&
          menuColumn?.nullable === true &&
          menuCell !== undefined &&
          (!canEditRow || canEditRow(menuCell.rowKey)) && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => onSetNull?.(menuCell)}>
                Set to NULL
              </ContextMenuItem>
            </>
          )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ColumnHeader({
  column,
  sort,
  onSort,
  width,
  onWidthChange,
}: {
  column: DataColumn;
  sort: DataSort["direction"] | undefined;
  onSort?: () => void;
  width?: number;
  onWidthChange?: (column: string, width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number }>(null);
  const header = useRef<HTMLTableCellElement>(null);
  const Header = onSort ? "button" : "span";
  const resize = (event: PointerEvent<HTMLButtonElement>) => {
    if (!header.current || event.button !== 0) return;
    drag.current = { x: event.clientX, width: header.current.offsetWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  return (
    <th
      ref={header}
      style={
        width === undefined
          ? undefined
          : { width, minWidth: width, maxWidth: width }
      }
      aria-sort={
        sort === "asc"
          ? "ascending"
          : sort === "desc"
            ? "descending"
            : undefined
      }
      className="sticky top-0 z-10 h-8 border-r border-b bg-background p-0 text-left font-medium whitespace-nowrap"
    >
      <Header
        type={onSort ? "button" : undefined}
        className={cn(
          "flex h-8 w-full items-center gap-1.5 overflow-hidden px-2 outline-hidden",
          onSort &&
            "hover:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-ring",
          column.kind === "number" && "justify-end",
        )}
        onClick={onSort}
      >
        {column.primaryKey && (
          <KeyRoundIcon
            aria-label="Primary key"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
        {column.references !== undefined && (
          <LinkIcon
            aria-label="Foreign key"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
        <span className="truncate" title={column.name}>
          {column.name}
        </span>
        <span className="text-xs font-normal text-muted-foreground">
          {column.type}
        </span>
        {sort === "asc" && <ArrowUpIcon className="size-3 shrink-0" />}
        {sort === "desc" && <ArrowDownIcon className="size-3 shrink-0" />}
      </Header>
      {onWidthChange && (
        <button
          type="button"
          aria-label={`Resize ${column.name}`}
          className="absolute inset-y-0 end-0 z-10 w-1 cursor-col-resize touch-none hover:bg-ring focus-visible:bg-ring"
          onPointerDown={resize}
          onPointerMove={(event) => {
            if (drag.current)
              onWidthChange(
                column.name,
                Math.max(
                  48,
                  Math.round(
                    drag.current.width + event.clientX - drag.current.x,
                  ),
                ),
              );
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onKeyDown={(event) => {
            if (
              !header.current ||
              !["ArrowLeft", "ArrowRight"].includes(event.key)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            onWidthChange(
              column.name,
              Math.max(
                48,
                header.current.offsetWidth +
                  (event.key === "ArrowLeft" ? -8 : 8),
              ),
            );
          }}
          onDoubleClick={() => {
            const table = header.current?.closest("table");
            const cells = table?.querySelectorAll<HTMLElement>(
              `[data-column="${CSS.escape(column.name)}"] > :first-child`,
            );
            const contents = Array.from(
              cells ?? [],
              (cell) => cell.firstElementChild?.scrollWidth ?? cell.scrollWidth,
            );
            const labels = Array.from(
              header.current?.querySelectorAll("span") ?? [],
              (label) => label.scrollWidth,
            );
            onWidthChange(
              column.name,
              Math.max(
                48,
                ...contents.map((n) => n + 16),
                labels.reduce((sum, n) => sum + n, 40),
              ),
            );
          }}
        />
      )}
    </th>
  );
}

type GridRowProps = DataGridProps & {
  row: DataRow;
  selected: boolean;
  expandedCell: DataCellPosition | undefined;
  hint: { cell: DataCellPosition; text: string } | undefined;
  onStartEdit: (cell: DataCellPosition) => void;
  onCloseExpanded: () => void;
};

function GridRow({
  touch,
  touchInput,
  row,
  selected,
  expandedCell,
  hint,
  onStartEdit,
  onCloseExpanded,
  columns,
  selection,
  selectedRowKeys = [],
  onSelectedRowKeysChange,
  activeCell,
  onActiveCellChange,
  columnWidths,
  onSortChange,
  editingCell,
  rowAction,
  onEditCommit,
  onEditCancel,
  referenceOptions,
  referenceSearch,
  highlightedRowKey,
  highlightNonce,
  onOpenRowThreads,
  onOpenReference,
  onOpenForeignKey,
  cellLink,
  showRowThreads = true,
  canEditRow,
  rowEditHint,
}: GridRowProps) {
  const rowRef = useRef<HTMLTableRowElement>(null);
  const highlighted = row.key === highlightedRowKey;
  const tone = rowTone(row, selected, highlighted);
  const rowStatus =
    row.branchStatus ??
    (Object.keys(row.originalValues ?? {}).length ? "modified" : undefined);
  const rowEditable = !canEditRow || canEditRow(row.key);
  const rowHint = rowEditable ? undefined : rowEditHint?.(row.key);
  const deleting = rowAction?.kind === "deleting";
  const deletingRow = deleting && rowAction.rowKeys.includes(row.key);
  const checkbox = (
    <Checkbox
      aria-label={`Select row ${row.key}`}
      className="bg-background"
      checked={selected}
      disabled={selection === "disabled" || !rowEditable || deleting}
      onCheckedChange={(checked) =>
        onSelectedRowKeysChange?.(
          checked
            ? [...selectedRowKeys, row.key]
            : selectedRowKeys.filter((key) => key !== row.key),
        )
      }
    />
  );
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted, highlightNonce]);
  return (
    <tr
      ref={rowRef}
      data-slot="data-row"
      data-row-key={row.key}
      data-state={selected ? "selected" : undefined}
      data-highlighted={highlighted || undefined}
      data-branch-status={row.branchStatus}
      className="group/row"
    >
      {selection !== "hidden" && (
        <td
          className={cn(
            "sticky left-0 z-1 h-8 whitespace-nowrap border-r border-b px-3",
            tone,
          )}
        >
          <div className="flex items-center gap-1">
            {deletingRow ? (
              <Spinner aria-label="Deleting row" className="size-3.5" />
            ) : rowHint && selection === "enabled" ? (
              <DisabledHint hint={rowHint} side="right">
                {checkbox}
              </DisabledHint>
            ) : (
              checkbox
            )}
            {rowStatus && (
              <span
                role="img"
                className="text-xs text-muted-foreground"
                aria-label={
                  rowStatus === "added"
                    ? "Added"
                    : rowStatus === "deleted"
                      ? "Deleted"
                      : "Modified"
                }
              >
                {rowStatus === "added"
                  ? "+"
                  : rowStatus === "deleted"
                    ? "−"
                    : "~"}
              </span>
            )}
          </div>
        </td>
      )}
      {columns.map((column) => {
        const cell = { rowKey: row.key, column: column.name };
        const value = row.values[column.name] ?? null;
        const original = row.originalValues?.[column.name];
        const changed = original !== undefined;
        const editing = sameCell(editingCell, cell);
        const progress =
          rowAction &&
          rowAction.kind !== "deleting" &&
          sameCell(rowAction.cell, cell)
            ? rowAction.kind
            : undefined;
        const linked = cellLink?.(cell);
        const content = (
          <CellContent
            column={column}
            value={value}
            onOpenReference={(reference) => onOpenReference?.(reference, cell)}
            openLink={
              linked ??
              (column.references !== undefined
                ? () => onOpenForeignKey?.(column, value)
                : undefined)
            }
            linked={!!linked}
          />
        );
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the focused table.
          <td
            key={column.name}
            data-slot="data-cell"
            data-row={row.key}
            data-column={column.name}
            title={
              onSortChange === undefined &&
              !editing &&
              typeof value !== "object"
                ? String(value)
                : undefined
            }
            style={
              columnWidths?.[column.name] === undefined
                ? undefined
                : {
                    maxWidth: columnWidths[column.name],
                    width: columnWidths[column.name],
                  }
            }
            data-active={sameCell(activeCell, cell) || undefined}
            data-row-action={progress}
            className={cn(
              "relative h-8 scroll-mt-8 scroll-me-10 border-r border-b p-0",
              selection !== "hidden" && "scroll-ms-10",
              tone,
              changed && "bg-badge-amber group-hover/row:bg-badge-amber",
              sameCell(activeCell, cell) &&
                !editing &&
                "inset-ring-2 inset-ring-ring",
            )}
            onClick={(event) => {
              if (touch) {
                if (editingCell || rowAction) return;
                event.currentTarget
                  .closest("table")
                  ?.focus({ preventScroll: true });
              }
              onActiveCellChange?.(cell);
            }}
            onDoubleClick={() => onStartEdit(cell)}
          >
            {editing ? (
              <div inert={progress === "saving"}>
                <CellEditor
                  touchInput={touchInput}
                  column={column}
                  value={value}
                  referenceOptions={referenceOptions?.(column)}
                  referenceSearch={referenceSearch?.(column)}
                  onCommit={(next) => onEditCommit?.(cell, next)}
                  onCancel={() => onEditCancel?.()}
                />
              </div>
            ) : changed ? (
              <Tooltip>
                <TooltipTrigger render={<div />}>{content}</TooltipTrigger>
                <TooltipContent>Original: {valueText(original)}</TooltipContent>
              </Tooltip>
            ) : (
              content
            )}
            {progress && (
              <span
                className={cn(
                  "pointer-events-none absolute inset-y-0 right-0 flex items-center px-2",
                  tone,
                )}
              >
                <Spinner
                  aria-label={
                    progress === "preparing"
                      ? "Preparing cell edit"
                      : "Saving cell"
                  }
                  className="size-3.5"
                />
              </span>
            )}
            {sameCell(expandedCell, cell) && (
              <Popover
                open
                onOpenChange={(open) => {
                  if (!open) onCloseExpanded();
                }}
              >
                <PopoverTrigger
                  render={
                    <span aria-hidden="true" className="absolute inset-0" />
                  }
                />
                <PopoverContent
                  align="start"
                  className="max-h-80 w-96 overflow-auto"
                >
                  <pre className="font-mono text-xs break-words whitespace-pre-wrap">
                    {column.kind === "json" && typeof value === "string"
                      ? prettyJson(value)
                      : valueText(value)}
                  </pre>
                </PopoverContent>
              </Popover>
            )}
            {hint && sameCell(hint.cell, cell) && (
              <Tooltip open>
                <TooltipTrigger
                  render={
                    <span aria-hidden="true" className="absolute inset-0" />
                  }
                />
                <TooltipContent>{hint.text}</TooltipContent>
              </Tooltip>
            )}
          </td>
        );
      })}
      <td aria-hidden="true" className={cn("border-b", tone)} />
      {showRowThreads && (
        <td className={cn("sticky right-0 z-1 h-8 border-b px-1", tone)}>
          {row.canAnchor !== false && (
            <Button
              variant="ghost"
              size="xs"
              aria-label={`${row.threadCount} threads on this row`}
              className={cn(
                "text-muted-foreground no-underline",
                row.threadCount === 0 &&
                  "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
              )}
              onClick={() => onOpenRowThreads?.(row.key)}
            >
              <MessageCircleIcon />
              {row.threadCount > 0 && row.threadCount}
            </Button>
          )}
        </td>
      )}
    </tr>
  );
}

function CellContent({
  column,
  value,
  onOpenReference,
  openLink,
  linked,
}: {
  column: DataColumn;
  value: DataValue;
  onOpenReference: (reference: WorkSystemReference) => void;
  openLink?: () => void;
  linked: boolean;
}) {
  let inner: ReactNode;
  if (value === null) {
    inner = <span className="text-muted-foreground">NULL</span>;
  } else if (typeof value === "object") {
    inner = (
      <WorkSystemReferenceChip
        reference={value.reference}
        onOpen={() => onOpenReference(value.reference)}
      />
    );
  } else if (openLink) {
    inner = (
      <button
        type="button"
        role={linked ? "link" : undefined}
        className={cn(
          "truncate underline-offset-4 outline-hidden hover:underline focus-visible:underline",
          linked && "underline",
        )}
        onClick={(event) => {
          event.stopPropagation();
          openLink();
        }}
      >
        {String(value)}
      </button>
    );
  } else {
    inner = <span className="truncate">{String(value)}</span>;
  }
  return (
    <div
      className={cn(
        "flex h-8 max-w-80 min-w-0 items-center px-2 whitespace-nowrap",
        column.kind === "number" && "justify-end tabular-nums",
        column.kind === "json" && "font-mono text-xs",
      )}
    >
      {inner}
    </div>
  );
}
