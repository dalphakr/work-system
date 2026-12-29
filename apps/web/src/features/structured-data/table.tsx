import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import type {
  OriginalTableDescription,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { traceSchemaRenames } from "@work-system/protocol/schema-edit";
import { searchCommands } from "@work-system/protocol/search";
import { recordedColumnAdd } from "@work-system/protocol/table-column-add";
import {
  recordedColumnAlteration,
  recordedColumnTypeChange,
} from "@work-system/protocol/table-column-alter";
import {
  recordedColumnDrop,
  recordedColumnNarrow,
  recordedColumnRestore,
} from "@work-system/protocol/table-column-drop";
import { calculatedTableComment } from "@work-system/protocol/table-comment";
import { recordedTableDrop } from "@work-system/protocol/table-drop";
import { recordedTableIndex } from "@work-system/protocol/table-index";
import { parsedRename } from "@work-system/protocol/table-rename";
import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { resolveEditBlock } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { TableStructureProps } from "@work-system/ui/patterns/structured-data/table-structure";
import {
  ItemListSkeleton,
  LoadErrorAlert,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import {
  MoreMenu,
  TableStructureMenuItems,
} from "@work-system/ui/screens/structured-data/structured-data-tab-headers";
import type {
  ColumnDraft,
  OnDeleteAction,
} from "@work-system/ui/screens/structured-data/table-dialogs";
import {
  TableHistory,
  TableHistoryTabHeader,
} from "@work-system/ui/screens/structured-data/table-history";
import {
  TableScreen,
  type TableView,
} from "@work-system/ui/screens/structured-data/table-screen";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { CodeXmlIcon, History, MessageCircle, Table2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { LoadErrorEmpty } from "../../load-error";
import { hasProjectRuntime } from "../local/client";
import { projectKey } from "../projects/data";
import { fetchDataPullDiffPage } from "../projects/data-pull-diff";
import {
  branchSchemaName,
  branchTableName,
  originalTableName,
} from "./branch-names";
import { CopyLinkMenuItem } from "./copy-link-menu-item";
import { findCreatedTable } from "./created-table";
import { useBranch, useBranchId, useDeviceBranches } from "./data-branch";
import { DropDialog } from "./drop-dialog";
import {
  type ColumnEditInfo,
  type ColumnSettings,
  EditTableDescriptionDialog,
} from "./edit-table-description";
import { enumLabels } from "./enum-types";
import { ExternalDatabaseUnavailable } from "./external-database-unavailable";
import { IndexDialog } from "./index-dialog";
import { issueAtAddress } from "./issue-address";
import { useIssueTableSource } from "./issue-table-source";
import {
  changesLocation,
  readTableAddress,
  readTableHistoryAddress,
  schemaLocation,
  tableCommentsLocation,
  tableHistoryLocation,
  tableLocation,
} from "./location";
import { NewTableDialog } from "./new-table-dialog";
import { SQL_SETUP_REQUIRED_MESSAGE } from "./new-table-helpers";
import { openingTableRows, tablePreferencesKey } from "./opening-table-rows";
import { useWithPublishedStructure } from "./published-structure";
import {
  tableListKey,
  useDatabases,
  useSchemas,
  useTableDataChannel,
  useTableDescription,
} from "./queries";
import { rowLinkLookupColumns } from "./row-anchor";
import { openSqlEditor, tableSelectSql } from "./sql-editor-location";
import { OriginalTableData } from "./table-data";
import { OriginalTableHistory } from "./table-history";
import { readTablePreferences } from "./table-preferences";
import {
  clearTableRowComment,
  tableRowCommentScope,
} from "./table-row-comments-state";

const recordedTableComment = calculatedTableComment
  .omit({ branch: true })
  .strip();

const onDeleteActions: ReadonlySet<string> = new Set<OnDeleteAction>([
  "NO ACTION",
  "RESTRICT",
  "CASCADE",
  "SET NULL",
  "SET DEFAULT",
]);

function normalizeOnDelete(value?: string): OnDeleteAction {
  const upper = value?.toUpperCase() ?? "";
  return onDeleteActions.has(upper) ? (upper as OnDeleteAction) : "NO ACTION";
}

function columnReference(
  column: TableStructureProps["columns"][number] | undefined,
): ColumnDraft["references"] {
  const fk = column?.foreignKeys?.[0] ?? column?.references;
  if (!fk) return undefined;
  return {
    table: `${fk.schema}.${fk.table}`,
    schema: fk.schema,
    tableName: fk.table,
    label: `${fk.schema}.${fk.table}`,
    column: fk.column,
    onDelete: normalizeOnDelete(fk.onDelete),
  };
}

function tableStructure(
  detail: OriginalTableDescription,
): Pick<
  TableStructureProps,
  "kind" | "columns" | "indexes" | "constraints" | "definition"
> {
  return {
    kind: detail.kind === "table" ? "table" : "view",
    columns: detail.columns.map((column) => ({
      name: column.name,
      type: column.type,
      defaultValue: column.default_value ?? undefined,
      primaryKey: column.primary_key,
      unique: column.unique,
      nullable: column.nullable,
      description: column.description ?? undefined,
      foreignKeys: detail.constraints.flatMap((constraint) => {
        const target = constraint.references;
        if (!target) return [];
        const position = constraint.columns.indexOf(column.name);
        const referenced = target.columns[position];
        return referenced === undefined
          ? []
          : [
              {
                schema: target.schema,
                table: target.table,
                column: referenced,
                onDelete: target.on_delete,
                constraintName: constraint.name,
              },
            ];
      }),
    })),
    indexes: detail.indexes,
    constraints: detail.constraints,
    definition: detail.view_definition ?? undefined,
  };
}

export function TableDetails(p: ScreenProps) {
  const selectedBranchId = useBranchId(p.session);
  const history = p.location.kind === "database-table-history";
  const historyAddress = history
    ? readTableHistoryAddress(p.location.id)
    : undefined;
  const tableAddress = history ? undefined : readTableAddress(p.location.id);
  const address = historyAddress
    ? {
        database: historyAddress[0],
        schema: historyAddress[1],
        table: historyAddress[2],
      }
    : tableAddress;
  const requestedBranch = tableAddress?.branch;
  const list = useDatabases(p);
  const database = list.data?.rdbs.find(
    (row) => row.name === address?.database,
  );
  const external = database?.kind === "postgres";
  const unavailable = external && database.status === "unavailable";
  const resolvedBranch = useQuery({
    queryKey: [
      "table-rows",
      p.session.workspace.id,
      p.session.member.id,
      "branch-address",
      requestedBranch,
    ],
    enabled: !!database && !history && !!requestedBranch,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!requestedBranch) return null;
      return (
        (await issueAtAddress(requestedBranch, (input) =>
          p.command(searchCommands.threads, input, signal),
        )) ?? null
      );
    },
  });
  const branchId = requestedBranch
    ? (resolvedBranch.data ?? "original")
    : tableAddress?.row || tableAddress?.entityLink
      ? "original"
      : selectedBranchId;
  const { issue } = useBranch(p, history ? "original" : branchId);
  const issueBranch = branchId !== "original" && issue.isSuccess;
  // 08 DE-14: with Require review off, Original is edited like an Issue
  // branch; editBlock below keeps it read-only while review is on.
  const editableBranch = issueBranch || branchId === "original";
  const changesBranch = issueBranch ? issue.data.identifier : "original";
  const device = useDeviceBranches(p);
  // Original shows this device's recorded original changes over the catalog (08 DV-01).
  const originalBranch = !history && branchId === "original";
  const source = useIssueTableSource(
    p,
    database?.id ?? "",
    issueBranch && !history ? branchId : undefined,
    !!database?.my_role,
    device.isSuccess,
    originalBranch,
  );
  // A table the Issue's open pull request created opens before the merge too (08 DV-01).
  const branchStructure = useWithPublishedStructure(
    p,
    database?.id,
    issueBranch && !history ? branchId : undefined,
    source.snapshot?.changes ?? [],
  );
  const rdbId = database?.id ?? "";
  // A branch's tables go by their branch names; the catalog knows the original ones (08 DV-01).
  const onBranch = !history && (issueBranch || originalBranch);
  const described =
    address && onBranch
      ? originalTableName(branchStructure.changes, rdbId, address)
      : address;
  const waitingForDevice =
    !!database?.my_role &&
    hasProjectRuntime() &&
    (device.isPending || source.loading);
  const waitingForLocal =
    !!database &&
    !history &&
    ((!!requestedBranch && resolvedBranch.isPending) ||
      (branchId !== "original" && issue.isPending) ||
      (issueBranch && (waitingForDevice || branchStructure.loading)) ||
      (originalBranch && waitingForDevice));
  const created =
    onBranch && database && address && !tableAddress?.row
      ? findCreatedTable(branchStructure.changes, {
          rdb: database.id,
          schema: address.schema,
          table: address.table,
        })
      : undefined;
  // The builtin Original address identifies the database before rdb.list returns.
  // With no device overlay, its independently authorized catalog read can start now.
  const originalWorkspaceId =
    list.isPending &&
    address?.database === "workspace" &&
    !requestedBranch &&
    originalBranch &&
    !hasProjectRuntime()
      ? p.session.workspace.id
      : undefined;
  const detail = useTableDescription(
    p,
    database?.id ?? originalWorkspaceId,
    described?.schema,
    described?.table,
    !unavailable && !waitingForLocal && !created,
  );
  const comments = useTableDataChannel(
    p,
    database?.id,
    described?.schema,
    described?.table,
    !unavailable && !history && !waitingForLocal && !created,
  );
  const layout = frameLayouts(useFramePlacement());
  const detailMatches =
    !!detail.data &&
    !!described &&
    detail.data.schema === described.schema &&
    detail.data.name === described.table;
  const lookupColumns =
    detailMatches && detail.data
      ? rowLinkLookupColumns(detail.data)
      : undefined;
  const originalDetail = !waitingForLocal && !created;
  const invalidRowArity =
    !!tableAddress?.row &&
    detailMatches &&
    (!lookupColumns || lookupColumns.length !== tableAddress.row.length);
  const deletedFromCatalog =
    p.resourceDeleted &&
    !history &&
    !tableAddress?.row &&
    !!database &&
    !detailMatches;
  const missingHistoryTable =
    external &&
    history &&
    detail.error instanceof CommandError &&
    detail.error.status === 404;
  const baseDenied =
    !address ||
    (external && !!tableAddress?.entityLink) ||
    invalidRowArity ||
    (list.isSuccess && !database) ||
    (!!requestedBranch && resolvedBranch.isSuccess && !resolvedBranch.data) ||
    [
      list.error,
      originalDetail && !deletedFromCatalog && !missingHistoryTable
        ? detail.error
        : null,
      originalDetail && !deletedFromCatalog && !history ? comments.error : null,
      resolvedBranch.error,
      issue.error,
      issueBranch ? source.publishedError : null,
    ].some(
      (error) =>
        error instanceof CommandError && [403, 404].includes(error.status),
    );
  const databaseDetails = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "get",
      database?.id,
    ],
    enabled:
      !history && !baseDenied && !!database && detailMatches && editableBranch,
    queryFn: ({ signal }) => {
      if (!database) throw new Error("Missing database");
      return p.command(rdbCommands.get, { rdbId: database.id }, signal);
    },
  });
  const editBlock =
    database &&
    resolveEditBlock({
      client: device.isSuccess ? "desktop" : "runtime-disconnected",
      database: {
        joined: !!database.my_role,
        readOnly: !database.can_write,
        reviewRequired: database.require_review,
      },
      branch: issueBranch
        ? {
            kind: "issue",
            issueKey: issue.data.identifier,
            title: issue.data.title,
          }
        : { kind: "original" },
      productData: detail.data?.schema === "work_system",
      view: detail.data?.kind !== "table",
    });
  const canEditDescription =
    !history &&
    !created &&
    !baseDenied &&
    detailMatches &&
    editableBranch &&
    databaseDetails.isSuccess &&
    !!databaseDetails.data.my_role &&
    databaseDetails.data.can_write &&
    !databaseDetails.data.sql_setup_required &&
    !editBlock;
  const published = source.published;
  const publishedChanges = useInfiniteQuery({
    queryKey: [
      ...projectKey(p),
      "table-structure-edits",
      published?.threadId,
      published?.dataVersion,
      database?.id,
      described?.schema,
      described?.table,
    ],
    enabled:
      !!published && !!database && !!described && !baseDenied && !created,
    initialPageParam: 0,
    queryFn: async ({ signal, pageParam }) => {
      if (!published || !database || !described)
        throw new Error("Missing table");
      const { page } = await fetchDataPullDiffPage(
        p.command,
        {
          pullRequestId: published.threadId,
          rdb: database.id,
          schema: described.schema,
          table: described.table,
          cursor: pageParam,
          includeConflicts: false,
          includeTableCreates: false,
          includeTableEdits: true,
          includeTableDrops: true,
          includeTableIndexes: true,
          includeColumnDrops: true,
          includeRetainedTypeChanges: true,
          includeRenames: true,
          includeColumnAdds: true,
          includeColumnAlterations: true,
          includeColumnEdits: true,
        },
        signal,
      );
      if (page.dataVersion !== published.dataVersion)
        throw new Error("The pull request has changed.");
      return page;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = publishedChanges;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !publishedChanges.isError)
      void fetchNextPage();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    publishedChanges.isError,
  ]);
  const publishedChangesError =
    issueBranch &&
    !external &&
    !history &&
    !created &&
    published &&
    !publishedChanges.isFetching
      ? publishedChanges.error
      : null;
  const denied =
    baseDenied ||
    (publishedChangesError instanceof CommandError &&
      [403, 404].includes(publishedChangesError.status));
  const publishedEditsReady =
    !issueBranch ||
    external ||
    history ||
    !!created ||
    (source.publishedReady &&
      !branchStructure.loading &&
      (!published ||
        (publishedChanges.isSuccess &&
          !publishedChanges.isFetching &&
          !hasNextPage)));
  const canEdit =
    canEditDescription &&
    !denied &&
    publishedEditsReady &&
    !source.loading &&
    !source.error;
  const [editor, setEditor] = useState<
    | { kind: "add-column" }
    | { kind: "index"; drop?: { name: string; columns: string[] } }
    | { kind: "drop-table" }
    | { kind: "drop-column"; column: string }
    | { kind: "description" | "rename-table" }
    | {
        kind: "column";
        column: string;
        settings?: ColumnSettings;
        columnInfo?: ColumnEditInfo;
        settingsOnly?: boolean;
        canRename?: boolean;
      }
  >();
  // Keep Data/Structure tab selection across transient branch/local rechecks on
  // the same table while resetting to Data on table navigation or branch switch.
  const viewScope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    p.location.id,
    requestedBranch ? undefined : branchId,
  ]);
  const [selectedView, setSelectedView] = useState<{
    scope: string;
    view: TableView;
  }>(() => ({ scope: viewScope, view: "data" }));
  const view: TableView =
    selectedView.scope === viewScope ? selectedView.view : "data";
  // Schema navigation already has the physical table kind. On a device we can
  // overlap the two server reads only after its own Original snapshot arrives.
  const queryClient = useQueryClient();
  const deviceCatalog =
    hasProjectRuntime() &&
    database?.my_role &&
    address &&
    originalBranch &&
    source.snapshot &&
    !source.snapshot.changes.length &&
    address.schema !== "work_system"
      ? queryClient.getQueryData<
          ReturnType<typeof tableCommands.list.output.parse>
        >(tableListKey(p.session, database.id, address.schema))
      : undefined;
  const devicePageHash =
    deviceCatalog?.tables.some(
      (entry) => entry.name === address?.table && entry.kind === "table",
    ) &&
    (!detail.data || detail.data.kind === "table")
      ? source.snapshot?.hash
      : undefined;
  const simpleOriginal =
    !!tableAddress &&
    tableAddress.database === "workspace" &&
    originalBranch &&
    !requestedBranch &&
    !tableAddress.row &&
    !tableAddress.entityLink &&
    (!hasProjectRuntime() || !!devicePageHash) &&
    !p.resourceDeleted &&
    !denied &&
    !unavailable;
  const defaultRows = openingTableRows(
    p,
    address?.schema ?? "",
    address?.table ?? "",
    devicePageHash,
  );
  const savedRows =
    simpleOriginal && detail.isPending && address
      ? readTablePreferences(
          tablePreferencesKey(
            p.session,
            p.session.workspace.id,
            address.schema,
            address.table,
          ),
        )
      : undefined;
  const firstPage = useInfiniteQuery({
    ...defaultRows,
    enabled:
      !!savedRows &&
      !source.checkingDevice &&
      !savedRows.sort &&
      !savedRows.filters.length &&
      view === "data" &&
      p.focused !== false &&
      !list.isError &&
      (!!database || !!originalWorkspaceId),
  });
  const setView = useCallback(
    (next: TableView) => setSelectedView({ scope: viewScope, view: next }),
    [viewScope],
  );
  const schemas = useSchemas(p, canEdit ? database?.id : undefined);
  const editScope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    database?.id,
    branchId,
    address?.schema,
    address?.table,
  ]);
  useEffect(() => {
    setEditor(undefined);
  }, [editScope, canEdit]);
  const { reportNotFound, setTitle } = p;
  const currentName =
    onBranch && described
      ? branchTableName(branchStructure.changes, rdbId, described)?.table
      : undefined;
  const name =
    created?.detail.name ??
    (detailMatches && detail.data
      ? (currentName ?? detail.data.name)
      : undefined);
  const branchReady =
    !requestedBranch || (resolvedBranch.isSuccess && !!resolvedBranch.data);
  const databaseMissing = list.isSuccess && !database;
  useEffect(() => {
    if (denied)
      reportNotFound?.(databaseMissing ? { immediate: true } : undefined);
    else if (
      (created ||
        detailMatches ||
        deletedFromCatalog ||
        (external && history)) &&
      (name ?? address?.table) &&
      branchReady &&
      !waitingForLocal
    )
      setTitle(
        history
          ? `${name ?? address?.table} history`
          : (name ?? address?.table ?? ""),
      );
  }, [
    address?.table,
    branchReady,
    !!created,
    databaseMissing,
    deletedFromCatalog,
    external,
    waitingForLocal,
    denied,
    detailMatches,
    history,
    name,
    reportNotFound,
    setTitle,
  ]);
  if (denied) return <NoAccessState />;
  if (unavailable)
    return <ExternalDatabaseUnavailable displayName={database.display_name} />;
  const addressHeader = (actions?: ReactNode) =>
    address && (
      <FrameHeader>
        <TabHeader
          layout={layout.header}
          path={[
            {
              label: database?.display_name ?? address.database,
              onSelect: () =>
                p.navigate({
                  kind: "database",
                  id: address.database,
                  title: database?.display_name ?? address.database,
                }),
            },
            {
              label: address.schema,
              onSelect: () =>
                p.navigate(schemaLocation(address.database, address.schema)),
            },
          ]}
          actions={actions}
          current={{ label: address.table, icon: <Table2 /> }}
        />
        {actions && layout.header !== "wide" && (
          <FrameHeaderAction>
            <div className="flex items-center gap-1">{actions}</div>
          </FrameHeaderAction>
        )}
      </FrameHeader>
    );
  function loadingScreen() {
    if (history && address)
      return (
        <>
          <FrameHeader>
            <TableHistoryTabHeader
              layout={layout.header}
              tableName={address.table}
            />
          </FrameHeader>
          <TableHistory state="loading" />
        </>
      );
    return (
      <TableScreen
        header={addressHeader(view === "structure" ? <Spinner /> : undefined)}
        databaseName={database?.display_name ?? address?.database ?? ""}
        kind="table"
        columns={[]}
        filters={[]}
        hiddenColumns={[]}
        selectedRowKeys={[]}
        view={view}
        onViewChange={setView}
        browseOnly={view === "structure"}
        structure={{ indexes: [], constraints: [] }}
        content={{ state: "loading" }}
      />
    );
  }
  if (waitingForLocal) return loadingScreen();
  const localError = requestedBranch && source.error;
  const publishedError =
    issueBranch && !external && !history && !created
      ? (source.publishedError ?? publishedChangesError)
      : null;
  const historyButton = database && address && (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label="History"
      onClick={() =>
        p.navigate(
          tableHistoryLocation(database.name, address.schema, address.table),
          { target: "drawer" },
        )
      }
    >
      <History />
    </Button>
  );
  if (
    list.isError ||
    (originalDetail && detail.isError && !missingHistoryTable) ||
    deletedFromCatalog ||
    resolvedBranch.isError ||
    localError ||
    publishedError
  ) {
    const retry = () => {
      if (list.isError) void list.refetch();
      else if (originalDetail && detail.isError) void detail.refetch();
      else if (localError) void source.retry();
      else if (source.publishedError) void source.retryPublished();
      else if (publishedChangesError) {
        void source.retryPublished().then(() => publishedChanges.refetch());
      } else void resolvedBranch.refetch();
    };
    const loadError = (
      <LoadErrorEmpty
        message="Couldn't load table structure."
        error={
          list.error ??
          detail.error ??
          localError ??
          publishedError ??
          resolvedBranch.error
        }
        onRetry={retry}
      />
    );
    if (!database || !address) return loadError;
    // The header comes from the address, so it stays when the structure fails (P-243).
    const actions = (
      <>
        {deletedFromCatalog && external && historyButton}
        <MoreMenu>
          <CopyLinkMenuItem
            location={tableLocation(
              database.name,
              address.schema,
              address.table,
              {
                branch: requestedBranch,
              },
            )}
          />
        </MoreMenu>
      </>
    );
    const header = addressHeader(actions);
    return deletedFromCatalog ? (
      <TableScreen
        header={header}
        kind="table"
        databaseName={database.display_name}
        view="data"
        columns={[]}
        hiddenColumns={[]}
        selectedRowKeys={[]}
        filters={[]}
        structure={{ indexes: [], constraints: [] }}
        content={{ state: "deleted" }}
      />
    ) : (
      <div data-slot="table-screen" className="flex size-full min-h-0 flex-col">
        {header}
        {loadError}
      </div>
    );
  }
  const enumTypes = schemas.data?.enum_types;
  // A table created on the branch has the labels of its enum Columns from the RDB (P-309).
  const table = created
    ? {
        ...created.detail,
        columns: created.detail.columns.map((column) => {
          const labels = enumLabels(enumTypes, column.type);
          return labels ? { ...column, enum_values: labels } : column;
        }),
      }
    : detailMatches
      ? detail.data
      : undefined;
  if (!database || !branchReady) return loadingScreen();
  if (history && address && (table || missingHistoryTable))
    return (
      <OriginalTableHistory
        key={JSON.stringify([p.location.id, branchId])}
        p={p}
        database={database}
        schema={address.schema}
        table={address.table}
        branchId={branchId}
        readOnly={!!table && table.kind !== "table"}
      />
    );
  if (!table) return loadingScreen();
  const commentsButton = (
    <Button
      variant="ghost"
      size="lg"
      aria-label="Comments"
      onClick={() => {
        clearTableRowComment(
          tableRowCommentScope(
            p.session,
            database.name,
            table.schema,
            table.name,
          ),
        );
        p.navigate(
          tableCommentsLocation(database.name, table.schema, table.name),
          { target: "drawer" },
        );
      }}
    >
      <MessageCircle aria-hidden="true" />
      {comments.isSuccess ? comments.data.threadCount : null}
    </Button>
  );
  let editableTable = table.name;
  let tableDescription: string | null = table.description ?? null;
  const branchSchema = onBranch
    ? branchSchemaName(branchStructure.changes, rdbId, table.schema)
    : table.schema;
  const structure = tableStructure(table);
  let branchConstraints = [...table.constraints];
  // Original column name -> current column name on this branch.
  const originalToBranchColumn = new Map<string, string>();
  const branchToOriginalColumn = new Map<string, string>();
  const addedColumns = new Set<string>();
  const publishedList =
    publishedEditsReady && publishedChanges.isSuccess
      ? publishedChanges.data.pages.flatMap((page) => page.changes)
      : [];
  const localList = source.snapshot?.changes ?? [];
  const localIds = new Set(localList.map((change) => change.id));
  const edits = [
    ...publishedList.filter((change) => !localIds.has(change.id)),
    ...localList,
  ];
  const deleted = (
    <div className="space-y-2 p-4">
      <p>
        {issueBranch
          ? "This table is deleted on this issue branch."
          : "This table is deleted in your local changes."}
      </p>
      <Button
        variant="outline"
        onClick={() =>
          p.navigate(changesLocation(database.name, changesBranch))
        }
      >
        Local changes
      </Button>
    </div>
  );
  const canEditStructure = canEdit;
  if (publishedEditsReady && !branchSchema) return deleted;
  const schemaTrace = traceSchemaRenames(branchStructure.changes, rdbId);
  const seenSchemas = new Set([
    table.schema,
    ...(branchSchema ? [branchSchema] : []),
    ...(schemaTrace.currentToState.get(branchSchema ?? table.schema)
      ?.chainNames ?? []),
    ...(schemaTrace.renamedAway.get(table.schema)?.chainNames ?? []),
  ]);
  const seenTables = new Set([table.name]);
  let targetOid: number | undefined;
  for (const change of edits) {
    if (
      change.op !== "structure" ||
      !("tableName" in change) ||
      !change.tableName ||
      !seenSchemas.has(change.schemaName) ||
      !seenTables.has(change.tableName)
    )
      continue;
    const oid =
      change.before &&
      typeof change.before === "object" &&
      "relationOid" in change.before &&
      typeof change.before.relationOid === "number"
        ? change.before.relationOid
        : undefined;
    if (oid === undefined || (targetOid !== undefined && oid !== targetOid))
      continue;
    targetOid ??= oid;
    if (
      publishedEditsReady &&
      recordedTableDrop.safeParse(change).success &&
      onBranch
    )
      return deleted;
    const indexEdit = recordedTableIndex.safeParse(change);
    if (indexEdit.success) {
      const { before, after } = indexEdit.data;
      if (before.index)
        structure.indexes = structure.indexes.filter(
          (i) => i.name !== before.index?.name,
        );
      if (after.index)
        structure.indexes = [
          ...structure.indexes,
          { ...after.index, unique: false, method: "btree" },
        ];
    }
    const dropped = recordedColumnDrop.safeParse(change);
    if (dropped.success) {
      const droppedName = dropped.data.before.column.name;
      addedColumns.delete(droppedName);
      const origin = branchToOriginalColumn.get(droppedName) ?? droppedName;
      branchToOriginalColumn.delete(droppedName);
      originalToBranchColumn.delete(origin);
      structure.columns = structure.columns.filter(
        (c) => c.name !== droppedName,
      );
      branchConstraints = branchConstraints.filter(
        (c) => !c.columns.includes(droppedName),
      );
    }
    const restored = recordedColumnRestore.safeParse(change);
    if (restored.success) {
      const c = restored.data.after.column;
      structure.columns.push({
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        defaultValue: c.defaultValue ?? undefined,
        description: c.description ?? undefined,
      });
    }
    const addition = recordedColumnAdd.safeParse(change);
    if (addition.success) {
      const c = addition.data.after.column;
      addedColumns.add(c.name);
      if (c.references)
        branchConstraints.push({
          name: `${change.tableName}_${c.name}_fkey`,
          kind: "foreign key",
          definition: "",
          columns: [c.name],
          references: {
            schema: c.references.schema,
            table: c.references.table,
            columns: [c.references.column],
            on_delete: c.references.onDelete,
            on_update: "NO ACTION",
          },
        });
      structure.columns.push({
        name: c.name,
        type: c.type,
        defaultValue: c.defaultValue.trim() || undefined,
        references: c.references,
        nullable: c.nullable,
        unique: c.unique,
        primaryKey: c.primaryKey,
      });
    }
    const alteration = recordedColumnAlteration.safeParse(change);
    if (alteration.success) {
      const next = alteration.data.after.column;
      const column = structure.columns.find((c) => c.name === next.name);
      if (column) {
        column.defaultValue = next.defaultValue ?? undefined;
        column.nullable = next.nullable;
      }
    }
    const typeChange = recordedColumnTypeChange.safeParse(change);
    const narrowed = recordedColumnNarrow.safeParse(change);
    const nextType =
      typeChange.data?.after.column ?? narrowed.data?.after.column;
    if (nextType) {
      const column = structure.columns.find((c) => c.name === nextType.name);
      if (column) column.type = nextType.type;
      continue;
    }
    const comment = recordedTableComment.safeParse(change);
    if (comment.success) {
      const { before, after } = comment.data;
      if (
        before.relationOid === after.relationOid &&
        before.definitionHash === after.definitionHash &&
        before.column?.name === after.column?.name &&
        before.column?.number === after.column?.number &&
        before.column?.tableDescription === after.column?.tableDescription
      ) {
        if (after.column) {
          const column = structure.columns.find(
            (c) => c.name === after.column?.name,
          );
          if (column) column.description = after.description ?? undefined;
        } else {
          tableDescription = after.description;
        }
        continue;
      }
    }
    const rename = parsedRename(change);
    if (!rename) continue;
    if (rename.before.columnNumber === undefined) {
      editableTable = rename.after.name;
      seenTables.add(rename.after.name);
    } else {
      const origin =
        branchToOriginalColumn.get(rename.before.name) ?? rename.before.name;
      branchToOriginalColumn.delete(rename.before.name);
      branchToOriginalColumn.set(rename.after.name, origin);
      originalToBranchColumn.set(origin, rename.after.name);
      const column = structure.columns.find(
        (column) => column.name === rename.before.name,
      );
      if (column) column.name = rename.after.name;
      branchConstraints = branchConstraints.map((constraint) =>
        constraint.columns.includes(rename.before.name)
          ? {
              ...constraint,
              columns: constraint.columns.map((name) =>
                name === rename.before.name ? rename.after.name : name,
              ),
            }
          : constraint,
      );
    }
  }
  structure.constraints = branchConstraints;
  // The grid reads the branch's table by its branch name with its recorded columns.
  const resolvedTableName =
    editableTable !== table.name
      ? editableTable
      : (currentName ?? editableTable);
  const displaySchema = branchSchema ?? table.schema;
  const displayTable = publishedEditsReady
    ? resolvedTableName
    : (currentName ?? address?.table ?? table.name);
  const branchTable =
    onBranch && !created && publishedEditsReady && branchSchema
      ? {
          schema: branchSchema,
          name: resolvedTableName,
          columnNames: originalToBranchColumn,
          constraints: branchConstraints,
          columns: structure.columns.map((column) => {
            const originalColumn = addedColumns.has(column.name)
              ? undefined
              : table.columns.find(
                  (c) =>
                    c.name ===
                    (branchToOriginalColumn.get(column.name) ?? column.name),
                );
            // A Column added or retyped on the branch takes the labels of the RDB enum it names (P-309).
            const enumValues =
              originalColumn?.type === column.type
                ? originalColumn.enum_values
                : enumLabels(enumTypes, column.type);
            return {
              name: column.name,
              type: column.type,
              default_value: column.defaultValue ?? null,
              nullable: column.nullable ?? true,
              primary_key: !!column.primaryKey,
              unique: !!column.unique,
              description: column.description ?? null,
              ...(enumValues ? { enum_values: enumValues } : {}),
            };
          }),
        }
      : undefined;
  const headerActions = (
    <>
      {!created && commentsButton}
      {!created && historyButton}
      <MoreMenu>
        <DropdownMenuItem
          disabled={
            unavailable ||
            !publishedEditsReady ||
            (!!requestedBranch && !issueBranch) ||
            (branchId !== "original" && !issueBranch)
          }
          onClick={() =>
            openSqlEditor(p.navigate, p.session, {
              rdb: database.name,
              sql: tableSelectSql(displaySchema, displayTable),
              branch: branchId,
            })
          }
        >
          <CodeXmlIcon aria-hidden />
          Open in SQL editor
        </DropdownMenuItem>
        <CopyLinkMenuItem
          location={tableLocation(database.name, table.schema, table.name, {
            branch: requestedBranch,
          })}
        />
        {!created && table.kind === "table" && (
          <TableStructureMenuItems
            block={editBlock}
            descriptionHint={
              databaseDetails.data?.sql_setup_required
                ? SQL_SETUP_REQUIRED_MESSAGE
                : !editableBranch
                  ? "Choose an issue to edit"
                  : canEditDescription
                    ? undefined
                    : "Editing is unavailable."
            }
            onRename={
              canEditStructure
                ? () => setEditor({ kind: "rename-table" })
                : undefined
            }
            onDelete={
              canEditStructure
                ? () => setEditor({ kind: "drop-table" })
                : undefined
            }
            onEditDescription={
              canEditStructure
                ? () => setEditor({ kind: "description" })
                : undefined
            }
          />
        )}
      </MoreMenu>
    </>
  );
  const scope = tablePreferencesKey(
    p.session,
    database.id,
    table.schema,
    table.name,
  );
  return (
    <OriginalTableData
      key={JSON.stringify([p.location.id, scope, branchId, created?.ref])}
      view={view}
      onViewChange={setView}
      branchId={branchId}
      scope={scope}
      databaseSlug={database.name}
      simpleOriginal={simpleOriginal}
      devicePageHash={devicePageHash}
      openedPage={firstPage.isFetchedAfterMount && firstPage.isSuccess}
      createdTable={created?.ref}
      rowValues={tableAddress?.row}
      entityLink={tableAddress?.entityLink}
      branchKey={requestedBranch}
      p={p}
      rdb={database.id}
      database={database}
      detail={table}
      branchTable={branchTable}
      branchReady={publishedEditsReady}
      branchChanges={branchStructure.changes}
      structure={{
        ...structure,
        ...(canEditStructure && {
          onCreateIndex: () => setEditor({ kind: "index" }),
          onDropIndex: (index) => setEditor({ kind: "index", drop: index }),
          onAddColumn: () => setEditor({ kind: "add-column" }),
          onDeleteColumn: (column: string) =>
            setEditor({ kind: "drop-column", column }),
          onEditColumn: (column: string) => {
            const current = structure.columns.find((c) => c.name === column);
            const isAdded = addedColumns.has(column);
            const addedDefault = current?.defaultValue?.trim() || null;
            const settings =
              current?.nullable !== undefined &&
              (table.columns.some(
                (c) =>
                  c.name === (branchToOriginalColumn.get(column) ?? column),
              ) ||
                isAdded)
                ? {
                    defaultValue: isAdded
                      ? addedDefault !== null &&
                        /^generated by default as identity$/i.test(addedDefault)
                        ? null
                        : addedDefault
                      : (current.defaultValue ?? null),
                    nullable: current.nullable,
                  }
                : undefined;
            const columnInfo: ColumnEditInfo = {
              type: current?.type ?? "text",
              defaultValue: settings
                ? settings.defaultValue
                : (current?.defaultValue ?? null),
              nullable: settings
                ? settings.nullable
                : (current?.nullable ?? true),
              primaryKey: !!current?.primaryKey,
              unique: !!current?.unique,
              description: current?.description ?? null,
              references: columnReference(current),
              settingsEditable: !!settings,
              typeEditable: !!settings && !isAdded,
            };
            setEditor({
              kind: "column",
              column,
              settings,
              columnInfo,
              ...(isAdded && { canRename: false }),
            });
          },
        }),
      }}
      header={
        <>
          {canEdit &&
            editor?.kind === "add-column" &&
            (schemas.isError ? (
              <LoadErrorAlert
                message="Couldn't load schemas"
                onRetry={() => void schemas.refetch()}
              />
            ) : schemas.data ? (
              <NewTableDialog
                p={p}
                rdb={database.id}
                branch={branchId}
                schema={displaySchema}
                schemas={schemas.data.schemas.map((s) => s.name)}
                branchChanges={branchStructure.changes}
                allowed
                addToTable={editableTable}
                close={() => setEditor(undefined)}
              />
            ) : (
              <ItemListSkeleton />
            ))}
          {editor?.kind === "index" && canEdit && (
            <IndexDialog
              key={editScope}
              p={p}
              rdb={database.id}
              branch={branchId}
              schema={displaySchema}
              table={editableTable}
              columns={structure.columns.map((c) => c.name)}
              drop={editor.drop}
              close={() => setEditor(undefined)}
              saved={() => {
                setEditor(undefined);
                p.navigate(changesLocation(database.name, changesBranch));
              }}
            />
          )}
          {(editor?.kind === "drop-table" || editor?.kind === "drop-column") &&
            canEdit && (
              <DropDialog
                column={
                  editor.kind === "drop-column" ? editor.column : undefined
                }
                key={editScope}
                p={p}
                rdb={database.id}
                branch={branchId}
                schema={displaySchema}
                table={editableTable}
                close={() => setEditor(undefined)}
                saved={() => {
                  setEditor(undefined);
                  p.navigate(changesLocation(database.name, changesBranch));
                }}
              />
            )}
          {editor &&
            editor.kind !== "add-column" &&
            editor.kind !== "index" &&
            editor.kind !== "drop-table" &&
            editor.kind !== "drop-column" &&
            canEdit && (
              <EditTableDescriptionDialog
                key={editScope}
                p={p}
                rdb={database.id}
                branch={branchId}
                schema={displaySchema}
                table={editableTable}
                edit={editor}
                initialDescription={
                  editor.kind === "column"
                    ? (structure.columns.find((c) => c.name === editor.column)
                        ?.description ?? null)
                    : editor.kind === "description"
                      ? tableDescription
                      : null
                }
                columnSettings={
                  editor.kind === "column" ? editor.settings : undefined
                }
                columnInfo={
                  editor.kind === "column" ? editor.columnInfo : undefined
                }
                close={() => setEditor(undefined)}
              />
            )}
          <FrameHeader>
            <TabHeader
              layout={layout.header}
              path={[
                {
                  label: database.display_name,
                  onSelect: () =>
                    p.navigate({
                      kind: "database",
                      id: database.name,
                      title: database.display_name,
                    }),
                },
                {
                  label: displaySchema,
                  onSelect: () =>
                    p.navigate(
                      schemaLocation(
                        database.name,
                        displaySchema,
                        created || displaySchema !== table.schema
                          ? requestedBranch
                          : undefined,
                      ),
                    ),
                },
              ]}
              actions={headerActions}
              current={{ label: displayTable, icon: <Table2 /> }}
            />
            {layout.header !== "wide" && (
              <FrameHeaderAction>
                <div className="flex items-center gap-1">{headerActions}</div>
              </FrameHeaderAction>
            )}
          </FrameHeader>
        </>
      }
    />
  );
}
