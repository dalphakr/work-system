import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  DataGrid,
  type DataGridEditState,
  type DataGridProps,
  type DataGridSelection,
} from "@work-system/ui/patterns/structured-data/data-grid";
import { editBlockMessage } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataColumn,
  DataEditBlock,
  DataFilter,
  DataRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  EditBlockedBar,
  LocalChangesBar,
  type LocalChangesBarProps,
  ReviewRequiredNotice,
} from "@work-system/ui/patterns/structured-data/table-bars";
import {
  TableStructure,
  type TableStructureProps,
} from "@work-system/ui/patterns/structured-data/table-structure";
import {
  type TableEditControls,
  type TableLinkedEntity,
  TableToolbar,
} from "@work-system/ui/patterns/structured-data/table-toolbar";
import { useTouchCells } from "@work-system/ui/patterns/structured-data/touch-cells";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { LoadErrorEmpty, NoAccessState } from "./structured-data-states";

export type TableView = "data" | "structure";

export type TableScreenContent =
  | { state: "loading" }
  | { state: "error"; message: string; onRetry?: () => void }
  /** The table no longer exists in the RDB. */
  | { state: "deleted" }
  | { state: "no-access" }
  | {
      state: "ready";
      /** Loaded rows, 100 at a time (08 DQ-02). */
      rows: DataRow[];
      /** Rows that match the filters. */
      rowCount: number;
      /** Over a million rows the count is an estimate. */
      rowCountEstimated?: boolean;
      rowCountLowerBound?: boolean;
    };

/** Grid props the screen passes through. The screen decides selection and editing. */
export type TableScreenGridProps = Omit<
  DataGridProps,
  | "columns"
  | "rows"
  | "selection"
  | "selectedRowKeys"
  | "onSelectedRowKeysChange"
  | "editState"
  | "onBlockedEdit"
  | "onInsertRow"
  | "onDeleteRows"
  | "empty"
>;

export type TableScreenProps = {
  /** TableTabHeader. Leave it out in a floating tab. */
  header?: ReactNode;
  /** The RDB's display name for the Alerts. */
  databaseName: string;
  kind: "table" | "view";
  /** Hide row selection and actions unless the caller enables them separately. */
  browseOnly?: boolean;
  /** All columns in display order, hidden ones included. */
  columns: DataColumn[];
  view: TableView;
  onViewChange?: (view: TableView) => void;
  content: TableScreenContent;
  /** Why the table can't be edited now. resolveEditBlock picks it (08 DE-13). */
  editBlock?: DataEditBlock;
  /**
   * Why the structure can't be edited while editBlock blocks rows only:
   * resolveEditBlock without unsupportedDefinition and rowTracking (08 DE-13 5-1, 5-2).
   * Insert row follows it too while editBlock is row-tracking-*, which blocks only
   * editing and deleting existing rows (5-2). Otherwise both follow editBlock.
   */
  structureEditBlock?: DataEditBlock;
  /** The local changes bar. Leave it out when the branch has no changes. */
  localChanges?: LocalChangesBarProps;
  /** Join database. Only a public RDB has it. */
  onJoin?: () => void;
  /** Opens the branch selector's Command (08 화면의 Require review). */
  onChooseIssue?: () => void;
  /** An edit while the local runtime is disconnected. The app shows EDIT_UNAVAILABLE_HINT as a Sonner (08 DV-16). */
  onRuntimeDisconnectedEdit?: () => void;
  filters: DataFilter[];
  onFiltersChange?: (filters: DataFilter[]) => void;
  /** Show all of the Entity detail limits the rows to one key (08 EN-05). */
  linkedEntity?: TableLinkedEntity;
  hiddenColumns: readonly string[];
  onColumnsChange?: (order: string[], hidden: string[]) => void;
  selectedRowKeys: readonly string[];
  onSelectedRowKeysChange?: (keys: string[]) => void;
  onInsertRow?: () => void;
  onDeleteRows?: () => void;
  onCopyRows?: () => void;
  grid?: TableScreenGridProps;
  structure: Pick<
    TableStructureProps,
    | "indexes"
    | "constraints"
    | "definition"
    | "onAddColumn"
    | "onEditColumn"
    | "onDeleteColumn"
    | "onCreateIndex"
    | "onDropIndex"
  > &
    Pick<Partial<TableStructureProps>, "columns">;
  className?: string;
};

/**
 * Insert row, the row checkboxes, and Add column: disabled while the local runtime is disconnected,
 * hidden for the other reasons (08 DE-13, 화면의 Require review).
 */
function editControls(block: DataEditBlock | undefined): TableEditControls {
  if (block === undefined) return "enabled";
  if (block === "runtime-disconnected") return "disabled";
  return "hidden";
}

