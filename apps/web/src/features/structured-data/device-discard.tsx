import { useQueryClient } from "@tanstack/react-query";
import type { discardDeviceChanges } from "@work-system/protocol/device-data";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { DiscardChangesAlertContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import { useRef, useState } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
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

export function DiscardConfirmation({
  session,
  request,
  close,
}: {
  session: Session;
  request: DiscardRequest;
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
        pending={busy}
        onConfirm={() => void submit()}
      />
    </AlertDialog>
  );
}
