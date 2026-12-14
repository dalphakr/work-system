import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { TurnOffReviewAlertContent } from "@work-system/ui/screens/structured-data/database-dialogs";
import {
  DatabaseSettingsLoading,
  DatabaseSettingsScreen,
  DatabaseSettingsTabHeader,
} from "@work-system/ui/screens/structured-data/database-settings-screen";
import {
  LoadErrorAlert,
  NoAccessState,
} from "@work-system/ui/screens/structured-data/structured-data-states";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { notifyFailure } from "../../action-failure";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { useDatabaseMembersDialog } from "./database-members";
import {
  addressDenied,
  safeConnectionError,
  sslModes,
  useExternalConnection,
} from "./external-connection";
import { useExternalDatabaseDisconnect } from "./external-database-disconnect";
import { applyStructureEvent, refreshReviewPolicy } from "./structure-events";

export function DatabaseSettings({
  p,
  database,
}: {
  p: ScreenProps;
  database: RdbSummary;
}) {
  const client = useQueryClient();
  const layout = frameLayouts(useFramePlacement());
  const toast = useFrameToastManager();
  const draft = useExternalConnection(p.command);
  const request = useRef<AbortController | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const workspace = p.session.workspace.id;
  const member = p.session.member.id;
  useEffect(() => () => request.current?.abort(), []);

  const details = useQuery({
    queryKey: ["rdb", workspace, member, "get", database.id],
    queryFn: ({ signal }) =>
      p.command(rdbCommands.get, { rdbId: database.id }, signal),
    retry: false,
  });
  const [confirm, setConfirm] = useState(false);
  const [nameDraft, setNameDraft] = useState<string>();
  const role = details.data?.my_role;
  const canEdit = role === "owner" || role === "admin";
  const disconnect = useExternalDatabaseDisconnect(p, details.data);
  const members = useDatabaseMembersDialog(p, details.data);
  const update = () =>
    applyStructureEvent(
      { type: "rdb.updated", payload: { rdbId: database.id } },
      client,
      workspace,
      member,
      window,
    );

  const policy = useMutation({
    mutationFn: (
      fields: Partial<
        Pick<RdbSummary, "display_name" | "visibility" | "require_review">
      >,
    ) => p.command(rdbCommands.update, { ...fields, rdbId: database.id }),
    onSuccess: (_, fields) => {
      if (fields.display_name !== undefined) setNameDraft(undefined);
      toast?.add({ title: "Database settings saved.", type: "success" });
    },
    onError: (error, fields) =>
      notifyFailure(toast, "Couldn't save database settings.", error, () => {
        if (canEdit) policy.mutate(fields);
      }),
    onSettled: () => {
      setConfirm(false);
      return refreshReviewPolicy(client, workspace, member, database.id);
    },
  });
  const roleRefresh = useMutation({
    mutationFn: () =>
      p.command(rdbCommands.refreshStructure, { rdbId: database.id }),
    onSuccess: () => {
      update();
      return details.refetch();
    },
    onError: (error) =>
      notifyFailure(toast, "Couldn't refresh the database.", error, () =>
        roleRefresh.mutate(),
      ),
  });
  useEffect(() => {
    if (!canEdit) {
      setConfirm(false);
      setNameDraft(undefined);
    }
  }, [canEdit]);

  async function save() {
    if (
      !canEdit ||
      draft.test.state !== "connected" ||
      !draft.connection ||
      request.current
    )
      return;
    const pending = new AbortController();
    request.current = pending;
    setSaving(true);
    try {
      await p.command(
        rdbCommands.update,
        {
          rdbId: database.id,
          connection: draft.connection,
          included_schemas: draft.test.schemas
            .filter(({ selected }) => selected)
            .map(({ name }) => name),
        },
        pending.signal,
      );
      if (pending.signal.aborted) return;
      draft.reset();
      update();
      toast?.add({ title: "Connection saved", type: "success" });
    } catch (error) {
      if (pending.signal.aborted) return;
      if (error instanceof CommandError && [403, 404].includes(error.status)) {
        draft.reset();
        update();
        return;
      }
      const message = safeConnectionError(error, "connect");
      if (
        message === addressDenied ||
        (error instanceof CommandError && error.code === "rdb_unavailable")
      )
        draft.fail(message);
      else
        toast?.add({
          title: "Couldn't save the connection.",
          type: "error",
        });
    } finally {
      request.current = undefined;
      if (!pending.signal.aborted) setSaving(false);
    }
  }

  if (
    details.error instanceof CommandError &&
    [403, 404].includes(details.error.status)
  )
    return <NoAccessState />;
  if (details.isError)
    return (
      <LoadErrorAlert
        message="Couldn't load database settings"
        onRetry={() => void details.refetch()}
      />
    );
  const data = details.data;
  const header = (
    <FrameHeader>
      <DatabaseSettingsTabHeader
        layout={layout.header}
        databaseName={database.display_name}
      />
    </FrameHeader>
  );
  if (!data) return <DatabaseSettingsLoading header={header} />;

  return (
    <>
      <DatabaseSettingsScreen
        header={header}
        sqlSetup={
          data.sql_setup_required && (
            <Alert>
              <TriangleAlertIcon />
              <AlertTitle>SQL setup required</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>
                  Ask your database administrator to create the Work System SQL
                  roles using the{" "}
                  <a
                    href="https://github.com/jin-su-choi/work-system-app/blob/main/ops/README.md#기본-rdb의-사용자-sql-역할-p-213-d5"
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2"
                  >
                    installation guide
                  </a>
                  .
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={roleRefresh.isPending}
                  onClick={() => roleRefresh.mutate()}
                >
                  {roleRefresh.isPending && <Spinner />}Refresh
                </Button>
              </AlertDescription>
            </Alert>
          )
        }
        database={{
          name: data.name,
          displayName: data.display_name,
          source:
            data.kind === "postgres"
              ? { kind: "postgres" }
              : { kind: "built-in" },
          visibility: data.visibility,
          joined: data.my_role !== null,
          reviewRequired: data.require_review,
          readOnly: !data.can_write,
          schemas: [],
        }}
        canManage={canEdit}
        canManageConnection={canEdit}
        changingVisibility={policy.isPending}
        changingReview={policy.isPending}
        canDisconnect={!!disconnect}
        draftDisplayName={nameDraft ?? data.display_name}
        onDraftDisplayNameChange={setNameDraft}
        savingDisplayName={policy.isPending}
        onSaveDisplayName={() => {
          const display_name = nameDraft?.trim();
          if (
            canEdit &&
            !policy.isPending &&
            display_name &&
            display_name !== data.display_name
          )
            policy.mutate({ display_name });
        }}
        onVisibilityChange={(visibility) => {
          if (canEdit && !policy.isPending && visibility !== data.visibility)
            policy.mutate({ visibility });
        }}
        onReviewChange={(require_review) => {
          if (
            !canEdit ||
            policy.isPending ||
            require_review === data.require_review
          )
            return;
          if (require_review) policy.mutate({ require_review });
          else setConfirm(true);
        }}
        memberCount={data.member_count}
        onOpenMembers={members.open}
        schemas={
          canEdit && draft.test.state === "connected"
            ? draft.test.schemas
            : data.included_schemas?.map((name) => ({ name, selected: true }))
        }
        onSchemaToggle={
          canEdit && draft.test.state === "connected"
            ? draft.toggleSchema
            : undefined
        }
        connection={
          canEdit && data.kind === "postgres"
            ? {
                values: draft.values,
                test: draft.test,
                canTest: !!draft.connection,
                saving,
                allowedSslModes: sslModes,
                hostError: draft.hostError,
                onValuesChange: draft.update,
                onTest: () => void draft.probe(data.included_schemas),
                onSave: () => void save(),
              }
            : undefined
        }
        onDisconnect={disconnect?.open}
      />
      {canEdit && data.require_review && (
        <AlertDialog
          open={confirm}
          onOpenChange={(open) => !policy.isPending && setConfirm(open)}
        >
          <TurnOffReviewAlertContent
            databaseName={data.display_name}
            pending={policy.isPending}
            onConfirm={() => {
              if (!policy.isPending) policy.mutate({ require_review: false });
            }}
          />
        </AlertDialog>
      )}
      {disconnect?.dialog}
      {members.dialog}
    </>
  );
}
