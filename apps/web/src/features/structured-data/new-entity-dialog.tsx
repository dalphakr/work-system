import { useQueryClient } from "@tanstack/react-query";
import {
  entityDefinition,
  entityName,
  saveEntity,
} from "@work-system/protocol/entities";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  type EntityKeyTables,
  NewEntityDialogContent,
  type NewEntityValues,
} from "@work-system/ui/screens/structured-data/entity-dialogs";
import { useLayoutEffect, useRef, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import {
  type Change,
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import { useBaseTables, useBranchTableColumns } from "./queries";

type RecordInput = Parameters<typeof recordDeviceChanges>[0];
const initialValues: NewEntityValues = {
  name: "",
  displayName: "",
  description: "",
  keyTable: null,
  keyColumns: [],
  labelColumn: null,
  synonyms: "",
};

export function NewEntityDialog({
  p,
  rdb,
  branch,
  changes,
  close,
  recorded,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  changes: readonly Change[];
  close: () => void;
  recorded: () => void;
}) {
  const [values, setValues] = useState(initialValues);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [duplicate, setDuplicate] = useState(false);
  const [keyError, setKeyError] = useState<string>();
  const active = useRef(false);
  const sending = useRef(false);
  const pending = useRef<RecordInput>(undefined);
  const client = useQueryClient();
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const {
    tables,
    failed: tablesFailed,
    loading,
  } = useBaseTables(p, rdb, changes);
  const matching = tables.filter(
    ({ schema, table }) => values.keyTable === `${schema}.${table}`,
  );
  const selected = matching.length === 1 ? matching[0] : undefined;
  const keyColumns = useBranchTableColumns(
    p,
    rdb,
    changes,
    selected?.schema,
    selected?.table,
  );
  const failed = tablesFailed ?? keyColumns.failed;
  const keyTables: EntityKeyTables = failed
    ? { state: "error", onRetry: () => void failed.refetch() }
    : loading
      ? { state: "loading" }
      : {
          state: "ready",
          tables: tables.map((entry) => ({
            ...entry,
            columns:
              entry === selected && keyColumns.columns
                ? keyColumns.columns.map(({ name }) => name)
                : [],
          })),
        };
  const name = values.name.trim();
  const nameError =
    name && !entityName.safeParse(name).success
      ? "Use lowercase letters, numbers, and underscores (up to 200 characters)."
      : duplicate
        ? `An entity named ${name} already exists.`
        : undefined;
  async function submit() {
    if (
      sending.current ||
      !active.current ||
      !selected ||
      !keyColumns.columns ||
      nameError
    )
      return;
    const definition = entityDefinition.safeParse({
      display_name: values.displayName.trim(),
      description: values.description,
      synonyms: values.synonyms
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean),
      key_schema: selected.schema,
      key_table: selected.table,
      key_columns: values.keyColumns,
      label_column: values.labelColumn,
    });
    if (!definition.success) {
      setError("Choose a valid Entity definition.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(undefined);
    setKeyError(undefined);
    try {
      if (!pending.current) {
        const scope = deviceScope(p.session, rdb, branch);
        const snapshot = await deviceSnapshot(scope);
        if (!active.current) return;
        const { changes } = await p.command(saveEntity, {
          rdb,
          branch,
          name,
          definition: definition.data,
          local_changes: snapshot.changes,
        });
        if (!active.current) return;
        if (changes.length === 0) {
          close();
          return;
        }
        if (changes.some(({ before }) => before !== null)) {
          setDuplicate(true);
          return;
        }
        pending.current = {
          ...scope,
          baseHash: snapshot.hash,
          requestId: dataRequestId(),
          changes,
        };
      }
      await recordDeviceChanges(pending.current);
      if (active.current) recorded();
      await client.invalidateQueries({ queryKey: projectKey(p) });
    } catch (cause) {
      if (cause instanceof LocalCommandError) pending.current = undefined;
      if (!active.current) return;
      if (
        cause instanceof CommandError &&
        cause.code === "invalid_input" &&
        cause.message ===
          "Choose an existing primary or unique key and a visible label column."
      ) {
        setKeyError("Key columns must be a primary key or unique.");
      } else {
        setError(
          cause instanceof Error
            ? cause.message
            : "Couldn't create the entity.",
        );
      }
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) close();
      }}
    >
      <NewEntityDialogContent
        values={values}
        onValuesChange={(next) => {
          if (sending.current || pending.current) return;
          setValues(next);
          setDuplicate(false);
          setKeyError(undefined);
          setError(undefined);
        }}
        keyTables={keyTables}
        nameError={nameError}
        keyColumnsError={keyError}
        creating={busy}
        createError={error}
        onCreate={() => void submit()}
      />
    </Dialog>
  );
}
