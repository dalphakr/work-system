import { useQuery, useQueryClient } from "@tanstack/react-query";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { isRowChange } from "@work-system/protocol/fold-row-change";
import { rdbCommands } from "@work-system/protocol/rdb";
import { revertHistoryWithTableDrops } from "@work-system/protocol/row-edits";
import {
  calculatedColumnRestore,
  recordedColumnDrop,
} from "@work-system/protocol/table-column-drop";
import {
  calculatedTableRestore,
  externalTableRevertBlock,
  missingExternalRestoreEvidence,
  recordedTableDrop,
} from "@work-system/protocol/table-drop";
import {
  calculatedViewChange,
  parsedViewChange,
  type ViewState,
} from "@work-system/protocol/view-ddl";
import { Alert, AlertDescription } from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import { pluralize } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import { useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { failureText } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { LocalCommandError } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import type { Change } from "./device-edits";
import {
  deviceScope,
  deviceSnapshot,
  recordDeviceChanges,
} from "./device-edits";
import { RetainedValues } from "./retained-values";
import { calculatedRowDiffs, rowDiffs } from "./row-diffs";

export const unkeptRevertHint =
  "This change can't be reverted because the deleted data wasn't kept.";

export function hasUnkeptHistoryData(changes: Change[]) {
  return changes.some(
    (change) =>
      change.op === "structure" && change.keptValues?.kind === "not_kept",
  );
}

function viewLabel(view: ViewState | null) {
  return view ? `${view.schema}.${view.name}` : "";
}

function historyTarget(change: Change) {
  const view = parsedViewChange(change);
  if (view) return viewLabel(view.before ?? view.after);
  if (!("schemaName" in change)) return change.name;
  return change.tableName
    ? `${change.schemaName}.${change.tableName}`
    : change.schemaName;
}

function isDenied(error: unknown) {
  return error instanceof CommandError && [403, 404].includes(error.status);
}

function reverseEditsKey({
  changes,
  conflicts,
}: z.output<typeof revertHistoryWithTableDrops.output>) {
  return canonicalJson([
    changes.map((edit) => {
      if ("structureReadAt" in edit) {
        const { structureReadAt: _observedAt, ...rest } = edit;
        return rest;
      }
      return edit;
    }),
    [...conflicts].sort(),
  ]);
}

export function HistoryRevertDialog({
  p,
  entryId,
  branch,
  branchName,
  rdb,
  databaseName,
  close,
}: {
  p: ScreenProps;
  entryId: string;
  branch: string;
  branchName: string;
  rdb: string;
  databaseName: string;
  close: () => void;
}) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [blocked, setBlocked] = useState(false);
  const active = useRef(false);
  const writing = useRef(false);
  const scope = deviceScope(p.session, rdb, branch);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function readEntry(signal?: AbortSignal) {
    const entry = await p.command(
      dataHistoryCommands.get,
      { rdb, id: entryId },
      signal,
    );
    if (entry.source === "pull_request" && !entry.pullRequest)
      throw new CommandError("not_found", "History entry not found.", 404);
    const reason =
      entry.revertBlockedReason ??
      (rdb !== p.session.workspace.id
        ? externalTableRevertBlock(entry.changes)
        : undefined);
    if (reason) throw new Error(reason);
    if (entry.revertBlockedByUnkeptData || hasUnkeptHistoryData(entry.changes))
      throw new Error(unkeptRevertHint);
    return entry;
  }
  const preview = useQuery({
    queryKey: [
      "history-revert",
      p.session.workspace.id,
      p.session.member.id,
      rdb,
      branch,
      entryId,
    ],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const entry = await readEntry(signal);
      const snapshot = await deviceSnapshot(scope);
      const input = {
        id: entry.id,
        branch,
        local_changes: snapshot.changes,
        ...(rdb !== p.session.workspace.id &&
          entry.changes.some((c) => recordedTableDrop.safeParse(c).success) && {
            includeTableDrops: true as const,
            includeTableIndexes: true as const,
          }),
        ...(entry.changes.some(
          (c) => recordedColumnDrop.safeParse(c).success,
        ) && { includeColumnDrops: true as const }),
        ...(entry.changes.some((c) => parsedViewChange(c)) && {
          includeViews: true as const,
        }),
      };
      const { changes, conflicts } = await p.command(
        revertHistoryWithTableDrops,
        input,
        signal,
      );
      const byId = new Map(
        [...snapshot.changes, ...entry.changes].map((row) => [row.id, row]),
      );
      const conflictChanges = conflicts.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
      const skippedRows = new Map<string, Change>();
      for (const change of changes) {
        if (
          change.op !== "structure" ||
          change.before === null ||
          !("skipped" in change.before) ||
          !change.before.skipped.length
        )
          continue;
        const source = byId.get(change.before.changeId);
        if (source?.op !== "structure" || source.keptValues?.kind !== "rows")
          continue;
        const indices = new Set(change.before.skipped);
        skippedRows.set(change.before.changeId, {
          ...source,
          keptValues: {
            kind: "rows",
            rows: source.keptValues.rows.filter((_, i) => indices.has(i)),
          },
        });
      }
      return {
        skippedRows,
        input,
        conflicts,
        conflictChanges,
        targets: [...new Set(entry.changes.map(historyTarget))],
        request: {
          ...scope,
          requestId: dataRequestId(),
          baseHash: snapshot.hash,
          changes,
        },
      };
    },
  });
  const data =
    !blocked && !preview.isFetching && !preview.isError
      ? preview.data
      : undefined;
  async function record() {
    if (!data?.request.changes.length || writing.current) return;
    writing.current = true;
    setBusy(true);
    setSaveError(undefined);
    try {
      // A History link may have become private while the preview was open.
      await readEntry();
      const current = await p.command(rdbCommands.get, { rdbId: rdb });
      if (!current.my_role || !current.can_write)
        throw new CommandError("forbidden", "This database is read-only.", 403);
      if (branch === "original" && current.require_review)
        throw new CommandError(
          "review_required",
          "Choose an issue to edit",
          409,
        );
      if (!active.current) return;
      const confirmed = await p.command(
        revertHistoryWithTableDrops,
        data.input,
      );
      if (!active.current) return;
      if (
        reverseEditsKey(confirmed) !==
        reverseEditsKey({
          changes: data.request.changes,
          conflicts: data.conflicts,
        })
      ) {
        await preview.refetch();
        setSaveError(
          "The reverse changes have changed. Review the updated preview.",
        );
        return;
      }
      // Replay the reviewed payload verbatim so a lost device reply uses the same receipt.
      await recordDeviceChanges(data.request);
      if (!active.current) return;
      const count = data.request.changes.length;
      toast?.add({
        title: `Added ${pluralize(count, "reverse change", "reverse changes")} to local changes`,
        type: "success",
      });
      close();
      await client.invalidateQueries({ queryKey: projectKey(p) });
    } catch (error) {
      if (!active.current) return;
      if (isDenied(error)) {
        setBlocked(true);
        setSaveError("This history item is no longer available to revert.");
      } else if (
        error instanceof CommandError &&
        error.code === "review_required"
      ) {
        setBlocked(true);
        setSaveError(error.message);
      } else if (error instanceof Error && error.message === unkeptRevertHint) {
        setBlocked(true);
        setSaveError(unkeptRevertHint);
      } else if (
        error instanceof LocalCommandError &&
        error.code === "conflict"
      ) {
        setSaveError(
          "Local changes changed. Review the updated preview and try again.",
        );
        await preview.refetch();
      } else {
        setSaveError(failureText("Couldn't save the reverse changes.", error));
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const normal = data
    ? calculatedRowDiffs(
        data.request.changes.filter(
          (c) => c.op !== "structure" && c.op !== "metric_view",
        ),
        databaseName,
      )
    : [];
  const metricViews =
    data?.request.changes.filter((c) => c.op === "metric_view") ?? [];
  const views =
    data?.request.changes.flatMap((c) => {
      const view = calculatedViewChange.safeParse(c).data;
      return view ? [view] : [];
    }) ?? [];
  const tableRestores =
    data?.request.changes.flatMap((change) => {
      const restore = calculatedTableRestore.safeParse(change).data;
      return restore ? [restore] : [];
    }) ?? [];
  const restores =
    data?.request.changes.flatMap((c) => {
      const restore = calculatedColumnRestore.safeParse(c).data;
      return restore ? [restore] : [];
    }) ?? [];
  // A partially restored column already lists each skipped row above.
  const otherConflicts =
    data?.conflicts.filter((id) => !data.skippedRows.has(id)) ?? [];
  const conflicts = data
    ? rowDiffs(data.conflictChanges.filter(isRowChange), databaseName)
    : [];
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !writing.current) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] sm:max-w-xl"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Revert history changes</DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto">
          {preview.isFetching && (
            <Spinner aria-label="Loading reverse changes" />
          )}
          {preview.isError && (
            <Alert variant="destructive">
              <AlertDescription>
                {[unkeptRevertHint, missingExternalRestoreEvidence].includes(
                  preview.error.message,
                )
                  ? preview.error.message
                  : isDenied(preview.error)
                    ? "This history item is no longer available to revert."
                    : "Couldn't load reverse changes."}
              </AlertDescription>
            </Alert>
          )}
          {saveError && !preview.isError && (
            <Alert variant="destructive">
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          )}
          {data && (
            <>
              <div className="wrap-anywhere text-muted-foreground">
                <p>Branch: {branchName}</p>
                <p>{data.targets.join(", ")}</p>
              </div>
              {(normal.length > 0 ||
                tableRestores.length > 0 ||
                restores.length > 0 ||
                views.length > 0 ||
                metricViews.length > 0) && (
                <section
                  aria-label="Reverse changes"
                  className="min-w-0 space-y-2"
                >
                  <p>
                    Reverse changes are saved to this device. The original stays
                    unchanged until the changes are applied.
                  </p>
                  {metricViews.map((c) => (
                    <p
                      key={`${c.rdbId}:${c.name}:${c.after === null ? "delete" : c.before === null ? "add" : "edit"}`}
                      className="wrap-anywhere"
                    >
                      {c.after === null
                        ? `Delete metric view ${c.name}`
                        : c.before === null
                          ? `Restore metric view ${c.name}`
                          : `Revert metric view ${c.name}`}
                    </p>
                  ))}
                  {views.map((c) => (
                    <p
                      key={`view:${viewLabel(c.before ?? c.after)}`}
                      className="wrap-anywhere"
                    >
                      {c.after === null
                        ? `Delete view ${viewLabel(c.before)}`
                        : c.before === null
                          ? `Restore view ${viewLabel(c.after)}`
                          : `Revert view ${viewLabel(c.before)}`}
                    </p>
                  ))}
                  {tableRestores.map((c) => (
                    <p key={c.before.changeId} className="wrap-anywhere">
                      Restore table {c.schemaName}.{c.tableName}
                    </p>
                  ))}
                  {restores.map((c) => {
                    return (
                      <p key={c.before.changeId} className="wrap-anywhere">
                        Restore column {c.schemaName}.{c.tableName}.
                        {c.after.column.name} ({c.after.column.type})
                      </p>
                    );
                  })}
                  {normal.map((group) => (
                    <DataDiff
                      filterLoaded={isIPad()}
                      key={group.target.id}
                      {...group}
                      defaultOpen
                    />
                  ))}
                </section>
              )}
              {(otherConflicts.length > 0 || data.skippedRows.size > 0) && (
                <details className="min-w-0 space-y-2">
                  <summary className="cursor-pointer">
                    <Badge variant="outline">Skipped</Badge>{" "}
                    {pluralize(
                      data.request.changes.length,
                      "change",
                      "changes",
                    )}{" "}
                    will be added.{" "}
                    {otherConflicts.length +
                      restores.reduce(
                        (count, change) => count + change.before.skipped.length,
                        0,
                      )}{" "}
                    will be skipped.
                  </summary>
                  {conflicts.map((group) => (
                    <DataDiff
                      filterLoaded={isIPad()}
                      key={group.target.id}
                      {...group}
                      defaultOpen
                    />
                  ))}
                  {Array.from(data.skippedRows, ([id, change]) => (
                    <section key={id}>
                      <p>{historyTarget(change)}</p>
                      <RetainedValues change={change} />
                    </section>
                  ))}
                  {data.conflictChanges
                    .filter(
                      (change) =>
                        !isRowChange(change) &&
                        !data.skippedRows.has(change.id),
                    )
                    .map((change) => (
                      <p key={change.id} className="wrap-anywhere">
                        {historyTarget(change)}
                      </p>
                    ))}
                </details>
              )}
              {!normal.length &&
                !tableRestores.length &&
                !restores.length &&
                !views.length &&
                !metricViews.length &&
                !data.conflicts.length && <p>No changes can be reverted.</p>}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={busy} />}>
            {data?.request.changes.length ? "Cancel" : "Close"}
          </DialogClose>
          {preview.isError &&
            !isDenied(preview.error) &&
            ![unkeptRevertHint, missingExternalRestoreEvidence].includes(
              preview.error.message,
            ) && (
              <Button onClick={() => void preview.refetch()}>Try again</Button>
            )}
          {data && data.request.changes.length > 0 && (
            <Button disabled={busy} onClick={() => void record()}>
              {busy && <Spinner />}Add to local changes
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
