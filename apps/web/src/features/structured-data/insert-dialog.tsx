import { useQueryClient } from "@tanstack/react-query";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import type { DataColumn } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { InsertRowDialogContent } from "@work-system/ui/screens/structured-data/table-dialogs";
import { useLayoutEffect, useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform";
import { LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import type { CreatedTableRef } from "./created-table";
import {
  deviceScope,
  insertValues,
  prepareInsert,
  recordDeviceChanges,
} from "./device-edits";
import type { useReferenceRows } from "./reference-rows";
import { recordFailureReason } from "./row-action-failure";

export function InsertDialog({
  p,
  rdb,
  branch,
  schema,
  table,
  columns,
  referenceRows,
  createdTable,
  allowed,
  close,
}: {
  p: ScreenProps;
  rdb: string;
  branch: string;
  schema: string;
  table: string;
  columns: DataColumn[];
  referenceRows: ReturnType<typeof useReferenceRows>;
  createdTable?: CreatedTableRef;
  allowed: boolean;
  close: () => void;
}) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const client = useQueryClient();
  const active = useRef(false);
  const writing = useRef(false);
  const pending = useRef<Awaited<ReturnType<typeof prepareInsert>> | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    active.current = allowed;
    return () => {
      active.current = false;
    };
  }, [allowed]);
  async function submit() {
    if (writing.current || !active.current) return;
    writing.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      pending.current ??= await prepareInsert(
        p.command,
        deviceScope(p.session, rdb, branch),
        { schema, table, ...(createdTable && { createdTable }) },
        insertValues(columns, fields),
      );
      if (!active.current) {
        pending.current = undefined;
        return;
      }
      await recordDeviceChanges(pending.current);
      pending.current = undefined;
      close();
      await client.invalidateQueries({ queryKey: projectKey(p) });
    } catch (error) {
      if (error instanceof LocalCommandError) pending.current = undefined;
      // The Dialog stays open with the values, so the member can fix them (08 DE-04, P-257).
      if (active.current) {
        const reason = recordFailureReason(error);
        setFailure(
          reason
            ? `Couldn't insert the row. ${reason}`
            : "Couldn't insert the row.",
        );
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={allowed}
      onOpenChange={(next) => {
        if (!next && !writing.current) close();
      }}
    >
      <InsertRowDialogContent
        touch={isIPad()}
        table={table}
        columns={columns}
        values={fields}
        referenceOptions={Object.fromEntries(
          columns.map((column) => [column.name, referenceRows.options(column)]),
        )}
        referenceSearch={Object.fromEntries(
          columns.flatMap((column) => {
            const search = referenceRows.search(column);
            return search ? [[column.name, search]] : [];
          }),
        )}
        error={failure}
        onValuesChange={(next) => {
          if (!writing.current && !pending.current) setFields(next);
        }}
        inserting={busy}
        onInsert={() => void submit()}
      />
    </Dialog>
  );
}
