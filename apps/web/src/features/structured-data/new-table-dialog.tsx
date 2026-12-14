import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import {
  alterTable,
  calculatedColumnAdd,
} from "@work-system/protocol/table-column-add";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  ColumnDialogContent,
  type ColumnDraft,
  NewTableDialogContent,
  type ReferenceLoadState,
} from "@work-system/ui/screens/structured-data/table-dialogs";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandError } from "../../api";
import { LocalCommandError } from "../local/client";
import type { Connection } from "../projects/data";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import { branchSchemaName, branchTableName } from "./branch-names";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  prepareTableCreate,
  recordDeviceChanges,
} from "./device-edits";
import { columnTypeOptions } from "./enum-types";
import {
  applyTableCreateError,
  buildReferenceTargets,
  defaultNewTableColumns,
  formatReferenceTableLabel,
  type OriginalReferenceTable,
  parseNewTableDraft,
  referenceTargetKey,
} from "./new-table-helpers";
import { useSchemas } from "./queries";
import { recordFailureReason } from "./row-action-failure";

function clearEditedErrors(
  previous: readonly ColumnDraft[],
  next: readonly ColumnDraft[],
): ColumnDraft[] {
  const byId = new Map(previous.map((column) => [column.id, column]));
  return next.map((column) => {
    const old = byId.get(column.id);
    if (!column.error || !old) return column;
    const unchanged =
      old.name === column.name &&
      old.type === column.type &&
      old.defaultValue === column.defaultValue &&
      old.primaryKey === column.primaryKey &&
      old.nullable === column.nullable &&
      old.unique === column.unique &&
      old.references?.table === column.references?.table &&
      old.references?.schema === column.references?.schema &&
      old.references?.tableName === column.references?.tableName &&
      old.references?.column === column.references?.column &&
      old.references?.onDelete === column.references?.onDelete;
    if (unchanged) return column;
    const { error: _, ...clean } = column;
    return clean;
  });
}