function TableTabs({
  view,
  onViewChange,
  structureOnly,
  tools,
}: Pick<TableScreenProps, "view" | "onViewChange"> & {
  structureOnly?: boolean;
  tools?: ReactNode;
}) {
  return (
    <>
      {" "}
      <div className="flex shrink-0 px-4 pt-2">
        <Tabs
          value={view}
          onValueChange={(next) => {
            if (next === "data" || next === "structure") onViewChange?.(next);
          }}
        >
          <TabsList variant="line">
            <TabsTrigger value="data" disabled={structureOnly}>
              Data
            </TabsTrigger>
            <TabsTrigger value="structure">Structure</TabsTrigger>
          </TabsList>
        </Tabs>
        {tools}
      </div>
      <Separator />
    </>
  );
}

type StructureOnlyProps = {
  structureOnly: true;
  header?: ReactNode;
  structure: Pick<
    TableStructureProps,
    "columns" | "kind" | "indexes" | "constraints" | "definition"
  >;
};

/** Inside of the Table tab: Data and Structure (08 Table 탭). */
export function TableScreen(props: TableScreenProps | StructureOnlyProps) {
  if ("structureOnly" in props)
    return (
      <div data-slot="table-screen" className="flex size-full min-h-0 flex-col">
        {props.header}
        <TableTabs view="structure" structureOnly />
        <TableStructure {...props.structure} controls="hidden" />
      </div>
    );
  return <TableWithData {...props} />;
}

function TableWithData({
  header,
  databaseName,
  browseOnly,
  kind,
  columns,
  view,
  onViewChange,
  content,
  editBlock,
  structureEditBlock,
  localChanges,
  onJoin,
  onChooseIssue,
  onRuntimeDisconnectedEdit,
  filters,
  onFiltersChange,
  linkedEntity,
  hiddenColumns,
  onColumnsChange,
  selectedRowKeys,
  onSelectedRowKeysChange,
  onInsertRow,
  onDeleteRows,
  onCopyRows,
  grid,
  structure,
  className,
}: TableScreenProps) {
  const [flashCount, setFlashCount] = useState(0);

  const touch = grid?.touch && view === "data" && content.state === "ready";
  const cells = useTouchCells(
    touch ? grid : undefined,
    columns,
    touch && content.state === "ready" ? content.rows : undefined,
    kind === "table" && editBlock === undefined && !browseOnly,
  );
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }

  const existingRowsBlocked =
    editBlock === "row-tracking-pending" ||
    editBlock === "row-tracking-unavailable";
  const structureBlock =
    editBlock === "unsupported-definition" || existingRowsBlocked
      ? structureEditBlock
      : editBlock;
  const insertBlock = existingRowsBlocked ? structureEditBlock : editBlock;
  const structureControls =
    browseOnly && !structure.onEditColumn
      ? "hidden"
      : editControls(structureBlock);
  const hasPrimaryKey = columns.some((column) => column.primaryKey);
  const rowsEditable =
    kind === "table" && (hasPrimaryKey || !!grid?.canEditRow);
  const dataControls: TableEditControls =
    rowsEditable && !browseOnly ? editControls(editBlock) : "hidden";
  const insertControls =
    kind === "table" && (onInsertRow || editBlock === "runtime-disconnected")
      ? editControls(insertBlock)
      : "hidden";
  const insert =
    insertControls === "enabled" && content.state === "ready"
      ? onInsertRow
      : undefined;
  const toolbarControls =
    selectedRowKeys.length && !browseOnly ? dataControls : insertControls;
  const selection: DataGridSelection =
    dataControls === "hidden"
      ? "hidden"
      : dataControls === "disabled"
        ? "disabled"
        : "enabled";
  const editState: DataGridEditState =
    (browseOnly && !grid?.onEditStart) || editBlock !== undefined
      ? "blocked"
      : rowsEditable
        ? "enabled"
        : "no-primary-key";
  const visibleColumns = columns.filter(
    (column) => !hiddenColumns.includes(column.name),
  );

  const onBlockedEdit = () => {
    if (editBlock === "review-required") setFlashCount((count) => count + 1);
    if (editBlock === "runtime-disconnected") onRuntimeDisconnectedEdit?.();
  };

  return (
    <div
      data-slot="table-screen"
      ref={cells.root}
      data-editing={touch && grid?.editingCell ? "" : undefined}
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <TableTabs view={view} onViewChange={onViewChange} tools={cells.tools} />
      {localChanges && <LocalChangesBar {...localChanges} />}
      {editBlock !== undefined && editBlock !== "review-required" && (
        <EditBlockedBar
          message={editBlockMessage(editBlock, databaseName)}
          action={
            editBlock === "not-member" && onJoin
              ? { label: "Join database", onClick: onJoin }
              : undefined
          }
        />
      )}
      {editBlock === "review-required" && (
        <ReviewRequiredNotice
          databaseName={databaseName}
          flashCount={flashCount}
          onChooseIssue={onChooseIssue}
        />
      )}
      {content.state === "error" && (
        <LoadErrorEmpty message={content.message} onRetry={content.onRetry} />
      )}
      {content.state === "deleted" && (
        <div className="shrink-0 px-4 pt-3">
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              This table no longer exists in {databaseName}.
            </AlertTitle>
          </Alert>
        </div>
      )}
      {view === "data" && (content.state === "ready" || browseOnly) && (
        <>
          <TableToolbar
            columns={columns}
            hiddenColumns={hiddenColumns}
            onColumnsChange={onColumnsChange}
            filters={filters}
            onFiltersChange={onFiltersChange}
            linkedEntity={linkedEntity}
            rowCount={content.state === "ready" ? content.rowCount : undefined}
            rowCountEstimated={
              content.state === "ready" && content.rowCountEstimated
            }
            rowCountLowerBound={
              content.state === "ready" && content.rowCountLowerBound
            }
            selectedCount={selectedRowKeys.length}
            deletingRows={grid?.rowAction?.kind === "deleting"}
            controls={
              toolbarControls === "enabled" &&
              (!insert ||
                (touch &&
                  content.state === "ready" &&
                  !content.rows.length &&
                  !filters.length)) &&
              selectedRowKeys.length === 0
                ? "hidden"
                : toolbarControls
            }
            onInsertRow={insert}
            onDeleteRows={onDeleteRows}
            onCopyRows={onCopyRows}
          />
          <Separator />
        </>
      )}
      {view === "data" && content.state === "loading" && (
        <>
          {!browseOnly && (
            <>
              <div className="h-11 shrink-0" />
              <Separator />
            </>
          )}
          <GridSkeleton columnCount={Math.min(visibleColumns.length, 6)} />
        </>
      )}
      {view === "data" && content.state === "ready" && (
        <DataGrid
          {...grid}
          touchInput={cells.editor}
          onEditCommit={cells.commit ?? grid?.onEditCommit}
          activeCell={(touch && grid?.editingCell) || grid?.activeCell}
          columns={visibleColumns}
          rows={content.rows}
          selection={selection}
          selectedRowKeys={selectedRowKeys}
          onSelectedRowKeysChange={onSelectedRowKeysChange}
          editState={editState}
          onBlockedEdit={onBlockedEdit}
          onInsertRow={insert}
          onDeleteRows={dataControls === "enabled" ? onDeleteRows : undefined}
          empty={
            <RowsEmpty
              filtered={filters.length > 0}
              canInsert={!!insert}
              onInsertRow={insert}
              onClearFilters={() => onFiltersChange?.([])}
            />
          }
        />
      )}
      {cells.message}
      {view === "structure" &&
        (content.state === "ready" ||
          content.state === "loading" ||
          !!structure.onEditColumn) && (
          <TableStructure
            {...structure}
            kind={kind}
            columns={structure.columns ?? columns}
            controls={structureControls}
          />
        )}
    </div>
  );
}

