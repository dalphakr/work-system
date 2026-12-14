import { linkEntity } from "@work-system/protocol/entities";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { LinkColumnDialogContent } from "@work-system/ui/screens/structured-data/entity-dialogs";
import { useLayoutEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { LocalCommandError } from "../local/client";
import { dataRequestId } from "../projects/data-apply";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import type { Entity } from "./entity-links";
import { useBaseTables, useBranchTableColumns } from "./queries";

type RecordInput = Parameters<typeof recordDeviceChanges>[0];
type Calculate = (
  localChanges: Change[],
) => Promise<{ changes: RecordInput["changes"] }>;

/**
 * Calculates an Entity definition change on the device's working changes and
 * records it (08 EN-10). Returns the request so a retry records the same one,
 * or undefined when the definition already matches.
 */
export async function recordEntityChange(
  p: ScreenProps,
  rdb: string,
  branch: string,
  calculate: Calculate,
): Promise<RecordInput | undefined> {
  const scope = deviceScope(p.session, rdb, branch);
  const snapshot = await deviceSnapshot(scope);
  const { changes } = await calculate(snapshot.changes);
  if (changes.length === 0) return undefined;
  const request = {
    ...scope,
    baseHash: snapshot.hash,
    requestId: dataRequestId(),
    changes,
  };
  await recordDeviceChanges(request);
  return request;
}

export function entityChangeError(cause: unknown, fallback: string) {
  return cause instanceof CommandError || cause instanceof LocalCommandError
    ? cause.message
    : fallback;
}

/** Link a column… of the Entity definition (08 EN-04, EN-10). */
export function LinkColumnDialog({
  p,
  rdb,
  branch,
  entity,
  changes,
  close,
  recorded,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  entity: Entity;
  changes: readonly Change[];
  close: () => void;
  recorded: () => void;
}) {
  const [table, setTable] = useState<string | null>(null);
  const [columns, setColumns] = useState<(string | null)[]>(
    entity.key_columns.map(() => null),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const sending = useRef(false);
  const pending = useRef<RecordInput>(undefined);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const tables = useBaseTables(p, rdb, changes);
  const keyTable = useBranchTableColumns(
    p,
    rdb,
    changes,
    entity.key_schema,
    entity.key_table,
  );
  const selected = tables.tables.find(
    (entry) => `${entry.schema}.${entry.table}` === table,
  );
  const target = useBranchTableColumns(
    p,
    rdb,
    changes,
    selected?.schema,
    selected?.table,
  );
  const keyTypes = entity.key_columns.map(
    (key) =>
      keyTable.columns?.find((column) => column.name === key)?.type ?? null,
  );
  const failedColumns = keyTable.failed ?? target.failed;
  const complete = !!selected && columns.every((column) => column !== null);

  async function submit() {
    if (sending.current || !active.current || !selected || !complete) return;
    const chosen = columns.filter((column) => column !== null);
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (pending.current) await recordDeviceChanges(pending.current);
      else {
        pending.current = await recordEntityChange(
          p,
          rdb,
          branch,
          (localChanges) =>
            p.command(linkEntity, {
              rdb,
              branch,
              local_changes: localChanges,
              name: entity.name,
              entityId: entity.id,
              schema_name: selected.schema,
              table_name: selected.table,
              columns: chosen,
            }),
        );
        if (!pending.current) {
          if (active.current)
            setError(
              entity.key_columns.length === 1
                ? `This column is already linked to ${entity.display_name}.`
                : `These columns are already linked to ${entity.display_name}.`,
            );
          return;
        }
      }
      if (active.current) recorded();
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (active.current)
        setError(entityChangeError(cause, "Couldn't link the column."));
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }

  function choose(change: () => void) {
    if (sending.current || pending.current) return;
    change();
    setError(undefined);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) close();
      }}
    >
      <LinkColumnDialogContent
        entityDisplayName={entity.display_name}
        keyColumns={entity.key_columns.map((name, index) => ({
          name,
          type: keyTypes[index] ?? undefined,
        }))}
        tables={
          tables.failed
            ? { state: "error", onRetry: () => void tables.failed?.refetch() }
            : tables.loading
              ? { state: "loading" }
              : {
                  state: "ready",
                  tables: tables.tables.map(({ schema, table }) => ({
                    schema,
                    table,
                  })),
                }
        }
        table={table}
        onTableChange={(next) =>
          choose(() => {
            setTable(next);
            setColumns(entity.key_columns.map(() => null));
          })
        }
        columns={
          !selected
            ? { state: "idle" }
            : failedColumns
              ? { state: "error", onRetry: () => void failedColumns.refetch() }
              : keyTable.columns && target.columns
                ? {
                    state: "ready",
                    columns: target.columns.map(({ name, type }) => ({
                      name,
                      type,
                    })),
                  }
                : { state: "loading" }
        }
        values={columns}
        onValuesChange={(next) => choose(() => setColumns(next))}
        linking={busy}
        linkError={error}
        onLink={() => void submit()}
      />
    </Dialog>
  );
}
