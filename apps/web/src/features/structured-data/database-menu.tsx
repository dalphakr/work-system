import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import {
  type StructuredDataLocation,
  StructuredDataMenu,
} from "@work-system/ui/patterns/structured-data/structured-data-menu";
import type {
  DatabaseSummary,
  SchemaTable,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../../clipboard";
import type { OpenTarget, ScreenLocation, SidebarProps } from "../../feature";
import { locationUrl } from "../../location-url";
import { branchSchemaName, originalTableName } from "./branch-names";
import { ConnectDatabaseDialog } from "./connect-database";
import { deviceSchemas } from "./created-schema";
import { useBranchSelector } from "./data-branch";
import {
  databaseSettingsLocation,
  entitiesLocation,
  metricsLocation,
  readSchemaAddress,
  readTableAddress,
  schemaCommentsLocation,
  schemaLocation,
  tableCommentsLocation,
  tableLocation,
} from "./location";
import { NewSchemaDialog } from "./new-schema-dialog";
import { NewTableDialog } from "./new-table-dialog";
import {
  mergeSchemaTables,
  SQL_SETUP_REQUIRED_MESSAGE,
} from "./new-table-helpers";
import { useWithPublishedStructure } from "./published-structure";
import { useDatabases, useSchemas, useTables } from "./queries";
import { useSchemaBranch } from "./schema-branch";
import { DeleteSchemaDialog, RenameSchemaDialog } from "./schema-edit-dialogs";
import { useSidebarChoice } from "./sidebar-choice";
import {
  openSqlEditor,
  readSqlEditorAddress,
  sqlEditorLocation,
  tableSelectSql,
} from "./sql-editor-location";

const EXTERNAL_STRUCTURE_HINT =
  "Structure changes to external databases aren't available yet.";

const openTargets: Record<OpenMenuTarget, OpenTarget | undefined> = {
  default: undefined,
  "new-tab": "new-tab",
  split: "split",
  drawer: "drawer",
  floating: "floating",
};

/** The Structured Data place of the active tab, by database name or id as its address has it. */
function tabPlace(location: ScreenLocation) {
  if (location.kind === "database" && location.id)
    return { database: location.id };
  if (location.kind === "database-sql-editor") {
    const database = readSqlEditorAddress(location.id)?.[0];
    return database ? { database, kind: "sql-editor" as const } : undefined;
  }
  if (
    (location.kind === "database-entities" ||
      location.kind === "database-metrics") &&
    location.id
  )
    return {
      database: location.id,
      kind:
        location.kind === "database-entities"
          ? ("entities" as const)
          : ("metrics" as const),
    };
  if (location.kind === "database-schema") {
    const address = readSchemaAddress(location.id);
    return address ? { database: address[0], schema: address[1] } : undefined;
  }
  if (location.kind === "database-table") {
    const address = readTableAddress(location.id);
    return address
      ? {
          database: address.database,
          schema: address.schema,
          table: address.table,
        }
      : undefined;
  }
}

function selectedLocation(
  location: ScreenLocation,
  database: RdbSummary | undefined,
): StructuredDataLocation | undefined {
  const place = tabPlace(location);
  if (!place || !database) return;
  const name = database.name;
  if ("table" in place && place.table)
    return {
      kind: "table",
      database: name,
      schema: place.schema,
      table: place.table,
    };
  if ("schema" in place && place.schema)
    return { kind: "schema", database: name, schema: place.schema };
  if ("kind" in place && place.kind)
    return { kind: place.kind, database: name };
  return { kind: "database", database: name };
}

export function DatabaseMenu(p: SidebarProps) {
  const list = useDatabases(p);
  const rdbs = list.data?.rdbs ?? [];
  const { client, selector } = useBranchSelector({ p });
  const { choice, chooseDatabase, chooseSchema } = useSidebarChoice(p.session);
  const queryClient = useQueryClient();
  // The sidebar has no frame of its own, so copy failures get their own notices (P-257).
  const [notices] = useState(() => createToastManager());
  function copy(text: string, failure: string) {
    copyText(text).catch(() => notices.add({ type: "error", title: failure }));
  }
  const place = tabPlace(p.location);
  const tabDatabase = place
    ? rdbs.find(
        (rdb) => rdb.name === place.database || rdb.id === place.database,
      )
    : undefined;

  // Opening a table, schema, or database place elsewhere moves the menu to it.
  // A kept choice wins over the tab restored when the app opens, and choosing
  // in the menu is not undone until the active tab moves to another place.
  const tabSchema = place && "schema" in place ? place.schema : undefined;
  const placeKey = JSON.stringify(place ?? null);
  const followedPlace = useRef(choice.rdbId ? placeKey : undefined);
  useEffect(() => {
    if (!tabDatabase || followedPlace.current === placeKey) return;
    followedPlace.current = placeKey;
    chooseDatabase(tabDatabase.id);
    if (tabSchema) chooseSchema(tabDatabase.id, tabSchema);
  }, [placeKey, tabDatabase, tabSchema, chooseDatabase, chooseSchema]);

  // A kept RDB that was deleted or whose access was revoked falls back to the first one.
  const database =
    rdbs.find((rdb) => rdb.id === choice.rdbId) ?? tabDatabase ?? rdbs[0];
  const available = database?.status === "available";
  const details = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "get",
      database?.id,
    ],
    queryFn: ({ signal }) => {
      if (!database) throw new Error("Missing database");
      return p.command(rdbCommands.get, { rdbId: database.id }, signal);
    },
    enabled: !!database,
  });
  const schemas = useSchemas(p, available ? database.id : undefined);
  const branch = useSchemaBranch(p, database?.my_role ? database : undefined);
  // Sidebar addresses need the verified Issue key even during a background reread.
  const issueKey = branch.issue.isSuccess
    ? branch.issue.data.identifier
    : undefined;
  // The Issue's open pull request still holds what an upload took off the device.
  const { changes } = useWithPublishedStructure(
    p,
    database?.my_role ? database.id : undefined,
    branch.id,
    branch.changes,
  );
  // Do not show branch-only entries before their Issue address is available.
  const branchChanges = branch.id === "original" || issueKey ? changes : [];
  const rdbId = database?.id ?? "";
  // Original schemas go by their branch names; a deleted one stays listed (08 DV-01).
  const originalSchemas = new Map(
    (schemas.data?.schemas ?? []).map((entry) => [
      branchSchemaName(branchChanges, rdbId, entry.name) ?? entry.name,
      entry.name,
    ]),
  );
  // A renamed or deleted schema takes no new tables on its branch (DE-07).
  const unchangedSchemas = [...originalSchemas].flatMap(([name, original]) =>
    branchSchemaName(branchChanges, rdbId, original) === name ? [name] : [],
  );
  const proposed = database
    ? deviceSchemas(branchChanges, database.id)
    : new Map();
  for (const name of originalSchemas.keys()) proposed.delete(name);
  const schemaNames = [...originalSchemas.keys(), ...proposed.keys()].toSorted(
    (a, b) => Number(a === "work_system") - Number(b === "work_system"),
  );
  const keptSchema = database ? choice.schemas[database.id] : undefined;
  const followedKeptSchema = keptSchema
    ? (branchSchemaName(branchChanges, rdbId, keptSchema) ?? keptSchema)
    : undefined;
  const schemaName =
    (followedKeptSchema && schemaNames.includes(followedKeptSchema)
      ? followedKeptSchema
      : undefined) ??
    (schemaNames.includes("public") ? "public" : schemaNames[0]);
  const originalSchema = schemaName && originalSchemas.get(schemaName);
  const isOriginalSchema =
    !!schemaName && unchangedSchemas.includes(schemaName);
  const schemaDeleted =
    !!originalSchema && !branchSchemaName(branchChanges, rdbId, originalSchema);
  const tables = useTables(
    p,
    available ? database.id : undefined,
    originalSchema || undefined,
  );
  const visibleTables: SchemaTable[] | undefined =
    schemaName && (tables.data || proposed.has(schemaName))
      ? mergeSchemaTables(
          originalSchema || schemaName,
          tables.data?.tables ?? [],
          branchChanges,
        ).map((table) =>
          schemaDeleted ? { ...table, branchStatus: "deleted" } : table,
        )
      : undefined;

  const join = useMutation({
    mutationFn: (rdbId: string) => p.command(rdbCommands.join, { rdbId }),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
      }),
  });
  const [dialog, setDialog] = useState<
    | { kind: "connect" }
    | { kind: "schema"; scope: string }
    | { kind: "table"; scope: string; schema: string }
    | {
        kind: "rename-schema" | "delete-schema";
        scope: string;
        schema: string;
      }
  >();
  const dialogScope = JSON.stringify([database?.id, branch.id]);

  const structureEditHint =
    database?.kind === "postgres"
      ? EXTERNAL_STRUCTURE_HINT
      : details.data?.sql_setup_required
        ? SQL_SETUP_REQUIRED_MESSAGE
        : undefined;
  const summaries: DatabaseSummary[] = rdbs.map((rdb) => {
    const chosen = rdb.id === database?.id;
    return {
      name: rdb.name,
      displayName: rdb.display_name,
      source: { kind: rdb.kind === "postgres" ? "postgres" : "built-in" },
      visibility: rdb.visibility,
      joined: rdb.my_role !== null,
      reviewRequired: rdb.require_review,
      readOnly: !rdb.can_write,
      unavailable: rdb.status === "unavailable",
      schemasFailed: chosen && schemas.isError,
      structureEditHint: chosen ? structureEditHint : undefined,
      schemas: chosen
        ? schemaNames.map((name) => {
            const original = originalSchemas.get(name);
            const deleted =
              !!original && !branchSchemaName(branchChanges, rdbId, original);
            return {
              name,
              locked: rdb.kind === "builtin" && name === "work_system",
              tables: name === schemaName ? (visibleTables ?? []) : [],
              // Badges for the branch's schema changes (08 DV-01, P-282).
              branchStatus: deleted
                ? ("deleted" as const)
                : original === undefined
                  ? ("added" as const)
                  : original !== name
                    ? ("renamed" as const)
                    : undefined,
              previousName:
                original !== undefined && original !== name && !deleted
                  ? original
                  : undefined,
            };
          })
        : [],
    };
  });

  const toScreen = (location: StructuredDataLocation): ScreenLocation => {
    const rdb = rdbs.find((entry) => entry.name === location.database);
    switch (location.kind) {
      case "database":
        return {
          kind: "database",
          id: location.database,
          title: rdb?.display_name,
        };
      case "sql-editor":
        return sqlEditorLocation(location.database);
      case "entities":
        return entitiesLocation(location.database);
      case "metrics":
        return metricsLocation(location.database);
      case "schema":
        return schemaLocation(
          location.database,
          location.schema,
          proposed.has(location.schema) ||
            originalSchemas.get(location.schema) !== location.schema
            ? issueKey
            : undefined,
        );
      case "table": {
        const added =
          location.schema === schemaName &&
          visibleTables?.some(
            (table) =>
              table.name === location.table && table.branchStatus === "added",
          );
        const original = originalTableName(branchChanges, rdbId, location);
        // Only the branch knows a new or renamed table's address.
        const branched =
          added ||
          original.schema !== location.schema ||
          original.table !== location.table;
        return tableLocation(
          location.database,
          location.schema,
          location.table,
          branched && issueKey ? { branch: issueKey } : undefined,
        );
      }
    }
  };
  const canManage =
    database?.my_role === "owner" || database?.my_role === "admin";

  return (
    <>
      <StructuredDataMenu
        client={client}
        branchSelector={{
          ...selector,
          onOpenProjects: () => p.navigate({ kind: "projects" }),
          onOpenDatabaseSettings:
            database && canManage
              ? () => p.navigate(databaseSettingsLocation(database.name))
              : undefined,
        }}
        state={list.isPending ? "loading" : list.isError ? "error" : "ready"}
        databases={summaries}
        canConnectDatabase
        database={database?.name}
        onDatabaseChange={(name) => {
          const rdb = rdbs.find((entry) => entry.name === name);
          if (rdb) chooseDatabase(rdb.id);
        }}
        schema={schemaName}
        onSchemaChange={(name) => database && chooseSchema(database.id, name)}
        schemasState={available && schemas.isPending ? "loading" : "ready"}
        tablesState={
          tables.isError ? "error" : visibleTables ? "ready" : "loading"
        }
        onRetryTables={() => void tables.refetch()}
        selected={selectedLocation(p.location, tabDatabase)}
        onOpen={(location, target) =>
          p.navigate(toScreen(location), { target: openTargets[target] })
        }
        onKeep={(location) => p.keepOpen?.(toScreen(location))}
        onCopyLink={(location) =>
          copy(locationUrl(toScreen(location)).href, "Couldn't copy link.")
        }
        onTableAction={(action, location) => {
          if (action === "open-in-sql-editor")
            openSqlEditor(p.navigate, p.session, {
              rdb: location.database,
              sql: tableSelectSql(location.schema, location.table),
              branch: branch.id ?? "original",
            });
          else if (action === "comments")
            p.navigate(
              tableCommentsLocation(
                location.database,
                location.schema,
                location.table,
              ),
              { target: "drawer" },
            );
          else
            copy(
              `${location.schema}.${location.table}`,
              "Couldn't copy the table name.",
            );
        }}
        onSchemaAction={(action, location) => {
          if (action === "new-table")
            setDialog({
              kind: "table",
              scope: dialogScope,
              schema: location.schema,
            });
          else if (action === "comments")
            p.navigate(
              schemaCommentsLocation(location.database, location.schema),
              { target: "drawer" },
            );
          else
            setDialog({
              kind: action === "rename" ? "rename-schema" : "delete-schema",
              scope: dialogScope,
              schema: location.schema,
            });
        }}
        onNewSchema={() => setDialog({ kind: "schema", scope: dialogScope })}
        onConnectDatabase={() => setDialog({ kind: "connect" })}
        onRetry={() => void list.refetch()}
        onRetrySchemas={() => void schemas.refetch()}
        onJoinDatabase={(name) => {
          const rdb = rdbs.find((entry) => entry.name === name);
          if (rdb) join.mutate(rdb.id);
        }}
        schemaComments={isOriginalSchema}
        schemaEdits={
          database?.kind === "builtin" && originalSchema && !schemaDeleted
            ? { rename: true, delete: true }
            : undefined
        }
      />
      {dialog?.kind === "connect" && (
        <ConnectDatabaseDialog
          p={p}
          close={() => setDialog(undefined)}
          onConnected={chooseDatabase}
        />
      )}
      {dialog?.kind === "schema" &&
        dialog.scope === dialogScope &&
        database &&
        branch.id && (
          <NewSchemaDialog
            key={dialogScope}
            p={p}
            rdb={database.id}
            branch={branch.id}
            close={() => setDialog(undefined)}
            saved={(name) => {
              chooseSchema(database.id, name);
              setDialog(undefined);
            }}
          />
        )}
      {dialog?.kind === "table" &&
        dialog.scope === dialogScope &&
        database &&
        branch.id && (
          <NewTableDialog
            key={JSON.stringify([dialogScope, dialog.schema])}
            p={p}
            rdb={database.id}
            branch={branch.id}
            schema={dialog.schema}
            schemas={schemas.data?.schemas.map((entry) => entry.name) ?? []}
            branchChanges={branchChanges}
            allowed={
              !!branch.branch &&
              details.isSuccess &&
              !structureEditHint &&
              !branch.issue.isFetching
            }
            close={() => setDialog(undefined)}
          />
        )}
      {dialog?.kind === "rename-schema" &&
        dialog.scope === dialogScope &&
        database &&
        branch.id && (
          <RenameSchemaDialog
            key={JSON.stringify([dialogScope, dialog.schema])}
            p={p}
            rdb={database.id}
            branch={branch.id}
            schema={dialog.schema}
            close={() => setDialog(undefined)}
            saved={(name) => {
              chooseSchema(database.id, name);
              setDialog(undefined);
            }}
          />
        )}
      {dialog?.kind === "delete-schema" &&
        dialog.scope === dialogScope &&
        database &&
        branch.id && (
          <DeleteSchemaDialog
            key={JSON.stringify([dialogScope, dialog.schema])}
            p={p}
            rdb={database.id}
            branch={branch.id}
            schema={dialog.schema}
            close={() => setDialog(undefined)}
            saved={() => setDialog(undefined)}
          />
        )}
      <Toaster toastManager={notices} />
    </>
  );
}
