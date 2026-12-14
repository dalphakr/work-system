import { useQuery } from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import { ChooseIssueDialog } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import {
  DisabledHint,
  disabledEditHint,
  resolveEditBlock,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import { SchemaScreen } from "@work-system/ui/screens/structured-data/schema-screen";
import { NoAccessState } from "@work-system/ui/screens/structured-data/structured-data-states";
import { MoreMenu } from "@work-system/ui/screens/structured-data/structured-data-tab-headers";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  Layers,
  MessageCircle,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { LoadErrorEmpty, LoggedLoadError } from "../../load-error";
import {
  branchSchemaName,
  originalSchemaName,
  originalTableName,
} from "./branch-names";
import { CopyLinkMenuItem } from "./copy-link-menu-item";
import { deviceSchemas } from "./created-schema";
import { BranchPicker, EndedIssueNotice } from "./data-branch";
import { ExternalDatabaseUnavailable } from "./external-database-unavailable";
import {
  readSchemaAddress,
  schemaCommentsLocation,
  schemaLocation,
  tableLocation,
} from "./location";
import { NewTableDialog } from "./new-table-dialog";
import {
  mergeSchemaTables,
  SQL_SETUP_REQUIRED_MESSAGE,
} from "./new-table-helpers";
import { useWithPublishedStructure } from "./published-structure";
import {
  useDatabases,
  useSchemaDataChannel,
  useSchemas,
  useTables,
} from "./queries";
import { useSchemaBranch } from "./schema-branch";
import { DeleteSchemaDialog, RenameSchemaDialog } from "./schema-edit-dialogs";

export function SchemaDetails(p: ScreenProps) {
  const address = readSchemaAddress(p.location.id);
  const [creatingTable, setCreatingTable] = useState(false);
  const [choosingIssue, setChoosingIssue] = useState<"dialog" | "branch">();
  const [editingSchema, setEditingSchema] = useState<"rename" | "delete">();
  const list = useDatabases(p);
  const database = list.data?.rdbs.find((row) => row.name === address?.[0]);
  const details = useQuery({
    queryKey: [
      "rdb",
      p.session.workspace.id,
      p.session.member.id,
      "get",
      database?.id,
    ],
    queryFn: ({ signal }) => {
      if (!database) throw new Error("Missing database");
      return p.command(rdbCommands.get, { rdbId: database.id }, signal);
    },
    enabled: !!database,
  });
  const unavailable =
    database?.kind === "postgres" && database.status === "unavailable";
  const schemas = useSchemas(p, unavailable ? undefined : database?.id);
  const ctx = useSchemaBranch(p, database, address?.[2]);
  const { branch, issue, device: branches } = ctx;
  const branchId = ctx.id;
  // The Issue's open pull request still holds what an upload took off the device.
  const published = useWithPublishedStructure(
    p,
    database?.id,
    branchId,
    ctx.changes,
  );
  const rdbId = database?.id ?? "";
  // The address names the schema as the branch does (08 DV-01).
  const originalName =
    address && originalSchemaName(published.changes, rdbId, address[1]);
  const original = schemas.data?.schemas.find(
    (row) => row.name === originalName,
  );
  // Undefined when the branch deletes the schema.
  const branchName = original
    ? branchSchemaName(published.changes, rdbId, original.name)
    : address?.[1];
  const proposal =
    address &&
    database &&
    schemas.isSuccess &&
    !original &&
    deviceSchemas(published.changes, database.id).get(address[1]);
  const schema =
    original ?? (proposal && address ? { name: address[1] } : undefined);
  const tables = useTables(p, database?.id, original?.name);
  const comments = useSchemaDataChannel(
    p,
    database?.id,
    original?.name,
    !unavailable,
  );
  const awaitingBranch = !!address?.[2] && ctx.address.isFetching;
  const awaitingLocal =
    !!database &&
    (awaitingBranch ||
      (branchId && branchId !== "original" && issue.isFetching) ||
      published.loading ||
      (!!database.my_role &&
        ((branches.isPending && branches.fetchStatus === "fetching") ||
          (branch && branches.isSuccess && ctx.snapshot.isPending))));
  const layout = frameLayouts(useFramePlacement());
  const errors = [
    list.error,
    details.error,
    schemas.error,
    tables.error,
    comments.error,
    ctx.address.error,
    issue.error,
  ];
  const deletedFromCatalog =
    p.resourceDeleted && schemas.isSuccess && !schema && !awaitingLocal;
  const denied =
    !address ||
    (list.isSuccess && !database) ||
    (!!address?.[2] && ctx.address.isSuccess && !ctx.address.data) ||
    (!deletedFromCatalog &&
      schemas.isSuccess &&
      !schema &&
      !awaitingLocal &&
      !ctx.snapshot.isError) ||
    errors.some(
      (error) =>
        error instanceof CommandError && [403, 404].includes(error.status),
    );
  const editBlock =
    database && schema
      ? resolveEditBlock({
          client: branches.isSuccess ? "desktop" : "runtime-disconnected",
          database: {
            joined: !!database.my_role,
            readOnly: !database.can_write,
            reviewRequired: database.require_review,
          },
          branch: branch ?? { kind: "original" },
          productData:
            database.kind === "builtin" && schema.name === "work_system",
        })
      : undefined;
  const sqlSetupRequired = details.data?.sql_setup_required === true;
  const canCreate = Boolean(
    !denied &&
      database &&
      schema &&
      branchName &&
      details.isSuccess &&
      !sqlSetupRequired &&
      !editBlock &&
      branch &&
      !issue.isFetching,
  );
  const newTableHint =
    !branchName && schema
      ? "This schema is deleted on this branch."
      : editBlock && editBlock !== "review-required"
        ? disabledEditHint(editBlock)
        : sqlSetupRequired
          ? SQL_SETUP_REQUIRED_MESSAGE
          : editBlock
            ? undefined
            : branchId !== "original" && issue.isError
              ? "Choose an issue to edit"
              : undefined;
  // 08 DE-13 6: on Original with Require review on, New table asks for an issue.
  const choosesIssue = editBlock === "review-required" && !newTableHint;
  // 08 DE-07: rename and delete follow DE-13 1~5, SQL setup, DE-13 6, then
  // the public schema rule, in that order.
  const schemaEditHint =
    newTableHint ??
    (editBlock === "review-required"
      ? "Choose an issue to edit"
      : original?.name === "public"
        ? "The public schema can't be renamed or deleted."
        : undefined);
  const canEditSchema = canCreate && !!original && !schemaEditHint;
  useEffect(() => {
    if (editingSchema && !issue.isFetching && !canEditSchema)
      setEditingSchema(undefined);
  }, [editingSchema, issue.isFetching, canEditSchema]);
  useEffect(() => {
    if (creatingTable && (denied || (!issue.isFetching && !canCreate)))
      setCreatingTable(false);
  }, [creatingTable, denied, issue.isFetching, canCreate]);
  const { reportNotFound, setTitle } = p;
  const databaseMissing = list.isSuccess && !database;
  useEffect(() => {
    if (denied)
      reportNotFound?.(databaseMissing ? { immediate: true } : undefined);
    else if (schema && (tables.isSuccess || proposal))
      setTitle(branchName ?? schema.name);
    else if (deletedFromCatalog && address) setTitle(address[1]);
  }, [
    address,
    databaseMissing,
    deletedFromCatalog,
    denied,
    proposal,
    schema,
    branchName,
    tables.isSuccess,
    setTitle,
    reportNotFound,
  ]);

  // The header comes from the address, so it stays when only a later read fails (P-243).
  const schemaHeader = (actions: ReactNode) =>
    address && (
      <>
        <FrameHeader>
          <TabHeader
            layout={layout.header}
            path={[
              {
                label: database?.display_name ?? address[0],
                onSelect: () =>
                  p.navigate({
                    kind: "database",
                    id: address[0],
                    title: database?.display_name ?? address[0],
                  }),
              },
            ]}
            current={{ label: branchName ?? address[1], icon: <Layers /> }}
            actions={actions}
          />
          {layout.header !== "wide" && (
            <FrameHeaderAction>
              <div className="flex items-center gap-1">{actions}</div>
            </FrameHeaderAction>
          )}
        </FrameHeader>
        <EndedIssueNotice issue={issue.data} />
      </>
    );
  const loadFailed = (
    message: string,
    failed: { error: unknown; refetch: () => unknown },
  ) =>
    database && address ? (
      <>
        <LoggedLoadError message={message} error={failed.error} />
        <SchemaScreen
          databaseName={database.display_name}
          header={schemaHeader(
            <MoreMenu>
              <CopyLinkMenuItem
                location={schemaLocation(database.name, address[1], address[2])}
              />
            </MoreMenu>,
          )}
          content={{
            state: "error",
            message,
            onRetry: () => void failed.refetch(),
          }}
        />
      </>
    ) : (
      <LoadErrorEmpty
        message={message}
        error={failed.error}
        onRetry={() => void failed.refetch()}
      />
    );

  if (denied) return <NoAccessState />;
  if (unavailable)
    return <ExternalDatabaseUnavailable displayName={database.display_name} />;
  if (deletedFromCatalog && database)
    return (
      <SchemaScreen
        databaseName={database.display_name}
        header={schemaHeader(null)}
        content={{ state: "deleted" }}
      />
    );
  if (list.isError || schemas.isError) {
    return loadFailed("Couldn't load schemas.", list.isError ? list : schemas);
  }
  if (
    (ctx.snapshot.isError && !original) ||
    ctx.address.isError ||
    issue.isError
  ) {
    const failed = ctx.address.isError
      ? ctx.address
      : issue.isError
        ? issue
        : ctx.snapshot;
    return loadFailed("Couldn't load schema.", failed);
  }
  if (!schema || !database || awaitingBranch)
    return (
      <SchemaScreen
        header={schemaHeader(null)}
        databaseName={database?.display_name ?? address?.[0] ?? ""}
        content={{ state: "loading" }}
      />
    );
  const originalNames = new Set(
    tables.data?.tables.map((table) => table.name) ?? [],
  );
  const visibleTables =
    tables.data || proposal
      ? mergeSchemaTables(
          schema.name,
          tables.data?.tables ?? [],
          published.changes,
        ).map((table) =>
          branchName ? table : { ...table, branchStatus: "deleted" as const },
        )
      : undefined;
  const menu = (
    <MoreMenu>
      {canCreate ? (
        <DropdownMenuItem onClick={() => setCreatingTable(true)}>
          <PlusIcon aria-hidden />
          New table
        </DropdownMenuItem>
      ) : choosesIssue ? (
        <DropdownMenuItem onClick={() => setChoosingIssue("dialog")}>
          <PlusIcon aria-hidden />
          New table
        </DropdownMenuItem>
      ) : newTableHint ? (
        <DisabledHint hint={newTableHint} side="left">
          <DropdownMenuItem disabled>
            <PlusIcon aria-hidden />
            New table
          </DropdownMenuItem>
        </DisabledHint>
      ) : (
        <DropdownMenuItem disabled>
          <PlusIcon aria-hidden />
          New table
        </DropdownMenuItem>
      )}
      {original &&
        (
          [
            ["rename", "Rename…", PencilIcon],
            ["delete", "Delete schema…", Trash2Icon],
          ] as const
        ).map(([edit, label, Icon]) =>
          canEditSchema ? (
            <DropdownMenuItem key={edit} onClick={() => setEditingSchema(edit)}>
              <Icon aria-hidden />
              {label}
            </DropdownMenuItem>
          ) : schemaEditHint ? (
            <DisabledHint key={edit} hint={schemaEditHint} side="left">
              <DropdownMenuItem disabled>
                <Icon aria-hidden />
                {label}
              </DropdownMenuItem>
            </DisabledHint>
          ) : (
            <DropdownMenuItem key={edit} disabled>
              <Icon aria-hidden />
              {label}
            </DropdownMenuItem>
          ),
        )}
      <CopyLinkMenuItem
        location={schemaLocation(database.name, schema.name, address?.[2])}
      />
    </MoreMenu>
  );
  const commentsButton = (
    <Button
      variant="ghost"
      size="lg"
      aria-label="Comments"
      onClick={() =>
        p.navigate(schemaCommentsLocation(database.name, schema.name), {
          target: "drawer",
        })
      }
    >
      <MessageCircle aria-hidden="true" />
      {comments.isSuccess ? comments.data.threadCount : null}
    </Button>
  );
  const headerActions = (
    <>
      {original && commentsButton}
      {menu}
    </>
  );
  const activeSchema = branchName ?? schema.name;
  const dialog = creatingTable &&
    branchId &&
    (issue.isFetching || canCreate) && (
      <NewTableDialog
        key={JSON.stringify([database.id, activeSchema, branchId])}
        p={p}
        rdb={database.id}
        branch={branchId}
        schema={activeSchema}
        schemas={schemas.data?.schemas.map((entry) => entry.name) ?? []}
        branchChanges={published.changes}
        allowed={canCreate}
        close={() => setCreatingTable(false)}
      />
    );
  const screen = (
    <SchemaScreen
      databaseName={database.display_name}
      editBlock={
        editBlock === "review-required" && !choosesIssue ? undefined : editBlock
      }
      onNewTable={canCreate ? () => setCreatingTable(true) : undefined}
      onChooseIssue={() => setChoosingIssue("branch")}
      onOpenTable={(name, background) => {
        const shown = branchName ?? schema.name;
        // Only the branch knows a new or renamed table's address.
        const source = originalTableName(published.changes, database.id, {
          schema: shown,
          table: name,
        }).table;
        const branched =
          shown !== schema.name ||
          source !== name ||
          !originalNames.has(source);
        p.navigate(
          tableLocation(
            database.name,
            branched ? shown : schema.name,
            name,
            branched && branch?.kind === "issue"
              ? { branch: branch.issueKey }
              : undefined,
          ),
          {
            intent: "schemaTable",
            target: background ? "background" : undefined,
          },
        );
      }}
      header={schemaHeader(headerActions)}
      content={
        tables.isError
          ? {
              state: "error",
              message: "Couldn't load tables.",
              onRetry: () => void tables.refetch(),
            }
          : visibleTables
            ? {
                state: "ready",
                tables: visibleTables,
              }
            : { state: "loading" }
      }
    />
  );
  return (
    <>
      {dialog}
      {editingSchema === "rename" && branchId && original && (
        <RenameSchemaDialog
          key={JSON.stringify([
            database.id,
            branchName ?? original.name,
            branchId,
          ])}
          p={p}
          rdb={database.id}
          branch={branchId}
          schema={branchName ?? original.name}
          close={() => setEditingSchema(undefined)}
          saved={() => setEditingSchema(undefined)}
        />
      )}
      {editingSchema === "delete" && branchId && original && (
        <DeleteSchemaDialog
          key={JSON.stringify([
            database.id,
            branchName ?? original.name,
            branchId,
          ])}
          p={p}
          rdb={database.id}
          branch={branchId}
          schema={branchName ?? original.name}
          close={() => setEditingSchema(undefined)}
          saved={() => setEditingSchema(undefined)}
        />
      )}
      <ChooseIssueDialog
        open={choosingIssue === "dialog"}
        onOpenChange={(open) => setChoosingIssue(open ? "dialog" : undefined)}
        title="New table"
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
      {tables.isError && (
        <LoggedLoadError message="Couldn't load tables." error={tables.error} />
      )}
      {screen}
    </>
  );
}
