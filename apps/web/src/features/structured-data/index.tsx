import "../../ipad/tables.css";
import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { ChooseIssueDialog } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import {
  DisabledHint,
  disabledEditHint,
  resolveEditBlock,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import { DatabaseScreen } from "@work-system/ui/screens/structured-data/database-screen";
import {
  ItemListSkeleton,
  LoadErrorAlert,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { MoreMenu } from "@work-system/ui/screens/structured-data/structured-data-tab-headers";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  Box,
  ChartLine,
  CodeXml,
  Database,
  FileDiff,
  History,
  Layers,
  MessageCircle,
  Plus,
  RotateCwIcon,
  Settings,
  SettingsIcon,
  Table2,
  UnplugIcon,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { failureText } from "../../action-failure";
import { CommandError } from "../../api";
import type { Feature, ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { historyAccessChanged } from "../../history-access";
import { LoadErrorEmpty, LoadErrorLine } from "../../load-error";
import { branchSchemaName } from "./branch-names";
import { deviceSchemas } from "./created-schema";
import { BranchPicker, EndedIssueNotice } from "./data-branch";
import { useDatabaseMembersDialog } from "./database-members";
import { DatabaseMenu } from "./database-menu";
import { DeviceChangesScreen } from "./device-changes-screen";
import { EntitiesList, EntityDetails } from "./entities";
import { EntityRowDetails } from "./entity-row";
import { useExternalDatabaseDisconnect } from "./external-database-disconnect";
import { LoadErrorTab } from "./load-error-tab";
import {
  databaseCommentsLocation,
  databaseSettingsLocation,
  schemaLocation,
} from "./location";
import { MetricDetails, MetricsList } from "./metrics";
import { NewSchemaDialog } from "./new-schema-dialog";
import {
  branchTableCountChange,
  SQL_SETUP_REQUIRED_MESSAGE,
} from "./new-table-helpers";
import { useWithPublishedStructure } from "./published-structure";
import { useDatabases, useDataChannel, useSchemas } from "./queries";
import { DatabaseReviewSettings } from "./review-settings";
import { SchemaDetails } from "./schema";
import { useSchemaBranch } from "./schema-branch";
import { SqlEditor } from "./sql-editor";
import { TableDetails } from "./table";
import { DataComments, TableComments } from "./table-comments";

function DatabaseDetails(p: ScreenProps) {
  const list = useDatabases(p);
  const selected = list.data?.rdbs.find(
    (database) => database.name === p.location.id,
  );
  const schemas = useSchemas(
    p,
    selected?.status === "available" ? selected.id : undefined,
  );
  const comments = useDataChannel(
    p,
    selected?.id,
    undefined,
    undefined,
    !!selected,
  );
  const details = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "get",
      selected?.id,
    ],
    queryFn: ({ signal }) => {
      if (!selected) throw new Error("Missing database");
      return p.command(rdbCommands.get, { rdbId: selected.id }, signal);
    },
    enabled: !!selected,
  });
  const client = useQueryClient();
  const scope = ["rdb", p.session.workspace.id, p.session.member.id];
  const refreshKey = [...scope, "refresh-structure", selected?.id];
  const refreshState = useMutationState({
    filters: { mutationKey: refreshKey, exact: true },
    select: ({ state }) => state,
  }).at(-1);
  const refreshing = refreshState?.status === "pending";
  const refresh = useMutation({
    mutationKey: refreshKey,
    mutationFn: (rdbId: string) =>
      p.command(rdbCommands.refreshStructure, { rdbId }),
    onSuccess: async ({ rdbId }) => {
      await Promise.all(
        ["schemas", "tables", "get"].map((kind) =>
          client.invalidateQueries({
            queryKey: [...scope, kind, rdbId],
          }),
        ),
      );
    },
    onError: async (error) => {
      if (error instanceof CommandError && [403, 404].includes(error.status)) {
        window.dispatchEvent(new Event(historyAccessChanged));
        await client.invalidateQueries({ queryKey: scope });
      }
    },
  });
  const membership = useMutation({
    mutationFn: ({
      rdbId,
      action,
    }: {
      rdbId: string;
      action: "join" | "leave";
    }) => p.command(rdbCommands[action], { rdbId }),
    onSettled: () =>
      client.invalidateQueries({
        queryKey: ["rdb", p.session.workspace.id, p.session.member.id],
      }),
  });
  const layout = frameLayouts(useFramePlacement());
  const database = details.data;
  const disconnect = useExternalDatabaseDisconnect(p, selected);
  const members = useDatabaseMembersDialog(p, selected && details.data);
  const branch = useSchemaBranch(p, selected?.my_role ? database : undefined);
  // The Issue's open pull request still holds what an upload took off the device.
  const { changes: branchChanges } = useWithPublishedStructure(
    p,
    selected?.my_role ? database?.id : undefined,
    branch.id,
    branch.changes,
  );
  const dialogScope = JSON.stringify([
    p.session.workspace.id,
    p.session.member.id,
    database?.id,
    branch.id,
  ]);
  const [creation, setCreation] = useState<string>();
  const [choosingIssue, setChoosingIssue] = useState<"dialog" | "branch">();
  const proposed = deviceSchemas(branchChanges, database?.id ?? "");
  for (const entry of schemas.data?.schemas ?? []) proposed.delete(entry.name);
  const databaseChanges = branchChanges.filter(
    (change) => change.rdbId === database?.id,
  );
  const block =
    database &&
    resolveEditBlock({
      client: branch.device.isSuccess ? "desktop" : "runtime-disconnected",
      database: {
        joined: !!database.my_role && !!selected?.my_role,
        readOnly: !database.can_write,
        reviewRequired: database.require_review,
      },
      branch: branch.branch ?? { kind: "original" },
      productData: false,
    });
  const canCreate = !!(
    branch.branch &&
    branch.id &&
    database &&
    !database.sql_setup_required &&
    !block &&
    schemas.isSuccess
  );
  const hint =
    block && block !== "review-required"
      ? disabledEditHint(block)
      : database?.sql_setup_required
        ? SQL_SETUP_REQUIRED_MESSAGE
        : block && disabledEditHint(block);
  // 08 DE-13 6: on Original with Require review on, New schema asks for an issue.
  const choosesIssue =
    block === "review-required" &&
    !!database &&
    !database.sql_setup_required &&
    schemas.isSuccess;
  const denied =
    (!list.isError && list.isSuccess && !selected) ||
    [details.error, schemas.error].some(
      (error) =>
        error instanceof CommandError && [403, 404].includes(error.status),
    );
  const { reportNotFound, setTitle } = p;
  useEffect(() => {
    if (denied) reportNotFound?.();
    else if (database) setTitle(database.display_name);
  }, [database, denied, reportNotFound, setTitle]);
  if (list.isError)
    return (
      <LoadErrorEmpty
        message="Couldn't load databases."
        error={list.error}
        onRetry={() => void list.refetch()}
      />
    );
  if (denied) return <NoAccessState />;
  if (details.isError)
    return selected ? (
      <LoadErrorTab
        layout={layout.header}
        path={[]}
        current={{ label: selected.display_name, icon: <Database /> }}
        message="Couldn't load database."
        error={details.error}
        onRetry={() => void details.refetch()}
      />
    ) : (
      <LoadErrorEmpty
        message="Couldn't load database."
        error={details.error}
        onRetry={() => void details.refetch()}
      />
    );
  if (!database) return <ItemListSkeleton />;
  const refreshStructure = () => {
    if (!client.isMutating({ mutationKey: refreshKey, exact: true }))
      refresh.mutate(database.id);
  };
  const menu = (
    <MoreMenu>
      <DropdownMenuItem
        onClick={() => p.navigate(databaseSettingsLocation(database.name))}
      >
        <SettingsIcon aria-hidden />
        Settings
      </DropdownMenuItem>
      <DropdownMenuItem disabled={refreshing} onClick={refreshStructure}>
        <RotateCwIcon aria-hidden />
        Refresh
      </DropdownMenuItem>
      {disconnect && (
        <DropdownMenuItem variant="destructive" onClick={disconnect.open}>
          <UnplugIcon aria-hidden />
          Disconnect…
        </DropdownMenuItem>
      )}
    </MoreMenu>
  );
  const actions = (
    <>
      <Button
        variant="ghost"
        size="lg"
        aria-label="Comments"
        onClick={() =>
          p.navigate(databaseCommentsLocation(database.name), {
            target: "drawer",
          })
        }
      >
        <MessageCircle aria-hidden="true" />
        {comments.isSuccess ? comments.data.threadCount : null}
      </Button>
      <Button variant="ghost" size="lg" onClick={members.open}>
        <Users aria-hidden="true" />
        <span>
          {database.member_count}{" "}
          {database.member_count === 1 ? "member" : "members"}
        </span>
      </Button>
      {menu}
    </>
  );
  return (
    <section
      aria-label="Database details"
      className="flex h-full min-h-0 flex-col"
    >
      <FrameHeader>
        <TabHeader
          layout={layout.header}
          path={[]}
          current={{ label: database.display_name, icon: <Database /> }}
          actions={actions}
        />
        {layout.header !== "wide" && (
          <FrameHeaderAction>{actions}</FrameHeaderAction>
        )}
      </FrameHeader>
      {refreshing ? (
        <p
          role="status"
          className="flex items-center gap-2 px-4 py-2 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden />
          Refreshing database structure…
        </p>
      ) : (
        refreshState?.status === "error" && (
          <LoadErrorLine
            className="px-4 py-2"
            message="Couldn't refresh the database structure."
            error={refreshState.error}
            onRetry={refreshStructure}
          />
        )
      )}
      <EndedIssueNotice issue={branch.issue.data} />
      {disconnect?.dialog}
      {members.dialog}
      <ChooseIssueDialog
        open={choosingIssue === "dialog"}
        onOpenChange={(open) => setChoosingIssue(open ? "dialog" : undefined)}
        title="New schema"
        databaseName={database.display_name}
        onChooseIssue={() => setChoosingIssue("branch")}
      />
      {choosingIssue === "branch" && (
        <BranchPicker
          p={p}
          initialOpen
          onClose={() => setChoosingIssue(undefined)}
        />
      )}
      {creation === dialogScope && canCreate && branch.id && (
        <NewSchemaDialog
          key={dialogScope}
          p={p}
          rdb={database.id}
          branch={branch.id}
          close={() => setCreation(undefined)}
          saved={() => setCreation(undefined)}
        />
      )}
      <DatabaseScreen
        schemaAction={
          canCreate ? (
            <Button size="sm" onClick={() => setCreation(dialogScope)}>
              <Plus />
              New schema
            </Button>
          ) : choosesIssue ? (
            <Button size="sm" onClick={() => setChoosingIssue("dialog")}>
              <Plus />
              New schema
            </Button>
          ) : (
            hint && (
              <DisabledHint hint={hint}>
                <Button size="sm" disabled>
                  <Plus />
                  New schema
                </Button>
              </DisabledHint>
            )
          )
        }
        onOpenSchema={(name) =>
          p.navigate(
            schemaLocation(
              database.name,
              name,
              (proposed.has(name) ||
                !schemas.data?.schemas.some((entry) => entry.name === name)) &&
                branch.branch?.kind === "issue"
                ? branch.branch.issueKey
                : undefined,
            ),
          )
        }
        joinPending={membership.isPending}
        onJoin={() => membership.mutate({ rdbId: database.id, action: "join" })}
        content={
          schemas.isError && selected?.status !== "unavailable"
            ? {
                state: "error",
                message: "Couldn't load schemas",
                onRetry: () => void schemas.refetch(),
              }
            : schemas.data || selected?.status === "unavailable"
              ? {
                  state: "ready",
                  database: {
                    name: database.name,
                    displayName: database.display_name,
                    source: {
                      kind:
                        database.kind === "postgres" ? "postgres" : "built-in",
                    },
                    serverVersion:
                      database.server_version &&
                      `PostgreSQL ${database.server_version}`,
                    visibility: database.visibility,
                    joined: database.my_role !== null,
                    reviewRequired: database.require_review,
                    readOnly: !(selected?.can_write ?? database.can_write),
                    unavailable: selected?.status === "unavailable",
                    schemas: [
                      ...(selected?.status === "available"
                        ? (schemas.data?.schemas ?? []).map((schema) => {
                            const branchName = branchSchemaName(
                              databaseChanges,
                              database.id,
                              schema.name,
                            );
                            // A renamed schema goes by its branch name and a deleted one stays listed (08 DV-01, P-282).
                            return {
                              ...schema,
                              name: branchName ?? schema.name,
                              table_count:
                                schema.table_count +
                                branchTableCountChange(
                                  schema.name,
                                  databaseChanges,
                                ),
                              branchStatus:
                                branchName === undefined
                                  ? ("deleted" as const)
                                  : branchName !== schema.name
                                    ? ("renamed" as const)
                                    : undefined,
                              previousName:
                                branchName !== undefined &&
                                branchName !== schema.name
                                  ? schema.name
                                  : undefined,
                            };
                          })
                        : []),
                      ...Array.from(proposed, ([name, entry]) => ({
                        name,
                        table_count: entry.tables.size,
                        branchStatus: "added" as const,
                        previousName: undefined,
                      })),
                    ]
                      .toSorted(
                        (a, b) =>
                          Number(a.name === "work_system") -
                          Number(b.name === "work_system"),
                      )
                      .map((schema) => ({
                        name: schema.name,
                        locked:
                          database.kind === "builtin" &&
                          schema.name === "work_system",
                        tableCount: schema.table_count,
                        branchStatus: schema.branchStatus,
                        previousName: schema.previousName,
                      })),
                  },
                }
              : { state: "loading" }
        }
      />
      {refresh.isError && refresh.variables === database.id && (
        <LoadErrorAlert
          message="Couldn't load schemas"
          onRetry={() => refresh.mutate(database.id)}
        />
      )}
      {membership.isError && membership.variables.rdbId === database.id && (
        <p role="alert" className="text-sm text-destructive">
          {failureText(
            "Couldn't update database membership.",
            membership.error,
          )}
        </p>
      )}
    </section>
  );
}

