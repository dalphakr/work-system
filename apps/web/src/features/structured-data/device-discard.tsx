import { useQueryClient } from "@tanstack/react-query";
import type { discardDeviceChanges } from "@work-system/protocol/device-data";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { sqlCell } from "@work-system/protocol/row-edits";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { DiscardChangesAlertContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import { useRef, useState } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { LocalCommandError, localCommand } from "../local/client";
import { projectKey } from "../projects/data";
import {
  type DataPullDiff,
  dataPullDiffs,
  isSchemaStructureChange,
  isTableCreateChange,
  isTableStructureEdit,
  markRecordingAgents,
} from "../projects/data-pull-diff";
import type { Change } from "./device-edits";

export type DiscardRequest = z.input<typeof discardDeviceChanges>;

function supportsDataPullDiff(change: Change) {
  return (
    change.op === "entity" ||
    change.op === "metric_view" ||
    isSchemaStructureChange(change) ||
    isRowChange(change) ||
    isTableCreateChange(change) ||
    isTableStructureEdit(change)
  );
}

export function deviceDiffs(
  changes: Change[],
  name: string,
  recordedRowNames?: Record<string, string>,
) {
  const supported = dataPullDiffs(changes.filter(supportsDataPullDiff), name);
  const supportedByTarget = new Map(
    supported.map((group) => [group.target.id, group]),
  );
  const groups = new Map<string, DataPullDiff>();
  for (const change of changes) {
    if (supportsDataPullDiff(change)) {
      const group = supportedByTarget.get(change.targetId);
      if (group && !groups.has(change.targetId))
        groups.set(change.targetId, group);
      continue;
    }
    if (change.op !== "structure")
      throw new Error("This change cannot be displayed yet.");
    const existing =
      groups.get(change.targetId) ?? supportedByTarget.get(change.targetId);
    const group: DataPullDiff = existing
      ? {
          ...existing,
          target: { ...existing.target, schemaChanged: true },
        }
      : {
          target: {
            id: change.targetId,
            kind: change.targetKind,
            name: change.tableName ?? change.schemaName,
            schemaName: change.schemaName,
            databaseName: name,
            counts: { added: 0, modified: 0, deleted: 0 },
            schemaChanged: true,
          },
        };
    groups.set(change.targetId, group);
  }
  return recordedRowNames
    ? markRecordingAgents([...groups.values()], changes, recordedRowNames)
    : [...groups.values()];
}

export type DiscardKind = "all" | "table" | "row" | "structure";

function targetName(change: Change) {
  if (change.op === "entity") return "Entity " + change.name;
  if (change.op === "metric_view") return "Metric view " + change.name;
  if (change.targetKind === "schema") return "Schema " + change.schemaName;
  return (
    change.schemaName +
    "." +
    (change.op === "structure"
      ? (change.tableName ?? change.name)
      : change.tableName)
  );
}

function changeLabel(change: Change) {
  switch (change.op) {
    case "insert":
      return "added row";
    case "update":
      return "modified row";
    case "delete":
      return "deleted row";
    case "structure":
      return isTableCreateChange(change)
        ? "table definition"
        : "structure change";
    default:
      return "definition change";
  }
}

function describeTargets(changes: readonly Change[]) {
  const targets = new Map<string, Map<string, number>>();
  for (const change of changes) {
    const target = targetName(change);
    const counts = targets.get(target) ?? new Map<string, number>();
    const label = changeLabel(change);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    targets.set(target, counts);
  }
  const list = new Intl.ListFormat("en");
  return list.format(
    Array.from(
      targets,
      ([name, counts]) =>
        name +
        " (" +
        list.format(
          Array.from(
            counts,
            ([label, n]) => n + " " + label + (n === 1 ? "" : "s"),
          ),
        ) +
        ")",
    ),
  );
}

/** The checkboxes select what to apply. A discard concerns the clicked row,
 * structure change, table menu or whole journal, independent of those boxes. */
export function discardScope(
  database: string,
  selection: readonly Change[],
  kind: DiscardKind,
) {
  const first = selection[0];
  if (!first) return;
  if (kind === "row" && isRowChange(first) && selection.length === 1) {
    const key = first.rowKey;
    const values = key && ("newValues" in key ? key.newValues : key.oldValues);
    const keys = key
      ? key.columns.map(({ name }, i) => [name, values?.[i]?.text ?? "NULL"])
      : Object.entries(
          (first.op === "update" && first.newPrimaryKey) ||
            first.primaryKey ||
            {},
        ).map(([name, cell]) => [
          name,
          sqlCell.safeParse(cell).data?.text ??
            (cell === null ? "NULL" : JSON.stringify(cell)),
        ]);
    const id = keys.map(([, value]) => value).join(", ");
    const fields = keys.map((pair) => pair.join(" = ")).join(", ");
    const effect =
      first.op === "insert"
        ? "This removes only this locally added row from your iPad."
        : first.op === "delete"
          ? "This restores only this deleted row on your iPad."
          : "This restores only this row’s previous values on your iPad.";
    return {
      title: id
        ? "Discard changes to row " + id + "?"
        : "Discard this row change?",
      description:
        database +
        " · " +
        targetName(first) +
        (fields ? " · " + fields : "") +
        ". " +
        effect,
      action: "Discard",
    };
  }
  const all = kind === "all" || kind === "table";
  const singleTable =
    first.targetKind === "table" &&
    selection.every((c) => c.targetId === first.targetId);
  const count = selection.length;
  const what =
    count === 1
      ? "1 local change"
      : (all ? "All " : "") + count + " local changes";
  return {
    title: !all
      ? "Discard this structure change?"
      : singleTable && first.tableName
        ? "Discard all changes to " + first.tableName + "?"
        : "Discard all local changes in " + database + "?",
    description:
      what +
      " in " +
      database +
      " · " +
      describeTargets(selection) +
      " will be discarded on this iPad. The submitted version stays unchanged.",
    action: all ? "Discard all" : "Discard",
  };
}

export function DiscardConfirmation({
  session,
  request,
  scope,
  close,
}: {
  session: Session;
  request: DiscardRequest;
  scope?: ReturnType<typeof discardScope>;
  close: () => void;
}) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: projectKey({ session }) }),
      client.invalidateQueries({
        queryKey: ["table-rows", session.workspace.id, session.member.id],
      }),
    ]);
  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      z.object({ changeCount: z.int().nonnegative() }).parse(
        await localCommand("local.data.discard", request),
      );
      close();
      await refresh();
    } catch (error) {
      if (error instanceof LocalCommandError) {
        close();
        await refresh();
      }
      toast?.add({
        title:
          error instanceof LocalCommandError
            ? error.message
            : "Couldn't confirm discard.",
        type: "error",
      });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) close();
      }}
    >
      <DiscardChangesAlertContent
        count={request.changes.length}
        scope={isIPad() ? scope : undefined}
        pending={busy}
        onConfirm={() => void submit()}
      />
    </AlertDialog>
  );
}
