import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { aiModelCommands as models } from "@work-system/protocol/ai-model";
import { serverCodexCommands as server } from "@work-system/protocol/server-codex";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Toaster } from "@work-system/ui/components/ui/toast";
import {
  AuthCard,
  AuthScreen,
} from "@work-system/ui/screens/account/auth-layout";
import { WorkspaceModelScreen } from "@work-system/ui/screens/account/workspace-model-screen";
import { AgentsAppTabHeader } from "@work-system/ui/screens/ai-models/agents-app-menu";
import {
  type FallbackModel,
  FallbackOrderDialogContent,
} from "@work-system/ui/screens/ai-models/fallback-order-dialog";
import {
  type ModelsScreenContent,
  ModelsScreen as ModelsView,
} from "@work-system/ui/screens/ai-models/models-screen";
import { SidebarMenuItem } from "@work-system/ui/shell/sidebar-menu";
import { Box } from "lucide-react";
import { useState } from "react";
import { failureText } from "../../action-failure";
import type {
  AuthScreenProps,
  ScreenProps,
  Session,
  SidebarProps,
} from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { signOutOfWorkspace } from "../local/agent-exit-confirm";
import { accountKey, commands } from "./api";
import { Failure } from "./fields";
import { useAccountEvents } from "./live";
import { useModelActions } from "./model-actions";
import { useModelEntries } from "./model-entries";
import { providerName, type WorkspaceModel } from "./model-form";
import { ModelRegistration } from "./model-registration";

type FallbackKey = Pick<FallbackModel, "aiModelId" | "modelId">;

export function FirstModel({
  session,
  command,
  onAuthenticated,
  onSignIn,
}: Pick<AuthScreenProps, "command" | "onAuthenticated" | "onSignIn"> & {
  session: Session;
}) {
  useAccountEvents({ session, command });
  const [reconnectId, setReconnectId] = useState<string>();
  const [savedId, setSavedId] = useState<string>();
  const existing = useQuery({
    queryKey: [...accountKey(session), "models"],
    enabled: session.member.role === "owner",
    queryFn: ({ signal }) => command(models.list, {}, signal),
    retry: false,
  });
  const pending =
    existing.data?.models.filter(
      (row) =>
        row.scope === "workspace" &&
        row.provider === "chatgpt" &&
        row.method === "subscription" &&
        row.status === "pending",
    ) ?? [];
  const saved = pending.find((row) => row.id === savedId);
  const [signOutError, setSignOutError] = useState<unknown>();
  const signOut = () => signOutOfWorkspace(session, onSignIn, command);
  const requestSignOut = () => {
    setSignOutError(undefined);
    void signOut().catch(setSignOutError);
  };
  if (session.member.role !== "owner")
    return (
      <AuthScreen
        end={
          <Button variant="ghost" onClick={requestSignOut}>
            Sign out
          </Button>
        }
      >
        <AuthCard
          title="Add a workspace model"
          description="Ask the workspace owner to register the first shared model."
        >
          <Failure error={signOutError} />
        </AuthCard>
      </AuthScreen>
    );
  if (existing.isPending || existing.isError)
    return (
      <>
        <Failure error={signOutError} />
        <WorkspaceModelScreen
          {...(existing.isError
            ? { state: "error", onRetry: () => void existing.refetch() }
            : { state: "loading" })}
          onSignOut={requestSignOut}
        />
      </>
    );
  if (
    pending.length &&
    !existing.data?.serverLogins?.length &&
    savedId === undefined
  ) {
    const options = pending.map((row) => ({
      value: row.id,
      label:
        row.models.find((option) => option.modelId === row.defaultModelId)
          ?.alias || row.defaultModelId,
      modelId: row.defaultModelId,
    }));
    const selected = options.find((o) => o.value === reconnectId) ?? options[0];
    const isNew = reconnectId === "";
    const duplicate = (option: (typeof options)[number]) =>
      options.some((o) => o !== option && o.label === option.label);
    const describe = (option: (typeof options)[number]) => (
      <span className="grid min-w-0 text-left wrap-anywhere whitespace-normal">
        {option.label}
        {duplicate(option) && (
          <span className="font-mono text-xs break-all text-muted-foreground">
            {option.modelId}
          </span>
        )}
      </span>
    );
    return (
      <AuthScreen
        end={
          <Button variant="ghost" onClick={requestSignOut}>
            Sign out
          </Button>
        }
      >
        <AuthCard
          title="Add a workspace model"
          description="Workspace model connection"
        >
          <div className="grid min-w-0 gap-3">
            <Select
              value={isNew ? "" : selected?.value}
              onValueChange={(value) => {
                if (typeof value === "string") setReconnectId(value);
              }}
            >
              <SelectTrigger
                aria-label="Workspace model connection"
                className="w-full data-[size=default]:h-auto"
              >
                <SelectValue className="min-w-0">
                  {isNew ? "New connection" : selected && describe(selected)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {describe(o)}
                    </SelectItem>
                  ))}
                  <SelectItem value="">New connection</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <Failure error={signOutError} />
            <Button onClick={() => setSavedId(isNew ? "" : selected?.value)}>
              {isNew ? "Continue" : "Reconnect"}
            </Button>
          </div>
        </AuthCard>
      </AuthScreen>
    );
  }
  return (
    <ModelRegistration
      key={savedId ?? "new"}
      session={session}
      command={command}
      model={saved}
      restored={!saved ? existing.data?.serverLogins?.[0] : undefined}
      onSignOut={signOut}
      onSaved={() => onAuthenticated(session)}
    />
  );
}

