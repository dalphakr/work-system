import { useQuery } from "@tanstack/react-query";
import {
  deviceTargetSelectionGraph,
  toggleIncludedTargetSelection,
} from "@work-system/protocol/device-data";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { searchCommands } from "@work-system/protocol/search";
import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import { cn } from "@work-system/ui/lib/utils";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  LocalChangesScreen,
  LocalChangesTableMenu,
} from "@work-system/ui/screens/structured-data/local-changes-screen";
import {
  ItemListSkeleton,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { MoreMenu } from "@work-system/ui/screens/structured-data/structured-data-tab-headers";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileDiff, FolderInputIcon, Undo2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { isIPad } from "../../ipad/platform";
import { hasProjectRuntime } from "../local/client";
import { projectKey } from "../projects/data";
import { dataRequestId } from "../projects/data-apply";
import {
  isSchemaStructureChange,
  isTableCreateChange,
  isTableStructureEdit,
} from "../projects/data-pull-diff";
import { useProjectEvents } from "../projects/live";
import { ApplyConflictRow } from "./apply-conflict-row";
import { readApplyConflicts } from "./apply-conflicts";
import { CheckApplyStatus } from "./check-apply-status";
import { listVisibleDatabases } from "./database-list";
import { DefinitionYamlDiff } from "./definition-diff";
import {
  DiscardConfirmation,
  type DiscardKind,
  type DiscardRequest,
  deviceDiffs,
  discardScope,
} from "./device-discard";
import { deviceScope, deviceSnapshot } from "./device-edits";
import { MoveChangesDialog } from "./device-move";
import { canReadDiscardTargets } from "./discard-targets";
import { issueAtAddress, retainedThread } from "./issue-address";
import { LoadErrorTab } from "./load-error-tab";
import { readChangesAddress, readRetainedAddress } from "./location";
import { canApplyOriginal, OriginalApplyDialog } from "./original-apply";
import { useDatabases } from "./queries";
import { RetainedValues } from "./retained-values";

export function DeviceChangesScreen(p: ScreenProps) {
  return (
    <DeviceChanges
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        p.location.id,
      ])}
      {...p}
    />
  );
}
function DeviceChanges(p: ScreenProps) {
  const retainedAddress = readRetainedAddress(p.location.id);
  const retained = retainedAddress?.[1].threadId;
  const address = readChangesAddress(p.location.id);
  const name = address?.[0] ?? retainedAddress?.[0];
  const branchKey = address?.[1] ?? retained;
  // 08 shows the original branch by its display name.
  const branchLabel = branchKey === "original" ? "Original" : branchKey;
  const [discard, setDiscard] = useState<{
    request: DiscardRequest;
    scope: ReturnType<typeof discardScope>;
  }>();
  const [move, setMove] = useState<DiscardRequest>();
  const layout = frameLayouts(useFramePlacement());
  const databases = useDatabases(p);
  useProjectEvents(p.session);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState<{
    ids?: string[];
    rdb: string;
  } | null>(null);
  const result = useQuery({
    queryKey: [...projectKey(p), "device-changes", p.location.id],
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      if (!name || !branchKey) return null;
      const { rdbs } = await listVisibleDatabases((input) =>
        p.command(rdbCommands.list, input, signal),
      );
      const database = rdbs.find((r) => r.name === name);
      if (!database?.my_role) return null;
      const branch =
        retained ??
        (branchKey === "original"
          ? "original"
          : await issueAtAddress(branchKey, (input) =>
              p.command(searchCommands.threads, input, signal),
            ));
      if (!branch) return null;
      if (retained) {
        if (!hasProjectRuntime()) return null;
        if (!(await retainedThread(p.command, branch, signal))) return null;
      }
      const issue =
        !retained && branch !== "original"
          ? await p.command(issueCommands.get, { threadId: branch }, signal)
          : undefined;
      if (!hasProjectRuntime())
        return { branch, database, groups: [], elsewhere: true };
      const { changes, pendingApplies, hash, recordedRowNames } =
        await deviceSnapshot(deviceScope(p.session, database.id, branch));
      const groups = deviceDiffs(
        changes,
        database.display_name,
        recordedRowNames,
      );
      if (
        !(await canReadDiscardTargets(
          p.command,
          database.id,
          changes,
          groups,
          signal,
          branch === "original" || retained ? undefined : branch,
        ))
      )
        return null;
      const saved =
        branch === "original" ? readApplyConflicts(p.session, database.id) : {};
      const conflicts = new Map(
        changes.flatMap((change) => {
          const marker = saved[change.id];
          return marker?.version === change.version
            ? [[change.id, marker] as const]
            : [];
        }),
      );
      return {
        branch,
        database,
        groups,
        changes,
        hash,
        pendingApplies,
        conflicts,
        issue,
        elsewhere: false,
      };
    },
  });
  const denied =
    (result.isSuccess && !result.data) ||
    (result.error instanceof CommandError &&
      [403, 404].includes(result.error.status));
  useEffect(() => {
    if (denied) {
      setDiscard(undefined);
      setMove(undefined);
    }
  }, [denied]);
  const applyAllowed =
    !!result.data &&
    result.data.branch === "original" &&
    !result.data.elsewhere &&
    canApplyOriginal(result.data.database) &&
    !denied;
  useEffect(() => {
    if (!applyAllowed) setConfirming(null);
  }, [applyAllowed]);
  const { setTitle, reportNotFound } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (result.data && !result.isFetching)
      setTitle(
        retained ? "Local changes" : branchLabel + " · Local changes",
        "file-diff",
      );
  }, [
    denied,
    result.data,
    result.isFetching,
    branchLabel,
    retained,
    setTitle,
    reportNotFound,
  ]);
  if (denied) return <NoAccessState />;
  if (result.isError)
    return (
      <LoadErrorTab
        layout={layout.header}
        path={[
          databases.data?.rdbs.find((row) => row.name === name)?.display_name ??
            name ??
            "",
          branchLabel ?? "",
        ]}
        current={{ label: "Local changes", icon: <FileDiff /> }}
        message="Couldn't load local changes."
        error={result.error}
        onRetry={() => void result.refetch()}
      />
    );
  if (!result.data) return <ItemListSkeleton />;
  const moveDialog = move && result.data.database.can_write && (
    <MoveChangesDialog
      p={p}
      selection={move}
      from={
        result.data.issue
          ? {
              kind: "issue",
              issueKey: result.data.issue.identifier,
              title: result.data.issue.title,
            }
          : retained
            ? { kind: "retained" }
            : { kind: "original" }
      }
      allowOriginal={canApplyOriginal(result.data.database)}
      close={() => setMove(undefined)}
    />
  );
  if (result.isFetching)
    return (
      <>
        {moveDialog}
        <ItemListSkeleton />
      </>
    );
  const { branch, database, groups, elsewhere } = result.data;
  const original = branch === "original" && !elsewhere;
  const allowed = applyAllowed;
  const selectionGraph = deviceTargetSelectionGraph(result.data.changes ?? []);
  const selectedIds = selected.filter((id) =>
    groups.some((g) => g.target.id === id),
  );
  const pending = !!result.data.pendingApplies?.length;
  const snapshot = result.data;
  function askAction(
    changes: NonNullable<typeof snapshot.changes>,
    action: DiscardKind | "move",
  ) {
    if (!snapshot.hash || !changes.length) return;
    const request = {
      ...deviceScope(p.session, database.id, branch),
      requestId: dataRequestId(),
      baseHash: snapshot.hash,
      changes: changes.map(({ id, version }) => ({ id, version })),
    };
    if (action === "move") setMove(request);
    else
      setDiscard({
        request,
        scope: isIPad()
          ? discardScope(database.display_name, changes, action)
          : undefined,
      });
  }
  return (
    <>
      {moveDialog}
      {discard && (
        <DiscardConfirmation
          session={p.session}
          request={discard.request}
          scope={discard.scope}
          close={() => setDiscard(undefined)}
        />
      )}
      {allowed && confirming?.rdb === database.id && (
        <OriginalApplyDialog
          p={p}
          rdb={database.id}
          targetIds={confirming.ids}
          close={() => setConfirming(null)}
        />
      )}
      <LocalChangesScreen
        className={cn(
          "@container/local-changes",
          "@max-sm/local-changes:[&_[data-slot=data-target]]:grid @max-sm/local-changes:[&_[data-slot=data-target]]:grid-cols-[auto_minmax(0,1fr)] @max-sm/local-changes:[&_[data-slot=data-target]:has([data-slot=checkbox])]:grid-cols-[auto_auto_minmax(0,1fr)] @max-sm/local-changes:[&_[data-slot=data-target]]:gap-y-1",
          "@max-sm/local-changes:[&_[data-slot=item-content]]:grid @max-sm/local-changes:[&_[data-slot=item-content]]:gap-0",
          "@max-sm/local-changes:[&_[data-slot=item-title]]:block @max-sm/local-changes:[&_[data-slot=item-title]]:w-auto @max-sm/local-changes:[&_[data-slot=item-title]]:wrap-anywhere",
          "@max-sm/local-changes:[&_[data-slot=item-description]]:wrap-anywhere @max-sm/local-changes:[&_[data-slot=item-actions]]:col-span-full @max-sm/local-changes:[&_[data-slot=item-actions]]:flex-wrap",
        )}
        state={elsewhere ? "elsewhere" : groups.length ? "ready" : "empty"}
        header={
          <FrameHeader>
            <TabHeader
              layout={layout.header}
              path={[
                { label: database.display_name },
                { label: retained ? "Thread" : (branchLabel ?? "Original") },
              ]}
              current={{ label: "Local changes", icon: <FileDiff /> }}
              actions={
                <>
                  {original ? (
                    <>
                      {pending && (
                        <CheckApplyStatus
                          p={p}
                          rdb={database.id}
                          requests={result.data.pendingApplies ?? []}
                        />
                      )}
                      <Button
                        size="lg"
                        disabled={!allowed || (!groups.length && !pending)}
                        onClick={() =>
                          setConfirming({
                            rdb: database.id,
                            ids: selectedIds.length ? selectedIds : undefined,
                          })
                        }
                      >
                        {selectedIds.length
                          ? "Apply selected"
                          : pending
                            ? "Retry pending apply"
                            : "Apply changes"}
                      </Button>
                    </>
                  ) : (
                    branch !== "original" && (
                      <Button
                        variant="ghost"
                        size="lg"
                        onClick={() =>
                          p.navigate({ kind: "thread", id: branch })
                        }
                      >
                        {retained ? "Open thread" : "Open issue"}
                      </Button>
                    )
                  )}
                  {!elsewhere && (
                    <MoreMenu>
                      <DropdownMenuItem
                        disabled={
                          !database.can_write || !snapshot.changes?.length
                        }
                        onClick={() =>
                          askAction(snapshot.changes ?? [], "move")
                        }
                      >
                        <FolderInputIcon aria-hidden />
                        Move to…
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={!snapshot.changes?.length}
                        onClick={() => askAction(snapshot.changes ?? [], "all")}
                      >
                        <Undo2Icon aria-hidden />
                        Discard all…
                      </DropdownMenuItem>
                    </MoreMenu>
                  )}
                </>
              }
            />
          </FrameHeader>
        }
      >
        {groups.map((group) => (
          <DataDiff
            filterLoaded={isIPad()}
            key={group.target.id}
            {...group}
            defaultOpen
            menu={
              group.target.kind === "table" && (
                <LocalChangesTableMenu
                  onMove={
                    database.can_write
                      ? () =>
                          askAction(
                            (snapshot.changes ?? []).filter(
                              (c) => c.targetId === group.target.id,
                            ),
                            "move",
                          )
                      : undefined
                  }
                  onDiscard={() =>
                    askAction(
                      (snapshot.changes ?? []).filter(
                        (c) => c.targetId === group.target.id,
                      ),
                      "table",
                    )
                  }
                />
              )
            }
            onDiscardRow={(key) =>
              askAction(
                (snapshot.changes ?? []).filter((c) => c.id === key),
                "row",
              )
            }
            definition={
              <>
                {group.yamlDefinitions?.map(({ id, ...entry }) => (
                  <DefinitionYamlDiff key={id} {...entry} />
                ))}
                {snapshot.changes
                  ?.filter(
                    (c) =>
                      c.targetId === group.target.id &&
                      c.op === "structure" &&
                      c.keptValues,
                  )
                  .map((c) => (
                    <RetainedValues key={c.id} change={c} />
                  ))}
                {snapshot.changes
                  ?.filter(
                    (c) =>
                      c.op === "structure" &&
                      !isSchemaStructureChange(c) &&
                      !isTableCreateChange(c) &&
                      !isTableStructureEdit(c) &&
                      c.targetId === group.target.id,
                  )
                  .map(
                    (c) =>
                      c.op === "structure" && (
                        <section
                          key={c.id}
                          className="flex flex-col gap-2 p-3"
                          aria-label="Structure change"
                        >
                          <strong>{c.name}</strong>
                          <pre className="whitespace-pre-wrap wrap-anywhere">
                            {JSON.stringify(c.before, null, 2)} →{" "}
                            {JSON.stringify(c.after, null, 2)}
                          </pre>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => askAction([c], "structure")}
                          >
                            Discard structure change
                          </Button>
                        </section>
                      ),
                  )}
              </>
            }
            comments={Object.fromEntries(
              (group.rows ?? []).flatMap((row) => {
                const marker = result.data?.conflicts?.get(row.key);
                return marker
                  ? [
                      [
                        row.key,
                        <ApplyConflictRow
                          key={JSON.stringify([
                            row.key,
                            marker.version,
                            marker.requestId,
                          ])}
                          p={p}
                          rdb={database.id}
                          id={row.key}
                          marker={marker}
                          refresh={() => void result.refetch()}
                        />,
                      ],
                    ]
                  : [];
              }),
            )}
            selected={selectedIds.includes(group.target.id)}
            onSelectedChange={
              allowed
                ? (checked) =>
                    setSelected((ids) =>
                      toggleIncludedTargetSelection(
                        ids,
                        selectionGraph,
                        group.target.id,
                        checked,
                      ),
                    )
                : undefined
            }
          />
        ))}
      </LocalChangesScreen>
    </>
  );
}