function RowsEmpty({
  filtered,
  canInsert,
  onInsertRow,
  onClearFilters,
}: {
  filtered: boolean;
  canInsert: boolean;
  onInsertRow?: () => void;
  onClearFilters: () => void;
}) {
  return (
    <Empty className="sticky left-0 w-full py-16">
      <EmptyHeader>
        <EmptyTitle>
          {filtered ? "No rows match these filters" : "No rows"}
        </EmptyTitle>
      </EmptyHeader>
      {filtered && (
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onClearFilters}>
            <XIcon data-icon="inline-start" />
            Clear filters
          </Button>
        </EmptyContent>
      )}
      {!filtered && canInsert && (
        <EmptyContent>
          <Button size="sm" onClick={onInsertRow}>
            <PlusIcon data-icon="inline-start" />
            Insert row
          </Button>
        </EmptyContent>
      )}
    </Empty>
  );
}

const skeletonRows = Array.from({ length: 10 }, (_, index) => `row-${index}`);
const skeletonWidths = ["w-10", "w-32", "w-16", "w-24", "w-28", "w-20"];

/** The table's header and ten rows while it loads (08 Table 탭의 상태). */
function GridSkeleton({ columnCount }: { columnCount: number }) {
  const widths = skeletonWidths.slice(0, Math.max(columnCount, 3));
  return (
    <div aria-busy="true" className="flex min-h-0 flex-1 flex-col">
      {["header", ...skeletonRows].map((row) => (
        <div key={row} className="flex h-8 shrink-0 items-center border-b">
          {widths.map((width) => (
            <div
              key={width}
              className="flex h-8 w-40 items-center border-r px-2"
            >
              <Skeleton
                className={cn("h-4", row === "header" ? "w-20" : width)}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