export const feature: Feature = {
  id: "structured-data",
  sidebar: [
    {
      id: "databases",
      app: "data",
      title: "Databases",
      ownHeading: true,
      component: DatabaseMenu,
    },
  ],
  screens: [
    {
      kind: "database-entities",
      title: "Entities",
      icon: Box,
      component: EntitiesList,
    },
    {
      kind: "database-entity",
      title: "Entity",
      icon: Box,
      component: EntityDetails,
    },
    {
      kind: "database-entity-row",
      title: "Entity",
      icon: Box,
      component: EntityRowDetails,
    },
    {
      kind: "database-sql-editor",
      title: "SQL editor",
      icon: CodeXml,
      component: SqlEditor,
    },
    {
      kind: "database-metrics",
      title: "Metrics",
      icon: ChartLine,
      component: MetricsList,
    },
    {
      kind: "database-metric-view",
      title: "Metric View",
      icon: ChartLine,
      component: MetricDetails,
    },
    {
      kind: "database-settings",
      title: "Database settings",
      icon: Settings,
      component: DatabaseReviewSettings,
    },
    {
      kind: "database-local-changes",
      title: "Local changes",
      icon: FileDiff,
      component: DeviceChangesScreen,
    },
    {
      kind: "database-comments",
      title: "Comments",
      icon: MessageCircle,
      component: DataComments,
    },
    {
      kind: "database-schema-comments",
      title: "Comments",
      icon: MessageCircle,
      component: DataComments,
    },
    {
      kind: "database-metric-view-comments",
      title: "Comments",
      icon: MessageCircle,
      component: DataComments,
    },
    {
      kind: "database-table-comments",
      title: "Comments",
      icon: MessageCircle,
      component: TableComments,
    },
    {
      kind: "database-table-history",
      title: "History",
      icon: History,
      component: TableDetails,
    },
    {
      kind: "database-table",
      title: "Table",
      icon: Table2,
      component: TableDetails,
    },
    {
      kind: "database-schema",
      title: "Schema",
      icon: Layers,
      component: SchemaDetails,
    },
    {
      kind: "database",
      title: "Database",
      icon: Database,
      component: DatabaseDetails,
    },
  ],
};
