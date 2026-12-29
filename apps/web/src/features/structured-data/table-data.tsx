import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { RowAnchor } from "@work-system/protocol/data-channels";
import { getEntity } from "@work-system/protocol/entities";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import {
  type OriginalTableDescription,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  EDIT_UNAVAILABLE_HINT,
  resolveEditBlock,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataCellPosition } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { EditBlockedBar } from "@work-system/ui/patterns/structured-data/table-bars";
import type { TableStructureProps } from "@work-system/ui/patterns/structured-data/table-structure";
import {
  TableScreen,
  type TableScreenContent,
  type TableView,
} from "@work-system/ui/screens/structured-data/table-screen";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { CommandError, refusedInput } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { locationUrl } from "../../location-url";
import { hasProjectRuntime } from "../local/client";
import { columnKind } from "./column-kind";
import { type CreatedTableRef, sameCreatedTable } from "./created-table";
import {
  BranchPicker,
  EndedIssueNotice,
  useBranch,
  useDeviceBranches,
} from "./data-branch";
import type { Change } from "./device-edits";
import { entityCellTarget, useEntityDefinitions } from "./entity-links";
import { entityRowLabel } from "./entity-row";
import { InsertDialog } from "./insert-dialog";
import { useIssueTableSource } from "./issue-table-source";
import {
  changesLocation,
  entityRowLocation,
  productTables,
  type TableEntityLink,
  tableCommentsLocation,
  tableLocation,
} from "./location";
import { openingTableRows, retryTableRead } from "./opening-table-rows";
import { canApplyOriginal, OriginalApplyDialog } from "./original-apply";
import { useReferenceRows } from "./reference-rows";
import {
  matchesRowKey,
  primaryKeyColumns,
  representativeRowValue,
  rowAnchorFilters,
  rowKeyFilters,
  rowLinkLookupColumns,
  rowPrimaryKeyValues,
  sameRowAnchor,
} from "./row-anchor";
import {
  readTablePreferences,
  rowFilters,
  saveTablePreferences,
  type TablePreferences,
} from "./table-preferences";
import { displayRows, productReferenceColumns } from "./table-references";
import { useTableRowActions } from "./table-row-actions";
import {
  consumeTableRowHighlight,
  requestTableRowComment,
  subscribeTableRowJump,
  tableRowCommentScope,
} from "./table-row-comments-state";

/** Single-column foreign keys by column name. A key over several columns keeps text input. */
function foreignKeys(detail: OriginalTableDescription) {
  return new Map(
    detail.constraints.flatMap((constraint) => {
      const target = constraint.references;
      const [column] = constraint.columns;
      const [referenced] = target?.columns ?? [];
      return target &&
        column !== undefined &&
        referenced !== undefined &&
        constraint.columns.length === 1
        ? [
            [
              column,
              {
                schema: target.schema,
                table: target.table,
                column: referenced,
                onDelete: target.on_delete,
              },
            ] as const,
          ]
        : [];
    }),
  );
}

class ScopedRowsError extends Error {
  override readonly cause: unknown;
  readonly requestKey: string;
  constructor(requestKey: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.cause = cause;
    this.requestKey = requestKey;
  }
}

