import { useQuery, useQueryClient } from "@tanstack/react-query";
import { applyChangeSummary } from "@work-system/protocol/apply-change-summary";
import { dataApply } from "@work-system/protocol/data-apply";
import { expandTargetSelection } from "@work-system/protocol/device-data";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { parsedViewChange } from "@work-system/protocol/view-ddl";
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
import { ApplyChangesDialogContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import { useRef, useState } from "react";
import { failureReason } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { localCommand } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import { isTableCreateChange } from "../projects/data-pull-diff";
import { finishApplyVersions, rememberApplyVersions } from "./apply-conflicts";
import { originalTableName } from "./branch-names";
import { deviceDiffs } from "./device-discard";
import { deviceScope, deviceSnapshot } from "./device-edits";
import { changesLocation } from "./location";

export function canApplyOriginal(database: RdbSummary) {
  return !!database.my_role && database.can_write && !database.require_review;
}

export function OriginalApplyDialog({
  p,
  rdb,
  targetIds,
  close,
}: {
  p: ScreenProps;
  rdb: string;
  targetIds?: string[];
  close: () => void;
}) {
  const client = useQueryClient();
  const toast = useFrameToastManager();
  const sending = useRef(false);
  const [active, setActive] = useState<{ retryId?: string } | null>(null);
  const busy = active !== null;
  const scope = deviceScope(p.session, rdb, "original");
  const selection = useQuery({
    queryKey: [...projectKey(p), "original-apply-selection", rdb, targetIds],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const database = await p.command(rdbCommands.get, { rdbId: rdb }, signal);
      if (!canApplyOriginal(database))
        throw new Error("Applying changes is unavailable.");
      const snapshot = await deviceSnapshot(scope);
      const effectiveTargetIds = targetIds
        ? [...expandTargetSelection(snapshot.changes, targetIds)]
        : undefined;
      const changes = snapshot.changes.filter(
        (c) => !effectiveTargetIds || effectiveTargetIds.includes(c.targetId),
      );
      const groups = deviceDiffs(changes, database.display_name);
      for (const { target } of groups) {
        // A table created on this branch has no original table to read yet, and
        // a view's apply compares its recorded definition with the catalog.
        const skipped = changes.some(
          (c) =>
            c.targetId === target.id &&
            (isTableCreateChange(c) || parsedViewChange(c) !== undefined),
        );
        if (target.kind !== "table" || skipped) continue;
        const original = originalTableName(snapshot.changes, rdb, {
          schema: target.schemaName ?? "",
          table: target.name,
        });
        await p.command(
          tableCommands.describe,
          { rdb, schema: original.schema, table: original.table },
          signal,
        );
      }
      const pending =
        snapshot.pendingApplies?.filter(
          (item) =>
            !effectiveTargetIds ||
            item.targetIds.some((id) => effectiveTargetIds.includes(id)),
        ) ?? [];
      if (
        effectiveTargetIds &&
        !pending.length &&
        groups.length !== effectiveTargetIds.length
      )
        throw new Error(
          "Local changes have changed. Review the selection again.",
        );
      return { database, hash: snapshot.hash, changes, groups, pending };
    },
  });
  async function apply(previousRequest?: string) {
    const data = selection.data;
    if (!data || selection.isFetching || selection.isError || sending.current)
      return;
    sending.current = true;
    setActive({ retryId: previousRequest });
    try {
      const request = previousRequest
        ? { requestId: previousRequest }
        : {
            requestId: dataRequestId(),
            baseHash: data.hash,
            targetIds: data.groups.map((g) => g.target.id),
          };
      if (!previousRequest)
        rememberApplyVersions(p.session, rdb, request.requestId, data.changes);
      const result = dataApply.output.parse(
        await localCommand("local.data.apply", { ...scope, ...request }),
      );
      finishApplyVersions(
        p.session,
        rdb,
        request.requestId,
        result.state === "conflicts" ? result.conflicts : [],
      );
      if (result.state === "conflicts") {
        const diff = changesLocation(data.database.name, "original");
        if (p.location.kind !== diff.kind || p.location.id !== diff.id)
          p.navigate(diff, { target: "current" });
        toast?.add({
          title: "Conflicts with original data",
          description: [...new Set(result.conflicts.map((c) => c.reason))].join(
            ", ",
          ),
          type: "error",
        });
      } else {
        const count = result.accepted.length;
        toast?.add({
          title: `Applied ${count} ${count === 1 ? "change" : "changes"} to ${data.database.display_name}`,
          type: "success",
        });
      }
    } catch (error) {
      toast?.add({
        title: "Couldn't apply changes.",
        description: failureReason(error),
        type: "error",
      });
    } finally {
      close();
      await Promise.all([
        client.invalidateQueries({ queryKey: projectKey(p) }),
        // "rdb" holds the schema and table lists of the sidebar.
        ...["table-history", "table-rows", "rdb"].map((k) =>
          client.invalidateQueries({
            queryKey: [k, p.session.workspace.id, p.session.member.id],
          }),
        ),
      ]);
      sending.current = false;
      setActive(null);
    }
  }
  const data =
    !selection.isFetching && !selection.isError ? selection.data : undefined;
  const summary = applyChangeSummary(data?.changes ?? []);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !sending.current) close();
      }}
    >
      {data && !data.pending.length && data.changes.length > 0 ? (
        <ApplyChangesDialogContent
          databaseName={data.database.display_name}
          changeCount={data.changes.length}
          tables={data.groups.map(({ target }) => ({
            schema: target.schemaName ?? "",
            table: target.name,
            label: target.kind === "table" ? undefined : target.name,
            added: target.counts.added,
            changed: target.counts.modified,
            deleted: target.counts.deleted,
            schemaChanged: target.schemaChanged === true,
          }))}
          structureChanges={summary.structureChanges}
          irreversible={summary.irreversible}
          deletions={summary.deletions}
          applying={busy}
          onApply={() => void apply()}
        />
      ) : (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {data?.pending.length ? "Retry pending apply" : "Apply changes"}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            {selection.error?.message ??
              (!data
                ? "Loading changes…"
                : data.pending.length
                  ? "Retry the previously confirmed changes to recover the result."
                  : "No local changes")}
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={busy} />}>
              Close
            </DialogClose>
            {data?.pending.map((item) => {
              const recovering = active?.retryId === item.requestId;
              return (
                <Button
                  key={item.requestId}
                  disabled={busy}
                  aria-busy={recovering || undefined}
                  onClick={() => void apply(item.requestId)}
                >
                  {recovering && <Spinner aria-hidden />}
                  {recovering
                    ? "Retrying…"
                    : data.pending.length === 1
                      ? "Retry"
                      : `Retry · ${item.targetIds.map((id) => data.groups.find((g) => g.target.id === id)?.target.name ?? id).join(", ")}`}
                </Button>
              );
            })}
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