export function NewTableDialog({
  p,
  rdb,
  branch,
  schema,
  schemas,
  branchChanges,
  allowed,
  addToTable,
  close,
}: {
  p: Connection;
  rdb: string;
  branch: string;
  schema: string;
  schemas: readonly string[];
  branchChanges?: readonly Change[];
  allowed: boolean;
  addToTable?: string;
  close: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [columns, setColumns] = useState<ColumnDraft[]>(() =>
    addToTable
      ? [
          {
            id: "new",
            name: "",
            type: "text",
            defaultValue: "",
            nullable: true,
            primaryKey: false,
            unique: false,
          },
        ]
      : defaultNewTableColumns(),
  );
  const [createError, setCreateError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [referenceRequested, setReferenceRequested] = useState(false);
  const client = useQueryClient();
  const schemaList = useSchemas(p, rdb);
  const active = useRef(false);
  const writing = useRef(false);
  const pending = useRef<Parameters<typeof recordDeviceChanges>[0] | undefined>(
    undefined,
  );
  const hasWorkSystemSchema = schemas.includes("work_system");
  const userSchemas = useMemo(
    () => schemas.filter((entry) => entry !== "work_system"),
    [schemas],
  );

  useLayoutEffect(() => {
    active.current = allowed;
    return () => {
      active.current = false;
    };
  }, [allowed]);

  const localChangesQuery = useQuery({
    queryKey: [...projectKey(p), "new-table-local-changes", rdb, branch],
    enabled: allowed && referenceRequested,
    gcTime: 0,
    retry: false,
    queryFn: () => deviceSnapshot(deviceScope(p.session, rdb, branch)),
  });

  const tableListQueries = useQueries({
    queries:
      allowed && referenceRequested
        ? userSchemas.map((schemaName) => ({
            queryKey: [
              "rdb",
              p.session.workspace.id,
              p.session.member.id,
              "tables",
              rdb,
              { scope: "new-table-reference" },
              schemaName,
            ] as const,
            gcTime: 0,
            retry: false,
            queryFn: ({ signal }: { signal: AbortSignal }) =>
              p.command(
                tableCommands.list,
                { rdb, schema: schemaName },
                signal,
              ),
          }))
        : [],
  });

  const effectiveChanges = useMemo(() => {
    const local =
      localChangesQuery.status === "success"
        ? localChangesQuery.data.changes
        : [];
    if (!branchChanges?.length) return local;
    if (!local.length) return [...branchChanges];
    const localIds = new Set(local.map((c) => c.id));
    return [...branchChanges.filter((c) => !localIds.has(c.id)), ...local];
  }, [branchChanges, localChangesQuery.status, localChangesQuery.data]);

  const confirmedOriginalTables: {
    key: string;
    schema: string;
    table: string;
    originalSchema: string;
    originalTable: string;
    schemaIndex: number;
  }[] = [];
  const confirmedOriginalByKey = new Map<
    string,
    {
      schema: string;
      table: string;
      originalSchema: string;
      originalTable: string;
      schemaIndex: number;
    }
  >();
  for (let i = 0; i < userSchemas.length; i += 1) {
    const origSchemaName = userSchemas[i];
    const query = tableListQueries[i];
    if (!origSchemaName || query?.status !== "success") continue;
    const shownSchema = branchSchemaName(effectiveChanges, rdb, origSchemaName);
    if (!shownSchema) continue;
    for (const entry of query.data.tables) {
      if (entry.kind !== "table") continue;
      const branched = branchTableName(effectiveChanges, rdb, {
        schema: origSchemaName,
        table: entry.name,
      });
      if (!branched) continue;
      const key = referenceTargetKey(branched.schema, branched.table);
      if (confirmedOriginalByKey.has(key)) continue;
      confirmedOriginalByKey.set(key, {
        schema: branched.schema,
        table: branched.table,
        originalSchema: origSchemaName,
        originalTable: entry.name,
        schemaIndex: i,
      });
      confirmedOriginalTables.push({
        key,
        schema: branched.schema,
        table: branched.table,
        originalSchema: origSchemaName,
        originalTable: entry.name,
        schemaIndex: i,
      });
    }
  }

  const selectedOriginalTables: {
    key: string;
    schema: string;
    table: string;
    originalSchema: string;
    originalTable: string;
    schemaIndex: number;
  }[] = [];
  const selectedOriginalKeys = new Set<string>();
  for (const column of columns) {
    const refKey = column.references?.table;
    if (!refKey || selectedOriginalKeys.has(refKey)) continue;
    const target = confirmedOriginalByKey.get(refKey);
    if (!target) continue;
    selectedOriginalKeys.add(refKey);
    selectedOriginalTables.push({ key: refKey, ...target });
  }

  const describeQueries = useQueries({
    queries: allowed
      ? selectedOriginalTables.map((target) => ({
          queryKey: [
            "rdb",
            p.session.workspace.id,
            p.session.member.id,
            "describe",
            rdb,
            { scope: "new-table-reference" },
            target.originalSchema,
            target.originalTable,
          ] as const,
          gcTime: 0,
          retry: false,
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            p.command(
              tableCommands.describe,
              {
                rdb,
                schema: target.originalSchema,
                table: target.originalTable,
              },
              signal,
            ),
        }))
      : [],
  });

  const describeByKey = new Map(
    selectedOriginalTables.map((target, index) => [
      target.key,
      describeQueries[index],
    ]),
  );

  const originalTablesForTargets: OriginalReferenceTable[] =
    confirmedOriginalTables.map(
      ({ key, schema: targetSchema, table, schemaIndex }) => {
        const query = describeByKey.get(key);
        if (!query) {
          return { schema: targetSchema, table, columnsState: "idle" };
        }
        if (query.isError) {
          const isNotFound =
            query.error instanceof CommandError && query.error.status === 404;
          const columnsError = isNotFound
            ? `Referenced table ${formatReferenceTableLabel(targetSchema, table)} is no longer available. Choose another table or remove the reference.`
            : query.error instanceof Error && query.error.message
              ? query.error.message
              : "Couldn't load columns.";
          return {
            schema: targetSchema,
            table,
            columnsState: "error",
            columnsError,
            onRetryColumns: () => {
              if (isNotFound) void tableListQueries[schemaIndex]?.refetch();
              void query.refetch();
            },
          };
        }
        if (query.status === "success") {
          return {
            schema: targetSchema,
            table,
            columnsState: "ready",
            columns: query.data.columns.map((c) => ({
              name: c.name,
              unique: c.unique,
            })),
          };
        }
        return { schema: targetSchema, table, columnsState: "loading" };
      },
    );

  const hasTableListError =
    referenceRequested &&
    (localChangesQuery.isError || tableListQueries.some((q) => q.isError));
  const hasTableListPending =
    referenceRequested &&
    (localChangesQuery.isPending || tableListQueries.some((q) => q.isPending));
  const referenceTargetsState: ReferenceLoadState = !referenceRequested
    ? "idle"
    : hasTableListError
      ? "error"
      : hasTableListPending
        ? "loading"
        : "ready";
  const referenceTargetsError = hasTableListError
    ? "Couldn't load tables."
    : undefined;

  const referenceData = buildReferenceTargets({
    hasWorkSystemSchema,
    originalTables: originalTablesForTargets,
    localChanges: effectiveChanges,
  });

  function retryReferenceTargets() {
    if (localChangesQuery.isError) void localChangesQuery.refetch();
    for (const query of tableListQueries) {
      if (query.isError) void query.refetch();
    }
  }

  function handleReferencePopoverOpenChange(open: boolean) {
    if (!open) return;
    if (!referenceRequested) {
      setReferenceRequested(true);
      return;
    }
    if (!localChangesQuery.isFetching) void localChangesQuery.refetch();
    for (const query of tableListQueries) {
      if (!query.isFetching && (query.isError || query.isStale))
        void query.refetch();
    }
    for (const query of describeQueries) {
      if (!query.isFetching && (query.isError || query.isStale))
        void query.refetch();
    }
  }

  async function submit() {
    if (writing.current || !active.current) return;
    let preparedInput:
      | (ReturnType<typeof parseNewTableDraft> & { ok: true })
      | undefined;
    if (!pending.current) {
      const parsed = parseNewTableDraft(
        schema,
        addToTable ?? name,
        description,
        columns,
        referenceData.lookup,
        { referenceTargetsState, referenceTargetsError },
      );
      if (!parsed.ok) {
        setColumns(parsed.columns);
        setCreateError(parsed.createError);
        return;
      }
      preparedInput = parsed;
    }
    writing.current = true;
    setBusy(true);
    setCreateError(undefined);
    const cleaned = columns.map(({ error: _, ...col }) => col);
    setColumns(cleaned);
    try {
      if (!pending.current && preparedInput) {
        if (addToTable) {
          const scope = deviceScope(p.session, rdb, branch);
          const snapshot = await deviceSnapshot(scope);
          const column = preparedInput.input.columns[0];
          if (!column) throw new Error("Missing column.");
          const result = await p.command(alterTable, {
            rdb,
            branch,
            schema,
            table: addToTable,
            local_changes: snapshot.changes,
            addColumn: column,
            includeTargetId: true,
          });
          pending.current = {
            ...scope,
            requestId: dataRequestId(),
            baseHash: snapshot.hash,
            changes: [calculatedColumnAdd.parse(result.changes[0])],
          };
        } else
          pending.current = await prepareTableCreate(
            p.command,
            deviceScope(p.session, rdb, branch),
            preparedInput.input,
          );
      }
      if (!active.current || !pending.current) {
        pending.current = undefined;
        return;
      }
      await recordDeviceChanges(pending.current);
      pending.current = undefined;
      close();
      await client.invalidateQueries({ queryKey: projectKey(p) });
    } catch (error) {
      if (error instanceof LocalCommandError) pending.current = undefined;
      if (active.current) {
        const message =
          recordFailureReason(error) ??
          (error instanceof Error ? error.message : "Couldn't create table.");
        const mapped = applyTableCreateError(
          cleaned,
          message,
          referenceData.lookup,
        );
        setColumns(mapped.columns);
        setCreateError(mapped.createError);
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const referenceProps = {
    types: columnTypeOptions(schemaList.data?.enum_types),
    referenceTargets: referenceData.targets,
    referenceTargetsState,
    referenceTargetsError,
    onRetryReferenceTargets: retryReferenceTargets,
    onReferencePopoverOpenChange: handleReferencePopoverOpenChange,
  };
  function updateColumns(next: ColumnDraft[]) {
    if (writing.current || pending.current) return;
    setColumns((previous) => clearEditedErrors(previous, next));
    setCreateError(undefined);
  }

  return (
    <Dialog
      open={allowed}
      onOpenChange={(next) => {
        if (!next && !writing.current) close();
      }}
    >
      {addToTable && columns[0] ? (
        <ColumnDialogContent
          hideDescription
          column={{ ...columns[0], error: columns[0].error ?? createError }}
          saving={busy}
          onSave={() => void submit()}
          onChange={(next) => updateColumns([next])}
          {...referenceProps}
        />
      ) : (
        <NewTableDialogContent
          schema={schema}
          name={name}
          onNameChange={(next) => {
            if (writing.current || pending.current) return;
            setName(next);
            setCreateError(undefined);
          }}
          description={description}
          onDescriptionChange={(next) => {
            if (writing.current || pending.current) return;
            setDescription(next);
            setCreateError(undefined);
          }}
          columns={columns}
          onColumnsChange={updateColumns}
          {...referenceProps}
          creating={busy}
          createError={createError}
          onCreate={() => void submit()}
        />
      )}
    </Dialog>
  );
}