export function OriginalTableData({
  p,
  rdb,
  database,
  databaseSlug,
  simpleOriginal,
  openedPage,
  devicePageHash,
  branchId,
  branchKey,
  createdTable,
  rowValues,
  entityLink,
  detail,
  branchTable,
  branchReady = true,
  branchChanges = [],
  header,
  structure,
  scope,
  view,
  onViewChange,
}: {
  p: ScreenProps;
  rdb: string;
  database: RdbSummary;
  databaseSlug: string;
  simpleOriginal: boolean;
  openedPage: boolean;
  devicePageHash?: string;
  branchId: string;
  branchKey?: string;
  createdTable?: CreatedTableRef;
  rowValues?: readonly string[];
  entityLink?: TableEntityLink;
  detail: OriginalTableDescription;
  /** The table as this data branch names and shapes it (08 DV-01). */
  branchTable?: Pick<
    OriginalTableDescription,
    "schema" | "name" | "columns" | "constraints"
  > & {
    columnNames?: ReadonlyMap<string, string>;
  };
  /** Whether the parent has fresh branch structure edits (including open PR renames). */
  branchReady?: boolean;
  branchChanges?: readonly Change[];
  header: ReactNode;
  scope: string;
  view: TableView;
  onViewChange: (view: TableView) => void;
  structure: Pick<
    TableStructureProps,
    | "columns"
    | "kind"
    | "definition"
    | "indexes"
    | "constraints"
    | "onAddColumn"
    | "onEditColumn"
    | "onDeleteColumn"
    | "onCreateIndex"
    | "onDropIndex"
  >;
}) {
  const activeDetail = branchTable
    ? {
        ...detail,
        schema: branchTable.schema,
        name: branchTable.name,
        columns: branchTable.columns,
        constraints: branchTable.constraints,
      }
    : detail;
  const primaryKey = primaryKeyColumns(activeDetail);
  const lookupColumns = rowLinkLookupColumns(activeDetail);
  const hasRowLink =
    !!rowValues && !!lookupColumns && rowValues.length === lookupColumns.length;
  const rowCommentScope = tableRowCommentScope(
    p.session,
    databaseSlug,
    detail.schema,
    detail.name,
  );
  const [highlightedAnchor, setHighlightedAnchor] = useState<{
    anchor: RowAnchor;
    nonce: number;
  } | null>(() => {
    const pending = consumeTableRowHighlight(rowCommentScope);
    return pending ? { anchor: pending, nonce: 1 } : null;
  });
  const nextHighlightNonce = useRef(highlightedAnchor?.nonce ?? 0);
  const triedFilterNonce = useRef(0);
  const [temporaryAnchorFilter, setTemporaryAnchorFilter] = useState(false);
  const [rowLinkActive, setRowLinkActive] = useState(hasRowLink);
  const [preferences, setPreferences] = useState(() => {
    const saved = readTablePreferences(scope);
    return hasRowLink
      ? {
          ...saved,
          sort: undefined,
          filters: rowKeyFilters(lookupColumns, rowValues),
        }
      : entityLink
        ? { ...saved, filters: [] }
        : saved;
  });
  const [choosing, setChoosing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [inserting, setInserting] = useState(false);
  const { branch, issue } = useBranch(p, branchId);
  const branches = useDeviceBranches(p);
  const external = database.kind === "postgres";
  const selectedIssue = branchId !== "original";
  const source = useIssueTableSource(
    p,
    rdb,
    branch?.kind === "issue" ? branchId : undefined,
    !!database.my_role,
    branches.isSuccess,
    detail.kind === "table" && detail.schema !== "work_system",
  );
  // A table recorded on Original reads through the device's changes like an
  // Issue table, and so does an external table edited on Original (08 DE-13).
  const readsBranch =
    selectedIssue ||
    !!createdTable ||
    (external && !!source.snapshot?.changes.length);
  const publishedReady =
    !selectedIssue || (source.publishedReady && !source.publishedError);
  const targetReady =
    branchReady &&
    publishedReady &&
    (!selectedIssue || external || !!createdTable || !!branchTable);
  const canRead =
    (!readsBranch && branchReady) ||
    (!!branch &&
      !(hasProjectRuntime() && branches.isPending) &&
      !source.loading &&
      !source.error &&
      targetReady);
  // Entity links follow the data branch, including this device's changes (08 DV-01, DV-05).
  const entities = useEntityDefinitions(
    p,
    view === "data" && detail.schema !== "work_system" && canRead
      ? rdb
      : undefined,
    {
      branch: branchId,
      changes: source.snapshot?.changes ?? [],
      hash: source.snapshot?.hash,
    },
  );
  // The condition chip shows the same label as the Entity detail, read again under current access.
  const linkedEntity = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "entities",
      "table-link",
      rdb,
      entityLink,
      branchId,
      source.snapshot?.hash,
    ],
    enabled: !!entityLink && canRead,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => {
      if (!entityLink) throw new Error("Missing Entity link.");
      return p.command(
        getEntity,
        {
          rdb,
          ...entityLink,
          branch: branchId,
          local_changes: source.snapshot?.changes ?? [],
        },
        signal,
      );
    },
  });
  const toast = useFrameToastManager();
  const queryClient = useQueryClient();
  const join = useMutation({
    mutationFn: () => p.command(rdbCommands.join, { rdbId: rdb }),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
      }),
    onError: (error) => {
      notifyFailure(toast, "Couldn't join the database.", error, () => {
        join.mutate();
      });
    },
  });
  const deviceAmount = branches.isSuccess
    ? (branches.data.find((b) => b.rdbId === rdb && b.branch === branchId)
        ?.changeCount ?? 0)
    : 0;
  const amount = !database.my_role
    ? 0
    : selectedIssue
      ? (source.snapshot?.changes.length ?? 0)
      : deviceAmount;
  const blockInput = {
    client: branches.isSuccess
      ? ("desktop" as const)
      : ("runtime-disconnected" as const),
    database: {
      joined: !!database.my_role,
      readOnly: !database.can_write,
      reviewRequired: database.require_review,
    },
    branch: branch ?? { kind: "original" as const },
    productData: detail.schema === "work_system",
    view: detail.kind !== "table",
  };
  // A writable external RDB edits its structure like the built-in one (08
  // DX-05), so only a read-only connection keeps its own reason here.
  const externalOriginal =
    external && !selectedIssue && !branches.isSuccess && !database.can_write;
  const externalBlock = database.can_write
    ? undefined
    : ("read-only-connection" as const);
  // 08 DE-13 5-1 and 5-2 block row edits only. Structure edits keep their own
  // reason, and Insert row too while only row tracking is missing (5-2).
  const block = externalOriginal
    ? externalBlock
    : resolveEditBlock({
        ...blockInput,
        unsupportedDefinition: detail.row_editing === "unsupported",
        rowTracking:
          detail.row_editing === "pending" ||
          detail.row_editing === "unavailable"
            ? detail.row_editing
            : undefined,
      });
  const structureBlock = externalOriginal
    ? externalBlock
    : resolveEditBlock(blockInput);
  const insertBlock =
    block === "row-tracking-pending" || block === "row-tracking-unavailable"
      ? structureBlock
      : block;
  const [cell, setCell] = useState<DataCellPosition>();
  const rowColumns = branchTable?.columns ?? detail.columns;
  const names = rowColumns.map((column) => column.name);
  const sort =
    preferences.sort && names.includes(preferences.sort.column)
      ? preferences.sort
      : undefined;
  const activeFilters =
    rowLinkActive && hasRowLink && lookupColumns && rowValues
      ? rowKeyFilters(lookupColumns, rowValues)
      : preferences.filters;
  const filters = activeFilters.filter((filter) =>
    names.includes(filter.column),
  );
  const order = [
    ...new Set([
      ...preferences.order.filter((name) => names.includes(name)),
      ...names,
    ]),
  ];
  const columnsByName = new Map(
    rowColumns.map((column) => [column.name, column]),
  );
  const references = foreignKeys(activeDetail);
  const columns = order.flatMap((name) => {
    const column = columnsByName.get(name);
    if (!column) return [];
    const reference = references.get(name);
    const enumValues = column.enum_values;
    return [
      {
        name,
        type: column.type,
        kind: reference
          ? ("reference" as const)
          : enumValues
            ? ("enum" as const)
            : columnKind(column.type),
        primaryKey: column.primary_key,
        nullable: column.nullable,
        defaultValue: column.default_value ?? undefined,
        references: reference,
        enumValues,
      },
    ];
  });
  const branchSchema = branchTable?.schema ?? detail.schema;
  const branchTableName = branchTable?.name ?? detail.name;
  const input = {
    rdb,
    schema: branchSchema,
    table: branchTableName,
    sort,
    filters: rowFilters(
      filters,
      rowLinkActive || temporaryAnchorFilter
        ? undefined
        : (column) =>
            columnKind(columnsByName.get(column)?.type ?? "") === "number",
    ),
    ...(entityLink && { entityLink }),
    limit: 100,
  };
  const includeEditSource =
    !external &&
    !createdTable &&
    detail.kind === "table" &&
    detail.schema !== "work_system" &&
    !!source.snapshot;
  const defaultRows =
    simpleOriginal &&
    !sort &&
    input.filters.length === 0 &&
    (!devicePageHash ||
      (includeEditSource &&
        devicePageHash === source.snapshot?.hash &&
        !source.snapshot.changes.length))
      ? openingTableRows(p, branchSchema, branchTableName, devicePageHash)
      : undefined;
  const requestKey = defaultRows
    ? JSON.stringify(defaultRows.queryKey)
    : JSON.stringify([
        p.location.id,
        input,
        createdTable,
        branchId,
        readsBranch,
        source.snapshot?.hash,
        includeEditSource,
        source.published?.threadId,
        source.published?.dataVersion,
      ]);
  const result = useInfiniteQuery({
    meta: {
      originalWorkspaceRows:
        rdb === p.session.workspace.id &&
        !createdTable &&
        !selectedIssue &&
        !readsBranch &&
        !source.snapshot &&
        !source.published &&
        !entityLink &&
        !rowLinkActive,
    },
    queryKey: [
      "table-rows",
      p.session.workspace.id,
      p.session.member.id,
      input,
      p.location.id,
      createdTable,
      branchId,
      readsBranch,
      source.snapshot?.hash,
      includeEditSource,
      source.published?.threadId,
      source.published?.dataVersion,
    ],
    queryFn: async ({ signal, pageParam }) => {
      const expectedRequestKey = requestKey;
      const cursor = pageParam?.cursor;
      const browse = readsBranch
        ? {
            ...input,
            cursor,
            branch: branchId,
            ...(createdTable && { createdTable }),
            local_changes: source.snapshot?.changes ?? [],
            ...(!selectedIssue && { includeEditSource: true as const }),
          }
        : { ...input, cursor };
      async function read(legacy: boolean) {
        const page = await p.command(
          tableCommands.rows,
          includeEditSource && !legacy
            ? {
                ...input,
                cursor,
                branch: branchId,
                local_changes: source.snapshot?.changes ?? [],
                includeEditSource: true,
              }
            : browse,
          signal,
        );
        if (createdTable && !sameCreatedTable(createdTable, page.createdTable))
          throw new Error("The recorded table has changed.");
        return { ...page, legacy, requestKey: expectedRequestKey };
      }
      try {
        return await read(pageParam?.legacy ?? false);
      } catch (error) {
        if (
          !includeEditSource ||
          pageParam ||
          !(error instanceof CommandError) ||
          error.status !== 400 ||
          error.code !== "invalid_input" ||
          !(
            refusedInput(error) === 'Unrecognized key: "includeEditSource"' ||
            (!selectedIssue &&
              (refusedInput(error) === "Invalid input" ||
                refusedInput(error) ===
                  'Invalid UUID Unrecognized key: "includeEditSource"'))
          )
        )
          throw new ScopedRowsError(expectedRequestKey, error);
        // Older servers reject the opt-in union input. Keep the branch's
        // regular read path and wait for an edit stamp before offering editing.
        try {
          return await read(true);
        } catch (fallbackError) {
          throw new ScopedRowsError(expectedRequestKey, fallbackError);
        }
      }
    },
    initialPageParam: undefined as
      | { cursor: string; legacy: boolean }
      | undefined,
    getNextPageParam: (last) =>
      last.next_cursor
        ? { cursor: last.next_cursor, legacy: last.legacy }
        : undefined,
    enabled: view === "data" && canRead,
    gcTime: 0,
    retry: (failures, error) => {
      const cause = error instanceof ScopedRowsError ? error.cause : error;
      return retryTableRead(failures, cause, external);
    },
    ...(defaultRows && {
      queryKey: defaultRows.queryKey,
      refetchOnMount: (query: { state: { isInvalidated: boolean } }) =>
        !openedPage || query.state.isInvalidated,
    }),
  });
  function change(update: Partial<TablePreferences>) {
    const next = { ...preferences, ...update };
    setPreferences(next);
    if (update.filters) {
      setHighlightedAnchor(null);
      setTemporaryAnchorFilter(false);
      setRowLinkActive(false);
    }
    if (entityLink)
      saveTablePreferences(scope, {
        ...next,
        filters: readTablePreferences(scope).filters,
      });
    else if (update.filters) saveTablePreferences(scope, next);
    else if (!hasRowLink)
      saveTablePreferences(
        scope,
        temporaryAnchorFilter
          ? { ...next, filters: readTablePreferences(scope).filters }
          : next,
      );
    if (hasRowLink && update.filters)
      p.navigate(
        tableLocation(
          databaseSlug,
          detail.schema,
          detail.name,
          branchKey ? { branch: branchKey } : undefined,
        ),
        {
          target: "current",
        },
      );
    setCell(undefined);
  }
  const pages = result.data?.pages;
  const pagesMatch =
    !!pages?.length && pages.every((page) => page.requestKey === requestKey);
  const count = pagesMatch ? pages[pages.length - 1] : undefined;
  const resultError =
    result.error instanceof ScopedRowsError
      ? result.error.requestKey === requestKey
        ? result.error.cause
        : null
      : result.error;
  const currentRowsError =
    view === "data" && canRead && !result.isFetching ? resultError : null;
  const ready =
    view === "data" &&
    canRead &&
    !result.isError &&
    (!result.isFetching || result.isFetchingNextPage) &&
    !!count;
  const rawRows = ready ? (pages?.flatMap((page) => page.rows) ?? []) : [];
  const rows = displayRows(
    rawRows,
    external ? new Map() : productReferenceColumns(activeDetail),
  );
  const conflicts = ready
    ? new Set(pages?.flatMap((page) => page.conflicts ?? [])).size
    : 0;
  const invalidRowLiteral =
    rowLinkActive &&
    currentRowsError instanceof CommandError &&
    currentRowsError.code === "invalid_input" &&
    currentRowsError.message ===
      "The comparison or sort is not valid for this column type.";
  const rowLinkIndex =
    ready && rowLinkActive && lookupColumns && rowValues
      ? (() => {
          const live = rawRows.findIndex(
            (row) =>
              row.branch_status !== "deleted" &&
              matchesRowKey(row, lookupColumns, rowValues),
          );
          return live >= 0
            ? live
            : rawRows.findIndex((row) =>
                matchesRowKey(row, lookupColumns, rowValues),
              );
        })()
      : -1;
  const denied =
    (selectedIssue &&
      !issue.isFetching &&
      issue.error instanceof CommandError &&
      [403, 404].includes(issue.error.status)) ||
    (selectedIssue &&
      source.publishedError instanceof CommandError &&
      [403, 404].includes(source.publishedError.status)) ||
    (currentRowsError instanceof CommandError &&
      [403, 404].includes(currentRowsError.status)) ||
    invalidRowLiteral ||
    (rowLinkActive && ready && rowLinkIndex < 0);
  const branchRowEditing = ready ? pages?.[0]?.branch_row_editing : undefined;
  const schemaRenamePending = branchRowEditing === "schema_rename_pending";
  const branchEditNotice =
    !block && !denied && ready
      ? schemaRenamePending
        ? "Rows can't be added, edited, or deleted while the schema rename is pending."
        : branchRowEditing === "existing_rows_pending" && view === "data"
          ? "Existing rows can be edited or deleted after these table changes are applied."
          : undefined
      : undefined;
  const canInsert =
    !!branch &&
    !insertBlock &&
    !denied &&
    !schemaRenamePending &&
    (!external || (!!source.snapshot && ready));
  useEffect(() => {
    if (
      inserting &&
      (denied ||
        schemaRenamePending ||
        (!issue.isFetching && (!branch || insertBlock)))
    )
      setInserting(false);
  }, [
    inserting,
    denied,
    schemaRenamePending,
    issue.isFetching,
    branch,
    insertBlock,
  ]);
  const applyAllowed =
    !denied &&
    branch?.kind === "original" &&
    canApplyOriginal(database) &&
    branches.isSuccess;
  useEffect(() => {
    if (!applyAllowed) setApplying(false);
  }, [applyAllowed]);
  const { reportNotFound } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
  }, [denied, reportNotFound]);
  useEffect(
    () =>
      subscribeTableRowJump(rowCommentScope, (anchor) => {
        const nonce = nextHighlightNonce.current + 1;
        nextHighlightNonce.current = nonce;
        onViewChange("data");
        setRowLinkActive(false);
        setHighlightedAnchor({ anchor, nonce });
      }),
    [rowCommentScope, onViewChange],
  );
  useEffect(() => {
    if (!highlightedAnchor || !ready || denied) return;
    if (
      rawRows.some((row) =>
        sameRowAnchor(row.row_anchor, highlightedAnchor.anchor),
      )
    )
      return;
    if (triedFilterNonce.current === highlightedAnchor.nonce) return;
    triedFilterNonce.current = highlightedAnchor.nonce;
    setTemporaryAnchorFilter(true);
    setPreferences((current) => ({
      ...current,
      filters: rowAnchorFilters(
        highlightedAnchor.anchor,
        branchTable?.columnNames,
      ),
    }));
  }, [highlightedAnchor, ready, denied, rawRows, branchTable?.columnNames]);
  const hasAnchorableRows =
    detail.kind === "table" &&
    (detail.columns.some((column) => column.primary_key) ||
      rawRows.some((row) => !!row.row_anchor));
  const highlightedIndex =
    ready && highlightedAnchor
      ? rawRows.findIndex((row) =>
          sameRowAnchor(row.row_anchor, highlightedAnchor.anchor),
        )
      : -1;
  const openRowComments = (mode: "compose" | "filter", rowKey: string) => {
    const row = rawRows[Number(rowKey)];
    if (!row?.row_anchor) return;
    requestTableRowComment(rowCommentScope, {
      mode,
      anchor: row.row_anchor,
      summary: representativeRowValue(row, { columns: rowColumns }, order),
    });
    p.navigate(
      tableCommentsLocation(databaseSlug, detail.schema, detail.name),
      {
        target: "drawer",
      },
    );
  };
  const relationOid = pages?.[0]?.relationOid;
  const physical =
    !block &&
    !denied &&
    !schemaRenamePending &&
    ready &&
    source.snapshot &&
    relationOid &&
    pages?.every((page) => page.relationOid === relationOid)
      ? {
          relationOid,
          baseHash: source.snapshot.hash,
          ...(external && { external: true as const }),
        }
      : undefined;
  const rowEdits = useTableRowActions(
    p,
    {
      rdb,
      branch: branchId,
      schema: branchSchema,
      table: branchTableName,
      createdTable: !block && !denied ? createdTable : undefined,
      physical,
      rechecking:
        view === "data" &&
        // While the active Issue is fetched, blockInput briefly falls back
        // to Original. It must still block writes, but it is not a branch change.
        (!block ||
          (block === "review-required" &&
            selectedIssue &&
            !branch &&
            issue.isFetching)) &&
        !denied &&
        !source.error &&
        !source.publishedError &&
        !result.isError &&
        !schemaRenamePending &&
        !ready &&
        (!publishedReady ||
          issue.isFetching ||
          result.isFetching ||
          source.checkingDevice),
    },
    rawRows,
    source.snapshot?.changes ?? [],
  );
  // Selection and Delete rows follow the rows this branch can edit, in created and original tables (08 DE-04, DV-04).
  const enableRowActions = rowEdits.hasEditableRows;
  const referenceRows = useReferenceRows(
    p,
    rdb,
    columns,
    (inserting && canInsert) || rowEdits.hasEditableRows
      ? {
          branch: branchId,
          branchChanges,
          localChanges:
            selectedIssue || source.snapshot?.changes.length
              ? (source.snapshot?.changes ?? [])
              : undefined,
        }
      : undefined,
    entities.data?.entities ?? [],
  );
  let content: TableScreenContent = { state: "loading" };
  if (denied) content = { state: "no-access" };
  else if (
    view === "data" &&
    ((selectedIssue && !issue.isFetching && issue.isError) ||
      (selectedIssue && !!source.publishedError) ||
      (selectedIssue && !!source.error) ||
      !!currentRowsError ||
      !rows)
  )
    content = {
      state: "error",
      message: "Couldn't load table rows.",
      onRetry: () =>
        void (issue.isError
          ? issue.refetch()
          : source.publishedError
            ? source.retryPublished()
            : source.error
              ? source.retry()
              : result.refetch()),
    };
  else if (ready && count && rows)
    content = {
      state: "ready",
      rows,
      rowCount: count.row_count,
      rowCountEstimated: count.count_kind === "estimated",
      rowCountLowerBound: count.count_kind === "lower_bound",
    };
  return (
    <>
      {applying && applyAllowed && (
        <OriginalApplyDialog p={p} rdb={rdb} close={() => setApplying(false)} />
      )}
      {choosing && (
        <BranchPicker
          p={p}
          initialOpen
          onClose={() => setChoosing(false)}
          onSelectBranch={(next) => {
            if (hasRowLink || branchKey || entityLink)
              p.navigate(
                tableLocation(databaseSlug, detail.schema, detail.name, {
                  branch: next.kind === "issue" ? next.issueKey : undefined,
                  entityLink,
                }),
                { target: "current" },
              );
          }}
        />
      )}
      {inserting &&
        (issue.isFetching || (branch && !insertBlock)) &&
        !denied &&
        !schemaRenamePending && (
          <InsertDialog
            p={p}
            allowed={canInsert}
            branch={branchId}
            rdb={rdb}
            schema={branchSchema}
            table={branchTableName}
            columns={columns}
            referenceRows={referenceRows}
            createdTable={createdTable}
            close={() => setInserting(false)}
          />
        )}
      <TableScreen
        browseOnly={!enableRowActions}
        editBlock={block}
        structureEditBlock={structureBlock}
        onChooseIssue={() => setChoosing(true)}
        onJoin={
          !external && database.visibility === "public" && !join.isPending
            ? () => join.mutate()
            : undefined
        }
        onRuntimeDisconnectedEdit={() =>
          toast?.add({ title: EDIT_UNAVAILABLE_HINT })
        }
        onInsertRow={canInsert ? () => setInserting(true) : undefined}
        linkedEntity={
          entityLink && {
            entityDisplayName:
              linkedEntity.data?.entity.display_name ??
              entities.data?.entities.find(
                (entity) => entity.id === entityLink.entityId,
              )?.display_name ??
              entityLink.entity,
            keyLabel: entityRowLabel(
              linkedEntity.data,
              entityLink.key.join(", "),
            ),
            onClear: () =>
              p.navigate(
                tableLocation(databaseSlug, detail.schema, detail.name, {
                  branch: branchKey,
                }),
                { target: "current" },
              ),
          }
        }
        localChanges={
          branch &&
          !denied &&
          (amount > 0 || conflicts > 0 || !!source.published)
            ? {
                branch,
                localChangeCount: amount,
                conflictCount: conflicts,
                pullRequest: source.published
                  ? {
                      title: "Open pull request",
                      onOpen: () => {
                        if (source.published)
                          p.navigate({
                            kind: "pull-request",
                            id: source.published.threadId,
                          });
                      },
                    }
                  : undefined,
                apply:
                  branch.kind === "original"
                    ? canApplyOriginal(database)
                      ? "enabled"
                      : "disabled"
                    : undefined,
                onApplyChanges: () => setApplying(true),
                onReviewChanges: () =>
                  p.navigate(
                    changesLocation(
                      databaseSlug,
                      branch.kind === "issue" ? branch.issueKey : "original",
                    ),
                  ),
              }
            : undefined
        }
        header={
          <>
            {header}
            <EndedIssueNotice issue={issue.data} />
            {branchEditNotice && <EditBlockedBar message={branchEditNotice} />}
          </>
        }
        databaseName={database.display_name}
        kind={structure.kind}
        structure={structure}
        view={view}
        onViewChange={onViewChange}
        columns={columns}
        hiddenColumns={preferences.hidden}
        onColumnsChange={(order, hidden) => change({ order, hidden })}
        filters={filters}
        onFiltersChange={(filters) => change({ filters })}
        selectedRowKeys={enableRowActions ? rowEdits.selectedRowKeys : []}
        onSelectedRowKeysChange={
          enableRowActions ? rowEdits.onSelectedRowKeysChange : undefined
        }
        onDeleteRows={enableRowActions ? rowEdits.onDeleteRows : undefined}
        content={content}
        grid={{
          touch: isIPad(),
          ...(rowEdits.hasEditableRows && rowEdits.grid),
          referenceOptions: referenceRows.options,
          referenceSearch: referenceRows.search,
          cellLink: ({ rowKey, column }) => {
            const row = rawRows[Number(rowKey)];
            if (
              !row ||
              row.branch_status === "deleted" ||
              entities.isFetching ||
              !entities.isSuccess ||
              !branch
            )
              return;
            const target = entityCellTarget(
              entities.data.entities,
              branchTable?.schema ?? detail.schema,
              branchTable?.name ?? detail.name,
              column,
              row.values,
            );
            if (!target) return;
            return () =>
              p.navigate(
                entityRowLocation({
                  database: databaseSlug,
                  ...target,
                  branch: branch.kind === "issue" ? branch.issueKey : undefined,
                }),
                { element: "link" },
              );
          },
          sort,
          highlightedRowKey: !ready
            ? undefined
            : highlightedIndex >= 0
              ? rows?.[highlightedIndex]?.key
              : rowLinkIndex >= 0
                ? rows?.[rowLinkIndex]?.key
                : undefined,
          highlightNonce: highlightedAnchor?.nonce,
          onOpenReference: (reference, cell) => {
            const id = rawRows[Number(cell.rowKey)]?.values[cell.column];
            if (reference.access === "visible" && typeof id === "string")
              p.navigate(
                tableLocation(
                  databaseSlug,
                  "work_system",
                  productTables[reference.kind],
                  id,
                ),
                { element: "link" },
              );
          },
          onSortChange: (sort) => change({ sort }),
          activeCell: cell,
          onActiveCellChange: setCell,
          showRowThreads: hasAnchorableRows,
          onCommentOnRow: hasAnchorableRows
            ? (rowKey) => openRowComments("compose", rowKey)
            : undefined,
          onOpenRowThreads: hasAnchorableRows
            ? (rowKey) => openRowComments("filter", rowKey)
            : undefined,
          onCopyCell: ({ rowKey, column }) => {
            const value = rawRows[Number(rowKey)]?.values[column];
            if (value !== undefined) void copyText(value ?? "NULL");
          },
          onCopyRowLink:
            primaryKey && primaryKey.length > 0
              ? (rowKey) => {
                  const row = rawRows[Number(rowKey)];
                  const values = row
                    ? rowPrimaryKeyValues(row, primaryKey)
                    : undefined;
                  if (!values) return;
                  const href = locationUrl(
                    tableLocation(
                      databaseSlug,
                      branch?.kind === "issue"
                        ? (branchTable?.schema ?? detail.schema)
                        : detail.schema,
                      branch?.kind === "issue"
                        ? (branchTable?.name ?? detail.name)
                        : detail.name,
                      {
                        row: values,
                        ...(branch?.kind === "issue"
                          ? { branch: branch.issueKey }
                          : {}),
                      },
                    ),
                  ).href;
                  void copyText(href).catch(() =>
                    toast?.add({
                      title: "Couldn't copy link.",
                      type: "error",
                    }),
                  );
                }
              : undefined,
          loadingMore: result.isFetchingNextPage,
          onLoadMore: () => {
            if (result.hasNextPage && !result.isFetching)
              void result.fetchNextPage({ cancelRefetch: false });
          },
        }}
      />
    </>
  );
}