export function ModelSidebar({ location, navigate }: SidebarProps) {
  return (
    <SidebarMenuItem
      icon={<Box />}
      label="Models"
      active={location.kind === "workspace-models"}
      onSelect={() => navigate({ kind: "workspace-models" })}
    />
  );
}

export function ModelsScreen(props: ScreenProps) {
  const { command, session } = props;
  useAccountEvents(props);
  const key = accountKey(session),
    modelKey = [...key, "models"];
  const client = useQueryClient();
  const [addScope, setAddScope] = useState<WorkspaceModel["scope"] | null>(
    null,
  );
  const list = useQuery({
    queryKey: modelKey,
    queryFn: ({ signal }) => command(models.list, {}, signal),
    retry: false,
  });
  const identity = useQuery({
    queryKey: [...key, "me"],
    queryFn: ({ signal }) => command(commands.getSession, {}, signal),
  });
  const members = useQuery({
    enabled:
      list.data?.models.some(
        (model) => model.scope === "workspace" && model.status !== "pending",
      ) ?? false,
    queryKey: [...key, "members", true],
    queryFn: ({ signal }) =>
      command(commands.listMembers, { includeDeactivated: true }, signal),
  });
  const memberNames = new Map(
    members.data?.members.map((member) => [member.id, member.name]),
  );
  const viewer = identity.isError ? undefined : identity.data?.member;
  const startAdding = (scope: WorkspaceModel["scope"]) => setAddScope(scope);
  const admin = !!viewer?.active && viewer.role !== "member";
  // P-148: a member manages the workspace subscriptions they registered.
  const manages = (r: WorkspaceModel) =>
    admin || (!!viewer?.active && r.ownerId === viewer.id);
  const rows = viewer?.active && !list.isError ? (list.data?.models ?? []) : [];
  const currentDefault = list.data?.default ?? null;
  const fallbackOrder = list.data?.fallbackOrder ?? [];
  // Rule 12-23: enabled workspace models other than the default can be fallbacks.
  const fallbackModels: FallbackModel[] = rows
    .filter((r) => r.scope === "workspace" && r.status !== "pending")
    .flatMap((r) =>
      r.models
        .filter(
          (m) =>
            m.enabled &&
            !(
              currentDefault?.aiModelId === r.id &&
              currentDefault.modelId === m.modelId
            ),
        )
        .map((m) => ({
          aiModelId: r.id,
          modelId: m.modelId,
          alias: m.alias,
          provider: providerName(r.provider),
        })),
    );
  const sameModel = (a: FallbackKey, b: FallbackKey) =>
    a.aiModelId === b.aiModelId && a.modelId === b.modelId;
  const [fallbackDraft, setFallbackDraft] = useState<FallbackModel[] | null>(
    null,
  );
  const fresh = {
    ...props,
    session: { ...session, member: viewer ?? session.member },
  };
  const signOut = useMutation({
    mutationFn: (aiModelId: string) => command(server.logout, { aiModelId }),
    onSuccess: async (result, aiModelId) => {
      client.setQueryData(
        [...key, "server-codex", aiModelId, "status"],
        result,
      );
      await client.invalidateQueries({ queryKey: modelKey });
    },
  });
  const {
    entries: registrations,
    failures,
    checkServerSignIn,
  } = useModelEntries(
    fresh,
    rows,
    memberNames,
    currentDefault,
    admin,
    fallbackOrder,
    signOut.variables === undefined
      ? undefined
      : {
          aiModelId: signOut.variables,
          pending: signOut.isPending,
          error: signOut.isError
            ? failureText("Couldn't sign out of server Codex.", signOut.error)
            : undefined,
        },
  );
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: modelKey }),
      client.invalidateQueries({ queryKey: [...key, "usage"] }),
      client.invalidateQueries({ queryKey: [...key, "device-catalog"] }),
      client.invalidateQueries({ queryKey: [...key, "server-codex"] }),
      client.invalidateQueries({
        queryKey: [...key, "subscription-harnesses"],
      }),
    ]);
  }
  // Personal aliases and switches live on the server. The connection belongs to the device.
  const entries = isIPad()
    ? registrations.map((entry) =>
        entry.scope === "personal" && entry.permissions
          ? {
              ...entry,
              permissions: { ...entry.permissions, canManageConnection: false },
            }
          : entry,
      )
    : registrations;
  const { handlers, dialog, error, resume } = useModelActions(
    fresh,
    rows,
    entries,
    admin,
    memberNames,
    refresh,
    currentDefault,
  );
  const saveFallback = useMutation({
    mutationFn: (order: FallbackModel[]) =>
      command(models.setFallbackOrder, {
        order: order.map(({ aiModelId, modelId }) => ({ aiModelId, modelId })),
      }),
    onSuccess: async () => {
      setFallbackDraft(null);
      await refresh();
    },
  });
  const openFallbackOrder = () => {
    saveFallback.reset();
    setFallbackDraft(
      fallbackOrder.flatMap(
        (entry) => fallbackModels.find((m) => sameModel(m, entry)) ?? [],
      ),
    );
  };
  const content: ModelsScreenContent =
    list.isError || identity.isError
      ? {
          state: "error",
          onRetry: () => {
            if (list.isError) void list.refetch();
            if (identity.isError) void identity.refetch();
          },
        }
      : !list.data || !viewer
        ? { state: "loading" }
        : {
            state: "ready",
            personal: entries.filter((entry) => entry.scope === "personal"),
            workspace: entries.filter(
              (entry) => entry.scope === "workspace" && !entry.pending,
            ),
          };
  const canAdd = viewer?.active && addScope === null;
  const addWorkspace = canAdd ? () => startAdding("workspace") : undefined;
  const layout =
    props.placement === "floating"
      ? "narrow"
      : props.placement === "drawer"
        ? "drawer"
        : "wide";
  return (
    <Toaster>
      <ModelsView
        header={
          <>
            <AgentsAppTabHeader
              screen="models"
              layout={layout}
              onAdd={addWorkspace}
            />
            {layout !== "wide" && addWorkspace && (
              <Button
                size="sm"
                variant="outline"
                className="self-end"
                onClick={addWorkspace}
              >
                Add model
              </Button>
            )}
            {rows
              .filter((r) => r.status === "pending")
              .map((r) => (
                <div
                  key={r.id}
                  className="flex items-center gap-2 px-4 text-sm"
                >
                  <span>{providerName(r.provider)} · Subscription pending</span>
                  {manages(r) && (!isIPad() || r.scope === "workspace") && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => resume(r.id)}
                    >
                      Finish setup
                    </Button>
                  )}
                </div>
              ))}
            <Failure error={error} />
            <Failure
              error={members.error}
              retry={() => void members.refetch()}
            />
            {failures.length > 0 && (
              <Failure
                error={failures[0]?.error}
                retry={() => {
                  for (const query of failures) void query.refetch();
                }}
              />
            )}
          </>
        }
        size={
          layout === "narrow"
            ? "floating"
            : layout === "drawer" || props.placement === "split"
              ? "compact"
              : "standard"
        }
        content={content}
        canManageWorkspace={admin}
        onAddModel={
          canAdd && !isIPad() ? () => startAdding("personal") : undefined
        }
        onOpenFallbackOrder={admin ? openFallbackOrder : undefined}
        onCheckServerSignIn={checkServerSignIn}
        onSignOutServer={(aiModelId) => signOut.mutate(aiModelId)}
        {...handlers}
      />
      {fallbackDraft && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saveFallback.isPending) setFallbackDraft(null);
          }}
        >
          <FallbackOrderDialogContent
            order={fallbackDraft}
            candidates={fallbackModels.filter(
              (m) => !fallbackDraft.some((d) => sameModel(d, m)),
            )}
            onOrderChange={setFallbackDraft}
            onSave={() => saveFallback.mutate(fallbackDraft)}
            saving={saveFallback.isPending}
            saveFailed={
              saveFallback.isError &&
              failureText(
                "Couldn't save the fallback order.",
                saveFallback.error,
              )
            }
          />
        </Dialog>
      )}
      {addScope && viewer?.active && (
        <ModelRegistration
          initialScope={addScope}
          restored={
            addScope === "workspace" ? list.data?.serverLogins?.[0] : undefined
          }
          session={fresh.session}
          command={command}
          onSaved={() => {
            setAddScope(null);
            void refresh();
          }}
          onClose={() => setAddScope(null)}
        />
      )}
      {dialog}
    </Toaster>
  );
}
