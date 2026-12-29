import { useMutation } from "@tanstack/react-query";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { toast } from "@work-system/ui/components/ui/toast";
import { ModelScopeDialog } from "@work-system/ui/screens/ai-models/model-scope-dialog";
import type {
  AIModelEntry,
  ModelsScreenProps,
} from "@work-system/ui/screens/ai-models/models-screen";
import { type ReactNode, useState } from "react";
import { failureReason, notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import {
  hasLocalRuntime,
  LocalCommandError,
  localRuntimeUnavailable,
} from "../local/client";
import { personalModels } from "../local/personal-models";
import { Failure } from "./fields";
import {
  EditEndpointModel,
  providerName,
  type WorkspaceModel,
} from "./model-form";
import { ModelRegistration } from "./model-registration";
import { ModelUsage } from "./model-usage";

import { ServerRelogin } from "./server-relogin";

type Panel =
  | "relogin"
  | "usage"
  | "register"
  | "edit"
  | "remove"
  | "promote"
  | "demote";
type Props = Pick<ScreenProps, "session" | "command" | "navigate">;

export function useModelActions(
  p: Props,
  rows: WorkspaceModel[],
  entries: AIModelEntry[],
  admin: boolean,
  memberNames: ReadonlyMap<string, string>,
  refresh: () => Promise<unknown>,
  currentDefault: { aiModelId: string; modelId: string } | null,
) {
  const [panel, setPanel] = useState<{ id: string; kind: Panel } | null>(null);
  const [confirmPersonal, setConfirmPersonal] = useState(false);
  const find = (id: string) => rows.find((row) => row.id === id);
  const entry = (id: string) => entries.find((row) => row.id === id);
  const isDefault = (id: string) => currentDefault?.aiModelId === id;
  const blocked = (id: string) =>
    isDefault(id) ||
    entry(id)?.lastWorkspaceModel ||
    find(id)?.reason === "default_model_unavailable";
  const canEdit = (id: string) => !!entry(id)?.permissions?.canEdit;
  const canOpen = (id: string, kind: Panel) => {
    const allowed = entry(id)?.permissions;
    if (!allowed) return false;
    if (
      isIPad() &&
      find(id)?.scope === "personal" &&
      (kind === "register" || kind === "relogin" || kind === "edit")
    )
      return false;
    if (kind === "relogin") return allowed.canEdit;
    if (kind === "usage") return true;
    if (kind === "remove") return allowed.canRemove && !blocked(id);
    if (kind === "promote" || kind === "demote")
      return allowed.canChangeScope && !blocked(id);
    return allowed.canEdit;
  };
  const open = (id: string, kind: Panel) => {
    if (canOpen(id, kind)) {
      change.reset();
      setConfirmPersonal(false);
      setPanel({ id, kind });
    }
  };
  const close = () => setPanel(null);
  const change = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: async () => {
      close();
      await refresh();
    },
  });
  const save = (fn: () => Promise<unknown>): void =>
    change.mutate(fn, {
      onError: (error) => {
        notifyFailure(toast, "Couldn't save this setting.", error, () => {
          save(fn);
        });
      },
    });
  const alter = (
    id: string,
    modelId: string,
    patch: { alias?: string; enabled?: boolean },
  ) => {
    const row = find(id);
    if (
      !row ||
      !canEdit(id) ||
      change.isPending ||
      (isDefault(id) &&
        currentDefault?.modelId === modelId &&
        patch.enabled === false)
    )
      return;
    save(() =>
      p.command(aiModelCommands.update, {
        aiModelId: id,
        models: row.models.map((m) =>
          m.modelId === modelId ? { ...m, ...patch } : m,
        ),
      }),
    );
  };
  const refreshModels = (id: string) => {
    const row = find(id);
    if (!row || !canEdit(id) || change.isPending) return;
    if (isIPad() && row.scope === "personal") return;
    if (row.scope === "personal" && row.method === "subscription") {
      open(id, "register");
      return;
    }
    const request = change.mutateAsync(async () => {
      if (row.scope === "workspace")
        return p.command(aiModelCommands.refresh, { aiModelId: id });
      if (!hasLocalRuntime()) throw new Error(localRuntimeUnavailable);
      const catalog = await personalModels.catalog(id);
      return p.command(aiModelCommands.refresh, {
        aiModelId: id,
        models: catalog.models.map(
          (m) =>
            row.models.find((option) => option.modelId === m.id) ?? {
              modelId: m.id,
              alias: (m.displayName || m.id).slice(0, 40),
              enabled: false,
            },
        ),
      });
    });
    void toast
      .promise(request, {
        loading: "Refreshing models…",
        success: "Models refreshed.",
        error: (error: unknown) => ({
          title: "Couldn't refresh models.",
          description: failureReason(error),
        }),
      })
      .catch(() => {
        // The mutation records the error and the toast reports it.
      });
  };
  const handlers = {
    onSignInAgain: (id: string) => {
      open(id, "relogin");
    },
    onEnterKey: (id: string) => open(id, "register"),
    onEdit: (id: string) => {
      const row = find(id);
      open(
        id,
        row?.scope === "personal" || row?.method === "subscription"
          ? "register"
          : "edit",
      );
    },
    onRefreshModels: refreshModels,
    onViewUsage: (id: string) => open(id, "usage"),
    onAliasChange: (id: string, m: string, alias: string) =>
      alter(id, m, { alias }),
    onModelEnabledChange: (id: string, m: string, enabled: boolean) =>
      alter(id, m, { enabled }),
    onSetWorkspaceDefault: (id: string, modelId: string) => {
      const row = find(id);
      if (
        admin &&
        row?.scope === "workspace" &&
        row.models.some((m) => m.modelId === modelId && m.enabled) &&
        !change.isPending
      )
        save(() =>
          p.command(aiModelCommands.setDefault, { aiModelId: id, modelId }),
        );
    },
    onUseAsWorkspaceModel: (id: string) => open(id, "promote"),
    onMakePersonal: (id: string) => open(id, "demote"),
    onRemove: (id: string) => open(id, "remove"),
  } satisfies Partial<ModelsScreenProps>;
  const row = panel && find(panel.id);
  const saved = () => {
    close();
    void refresh();
  };
  let dialog: ReactNode;
  if (panel && row && canOpen(row.id, panel.kind)) {
    const title = providerName(row.provider);
    const defaultId = isDefault(row.id) ? currentDefault?.modelId : undefined;
    switch (panel.kind) {
      case "relogin":
        dialog = (
          <ServerRelogin
            key={row.id}
            {...p}
            model={row}
            workspaceDefaultId={defaultId}
            onClose={close}
          />
        );
        break;
      case "usage":
        dialog = (
          <ModelUsage
            subscriptionLimits={entry(row.id)?.limits}
            {...p}
            model={row}
            memberNames={memberNames}
            onClose={close}
          />
        );
        break;
      case "register":
        dialog = (
          <ModelRegistration
            {...p}
            model={row}
            workspaceDefaultId={defaultId}
            onSaved={saved}
            onClose={close}
          />
        );
        break;
      case "edit":
      case "promote":
        dialog = (
          <Dialog
            open
            onOpenChange={(value) => {
              if (!value) close();
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {panel.kind === "promote"
                    ? "Use as a workspace model"
                    : "Edit model"}
                </DialogTitle>
              </DialogHeader>
              <DialogBody className="max-h-120 overflow-auto">
                <EditEndpointModel
                  command={p.command}
                  model={row}
                  promote={panel.kind === "promote"}
                  workspaceDefaultId={defaultId}
                  onMakePersonal={
                    panel.kind === "edit" && canOpen(row.id, "demote")
                      ? () => {
                          change.reset();
                          setConfirmPersonal(true);
                        }
                      : undefined
                  }
                  canEditLimit={row.ownerId === p.session.member.id}
                  onSaved={saved}
                />
              </DialogBody>
            </DialogContent>
          </Dialog>
        );
        break;
    }
    const action =
      panel.kind === "edit" && confirmPersonal ? "demote" : panel.kind;
    if (
      (action === "demote" || action === "remove") &&
      canOpen(row.id, action)
    ) {
      const target =
        row.models.find(
          (m) => m.modelId === (defaultId ?? row.defaultModelId),
        ) ?? row.models[0];
      dialog = (
        <>
          {dialog}
          <ModelScopeDialog
            action={action}
            alias={target?.alias || target?.modelId || title}
            provider={title}
            modelIds={
              row.models.length
                ? row.models.map((m) => m.modelId)
                : [row.defaultModelId]
            }
            workspace={
              row.scope === "workspace" ? p.session.workspace.name : undefined
            }
            pending={change.isPending}
            error={<Failure error={change.error} />}
            onClose={() => {
              change.reset();
              if (panel.kind === "edit") setConfirmPersonal(false);
              else close();
            }}
            onConfirm={() =>
              change.mutate(async () => {
                if (!canOpen(row.id, action)) return;
                if (action === "demote")
                  return p.command(aiModelCommands.update, {
                    aiModelId: row.id,
                    scope: "personal",
                  });
                await p.command(aiModelCommands.remove, {
                  aiModelId: row.id,
                });
                if (
                  row.scope === "personal" &&
                  row.method !== "subscription" &&
                  hasLocalRuntime()
                ) {
                  try {
                    await personalModels.remove(row.id);
                  } catch (error) {
                    if (
                      !(
                        error instanceof LocalCommandError &&
                        error.code === "not_connected"
                      )
                    )
                      throw error;
                  }
                }
              })
            }
          />
        </>
      );
    }
  }
  return {
    handlers,
    dialog,
    error: dialog ? null : change.error,
    resume: (id: string) => open(id, "register"),
  };
}
