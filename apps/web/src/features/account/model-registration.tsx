import { useQuery, useQueryClient } from "@tanstack/react-query";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { serverCodexCommands } from "@work-system/protocol/server-codex";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import {
  type AddModelConnection,
  AddModelDialogContent,
  type AddModelEnvironment,
  type AddModelFormProps,
  type AddModelValues,
  ChatGptDeviceCode,
  type ModelAccount,
  type ModelChoice,
  needsWorkspaceProvider,
} from "@work-system/ui/patterns/ai-model/add-model-form";
import { WorkspaceModelScreen } from "@work-system/ui/screens/account/workspace-model-screen";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { readStorage, removeStorage, writeStorage } from "../../storage.ts";
import { hasLocalRuntime, localRuntimeUnavailable } from "../local/client";
import { personalModels } from "../local/personal-models";
import { getSubscriptionHarnesses } from "../local/subscription-accounts";
import { accountKey, isErrorCode } from "./api";
import { inspectSubscription, useDeviceModel } from "./device-model";
import { chooseDefaultFirst, type WorkspaceModel } from "./model-form";
import { openVerificationLink } from "./verification-link";

type Peer = Pick<ScreenProps, "command" | "session">;
type ServerStatus = ReturnType<typeof serverCodexCommands.status.output.parse>;
export type CompletedServerLogin = NonNullable<
  ReturnType<typeof aiModelCommands.list.output.parse>["serverLogins"]
>[number];
type Catalog = ReturnType<
  typeof aiModelCommands.connect.output.parse
>["models"];
type Props = Peer & {
  model?: WorkspaceModel;
  restored?: CompletedServerLogin;
  initialScope?: WorkspaceModel["scope"];
  workspaceDefaultId?: string;
  onSaved: () => void;
  onClose?: () => void;
  onSignOut?: () => Promise<void>;
};
const absent = { chatgpt: { installed: false }, claude: { installed: false } };
function reason(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The connection failed. Try again.";
}
function formatClaudeSignInFailure(detail?: string | null) {
  const prefix = "Couldn't sign in to Claude Code.";
  const trimmed = detail?.trim();
  if (!trimmed) return prefix;
  return trimmed.startsWith(prefix) ? trimmed : `${prefix} ${trimmed}`;
}
function choices(rows: Catalog, existing?: WorkspaceModel): ModelChoice[] {
  return rows.map((row, index) => {
    const previous = existing?.models.find(
      (option) => option.modelId === row.id,
    );
    return {
      modelId: row.id,
      displayName: row.displayName,
      alias: previous?.alias ?? (row.displayName || row.id).slice(0, 40),
      selected: previous?.enabled ?? (!existing && index === 0),
    };
  });
}
function checkedChoices(items: ModelChoice[]) {
  const counts = new Map<string, number>();
  for (const item of items)
    if (item.selected) {
      const alias = item.alias.trim().toLowerCase();
      counts.set(alias, (counts.get(alias) ?? 0) + 1);
    }
  return items.map((item) => ({
    ...item,
    aliasError: !item.selected
      ? undefined
      : !item.alias.trim()
        ? "Enter an alias."
        : (counts.get(item.alias.trim().toLowerCase()) ?? 0) > 1
          ? "Choose a unique alias."
          : undefined,
  }));
}
function pause(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException("Cancelled", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, 2000);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

export function ModelRegistration({
  session,
  command,
  model,
  restored,
  initialScope = "workspace",
  workspaceDefaultId,
  onSaved,
  onClose,
  onSignOut,
}: Props) {
  const client = useQueryClient();
  const first = !!onSignOut;
  const storageKey = JSON.stringify([
    ...accountKey(session),
    "new-server-login",
  ]);
  const consentKey = JSON.stringify([
    ...accountKey(session),
    "new-server-login-consent",
  ]);
  const [values, setValues] = useState<AddModelValues>(() => ({
    method: model?.method ?? "subscription",
    provider: model?.provider ?? "chatgpt",
    workspace: isIPad() || (model?.scope ?? initialScope) === "workspace",
    apiKey: "",
    baseUrl: model?.baseUrl ?? "",
    acceptedRisk:
      !!restored && readStorage(consentKey, "session") === restored.loginId,
  }));
  const needsProvider = needsWorkspaceProvider(values);
  const resumeOnOpen = useRef(true);
  const [connection, setConnection] = useState<AddModelConnection>(() =>
    restored && values.acceptedRisk
      ? {
          state: "connected",
          models: choices(restored.models),
          account: restored.accountEmail
            ? { email: restored.accountEmail, plan: restored.plan ?? undefined }
            : undefined,
        }
      : { state: "idle" },
  );
  const [feedback, setFeedback] = useState("");
  const catalog = useRef<Catalog>(restored?.models ?? []);
  const [notifications] = useState(() => createToastManager());
  const [installed, setInstalled] = useState<boolean>();
  const run = useRef<AbortController | null>(null);
  const loginId = useRef<string | null>(restored?.loginId ?? null);

  const startingServer = useRef<Promise<ServerStatus> | null>(null);
  const cancelling = useRef<Promise<void> | null>(null);
  const adding = useRef(false);
  const savedWorkspace = useRef<string | undefined>(undefined);
  const device = useDeviceModel(session);
  const local = useQuery({
    queryKey: [...accountKey(session), "subscription-harnesses"],
    enabled:
      !first &&
      !values.workspace &&
      values.method === "subscription" &&
      hasLocalRuntime(),
    queryFn: getSubscriptionHarnesses,
    retry: false,
  });
  const environment: AddModelEnvironment = {
    serverCodexInstalled: installed !== false,
    harnesses: local.data ?? absent,
  };

  function forgetPending(id: string | null) {
    if (readStorage(storageKey, "session") === id)
      removeStorage(storageKey, "session");
    if (readStorage(consentKey, "session") === id)
      removeStorage(consentKey, "session");
  }
  function begin() {
    run.current?.abort();
    const task = new AbortController();
    run.current = task;
    setFeedback("");
    return task;
  }
  function connected(
    task: AbortController,
    rows: Catalog,
    account?: ModelAccount,
  ) {
    task.signal.throwIfAborted();
    if (!rows.length) throw new Error("The provider returned no models.");
    catalog.current = rows;
    setConnection({
      state: "connected",
      models: choices(rows, model),
      account,
    });
  }
  const followServer = async (
    initial: ServerStatus,
    task: AbortController,
    acceptedRisk: boolean,
  ) => {
    let status = initial;
    const id = status.loginId;
    if (!id || status.aiModelId)
      throw new Error("The server did not return this new sign-in attempt.");
    loginId.current = id;
    writeStorage(storageKey, id, "session");
    if (acceptedRisk) writeStorage(consentKey, id, "session");
    while (status.state === "pending") {
      task.signal.throwIfAborted();
      if (!status.verificationUrl || !status.userCode || !status.loginId)
        throw new Error(
          "Someone else is signing in to the server. Try again when they finish.",
        );

      setConnection({
        state: "device_code",
        url: status.verificationUrl,
        code: status.userCode,
      });
      await pause(task.signal);
      const failure = client.getQueryData<string>([
        ...accountKey(session),
        "server-login-error",
        id,
      ]);
      if (failure) throw new Error(failure);
      status = await command(
        serverCodexCommands.status,
        { loginId: id },
        task.signal,
      );
    }
    task.signal.throwIfAborted();
    setInstalled(status.installed);
    if (
      status.state !== "signed_in" ||
      status.loginId !== id ||
      status.aiModelId
    )
      throw new Error(
        status.state === "unavailable"
          ? "Codex is unavailable on the workspace server."
          : "The server sign-in ended. Try again.",
      );
    // A restored login from an older client still needs an explicit confirmation.
    if (!acceptedRisk) {
      setConnection({ state: "idle" });
      return;
    }
    const list = await command(
      serverCodexCommands.listModels,
      { loginId: id },
      task.signal,
    );
    connected(
      task,
      list.models,
      status.accountEmail
        ? { email: status.accountEmail, plan: status.plan ?? undefined }
        : undefined,
    );
  };

  // A page reload must preserve a pending official login. Only explicit cancellation ends it.
  useEffect(() => {
    if (needsProvider || !values.workspace || values.method !== "subscription")
      return () => run.current?.abort();
    const task = new AbortController();
    const previous = run.current;
    void command(serverCodexCommands.status, {}, task.signal)
      .then(async (status) => {
        task.signal.throwIfAborted();
        setInstalled(status.installed);
        const pendingId =
          resumeOnOpen.current && readStorage(storageKey, "session");
        if (run.current === previous && !model && !restored && pendingId) {
          loginId.current = pendingId;
          const restore = begin();
          setConnection({ state: "connecting" });
          try {
            const pending = await command(
              serverCodexCommands.status,
              { loginId: pendingId },
              restore.signal,
            );
            restore.signal.throwIfAborted();
            const acceptedRisk =
              readStorage(consentKey, "session") === pendingId;
            setValues((previous) => ({ ...previous, acceptedRisk }));
            await followServer(pending, restore, acceptedRisk);
          } catch (error) {
            if (!restore.signal.aborted) {
              if (isErrorCode(error, "not_found")) {
                forgetPending(pendingId);
                loginId.current = null;
              }
              setConnection({ state: "failed", message: reason(error) });
            }
          }
        }
      })
      .catch((error) => {
        if (!restored && !task.signal.aborted && run.current === previous)
          setConnection({ state: "failed", message: reason(error) });
      });
    return () => {
      task.abort();
      run.current?.abort();
    };
  }, [
    command,
    session.member.id,
    session.workspace.id,
    first,
    storageKey,
    consentKey,
    values.workspace,
    values.method,
    needsProvider,
  ]);

  async function connect() {
    if (
      needsProvider ||
      cancelling.current ||
      connection.state === "connecting" ||
      connection.state === "device_code" ||
      connection.state === "browser_sign_in"
    )
      return;
    const task = begin();
    setConnection({
      state: "connecting",
      retrying:
        connection.state === "failed" && values.method === "subscription",
    });
    try {
      if (values.workspace && values.method === "subscription") {
        if (
          model?.scope === "workspace" &&
          model.method === "subscription" &&
          model.provider === "chatgpt"
        ) {
          const target = { aiModelId: model.id };
          const status = await command(
            serverCodexCommands.status,
            target,
            task.signal,
          );
          const list = await command(
            serverCodexCommands.listModels,
            target,
            task.signal,
          );
          connected(
            task,
            list.models,
            status.accountEmail
              ? { email: status.accountEmail, plan: status.plan ?? undefined }
              : undefined,
          );
          return;
        }
        if (!values.acceptedRisk)
          throw new Error(
            "Accept the subscription responsibility notice before connecting.",
          );
        const start = command(serverCodexCommands.startServerLogin, {
          acceptedRisk: true,
        });
        startingServer.current = start;
        try {
          const status = await start;
          task.signal.throwIfAborted();
          await followServer(status, task, true);
        } finally {
          if (startingServer.current === start) startingServer.current = null;
        }
        return;
      }
      if (!values.workspace) {
        if (!hasLocalRuntime()) throw new Error(localRuntimeUnavailable);
        if (values.method !== "subscription") {
          if (values.provider === "chatgpt" || values.provider === "claude")
            throw new Error("Choose a provider.");
          const rows = await device.preview(
            {
              method: values.method,
              provider: values.provider,
              baseUrl: values.baseUrl.trim() || undefined,
              apiKey: values.apiKey || undefined,
            },
            task.signal,
          );
          connected(task, rows);
          return;
        }
        const provider = values.provider === "claude" ? "claude" : "chatgpt";
        const harness = provider === "claude" ? "claude" : "codex";
        let result = await inspectSubscription(harness);
        task.signal.throwIfAborted();
        if (result.state !== "ready") {
          if (provider === "claude") {
            if (result.state === "error") {
              throw new Error(formatClaudeSignInFailure(result.error));
            }
            setConnection({ state: "browser_sign_in" });
            try {
              result = await device.signInHarness("claude", task.signal);
            } catch (error) {
              if (task.signal.aborted) throw error;
              const detail = error instanceof Error ? error.message : "";
              throw new Error(formatClaudeSignInFailure(detail));
            }
            if (result.state !== "ready") {
              throw new Error(
                formatClaudeSignInFailure(result.signInError ?? result.error),
              );
            }
            void client.invalidateQueries({
              queryKey: [...accountKey(session), "subscription-harnesses"],
            });
          } else {
            setConnection({ state: "browser_sign_in" });
            result = await device.signIn(task.signal, pause);
            if (result.state !== "ready")
              throw new Error(
                "Codex has not confirmed sign-in on this device.",
              );
          }
        }
        task.signal.throwIfAborted();
        device.prepareSubscription(
          result.connectionId,
          harness,
          result.account?.email,
        );
        connected(
          task,
          result.models.map((item) => ({
            id: item.model,
            displayName: item.displayName,
            efforts: item.supportedReasoningEfforts.map(
              (effort) => effort.reasoningEffort,
            ),
          })),
          result.account?.email
            ? {
                email: result.account.email,
                plan: result.account.planType ?? undefined,
              }
            : undefined,
        );
        return;
      }
      if (
        values.method === "subscription" ||
        values.provider === "chatgpt" ||
        values.provider === "claude"
      )
        throw new Error("Choose a provider for this connection method.");
      const result = await command(
        aiModelCommands.connect,
        {
          scope: "workspace",
          method: values.method,
          provider: values.provider,
          apiKey: values.apiKey || undefined,
          baseUrl: values.baseUrl.trim() || undefined,
        },
        task.signal,
      );
      connected(task, result.models);
    } catch (error) {
      if (!task.signal.aborted)
        setConnection({ state: "failed", message: reason(error) });
    }
  }
  async function cancelCurrent() {
    run.current?.abort();
    const started = startingServer.current
      ? await startingServer.current
      : undefined;
    const id = loginId.current ?? started?.loginId;
    if (id) {
      loginId.current = id;
      try {
        await command(serverCodexCommands.cancelServerLogin, { loginId: id });
      } catch (error) {
        if (!isErrorCode(error, "not_found")) throw error;
      }
      forgetPending(id);
      loginId.current = null;
      await client.invalidateQueries({
        queryKey: [...accountKey(session), "models"],
      });
    }
    await device.cancel((id) =>
      command(aiModelCommands.remove, { aiModelId: id }),
    );
    setValues((previous) => ({ ...previous, acceptedRisk: false }));
    setConnection({ state: "idle" });
    setFeedback("");
  }
  async function cancel(close: boolean) {
    if (adding.current) return;
    if (!cancelling.current)
      cancelling.current = cancelCurrent().finally(() => {
        cancelling.current = null;
      });
    try {
      await cancelling.current;
    } catch (error) {
      setFeedback(reason(error));
      throw error;
    }
    if (close) onClose?.();
  }
  async function add() {
    if (
      needsProvider ||
      connection.state !== "connected" ||
      adding.current ||
      cancelling.current
    )
      return;
    const all = checkedChoices(connection.models);
    const selected = all.filter((item) => item.selected);
    if (!selected.length || selected.some((item) => item.aliasError)) {
      setConnection({ ...connection, models: all });
      return;
    }
    if (
      workspaceDefaultId &&
      !selected.some((item) => item.modelId === workspaceDefaultId)
    ) {
      setConnection({ ...connection, error: chooseDefaultFirst });
      return;
    }
    const options: WorkspaceModel["models"] = selected.map((item) => {
      const details = catalog.current.find(({ id }) => id === item.modelId);
      const saved = model?.models.find(
        ({ modelId }) => modelId === item.modelId,
      );
      return {
        modelId: item.modelId,
        alias: item.alias.trim(),
        enabled: true,
        displayName:
          item.displayName.trim().slice(0, 256) || saved?.displayName,
        efforts: details?.efforts ?? saved?.efforts,
      };
    });
    adding.current = true;
    setConnection({ ...connection, adding: true, error: undefined });
    try {
      const scope = values.workspace ? "workspace" : "personal";
      const same =
        !!model &&
        model.method === values.method &&
        model.provider === values.provider &&
        model.scope === scope;
      if (same && model) {
        for (const previous of model.models)
          if (!options.some((item) => item.modelId === previous.modelId))
            options.push({ ...previous, enabled: false });
      }
      const credentials =
        values.workspace && values.method !== "subscription"
          ? {
              apiKey: values.apiKey || undefined,
              baseUrl: values.baseUrl.trim() || undefined,
            }
          : {};
      const newServerSubscription =
        values.workspace && values.method === "subscription" && !same;
      if (newServerSubscription && !loginId.current)
        throw new Error(
          "Connect the server subscription before adding this model.",
        );
      if (newServerSubscription && !values.acceptedRisk)
        throw new Error(
          "Accept the subscription responsibility notice before connecting.",
        );
      const create = () =>
        command(aiModelCommands.create, {
          method: values.method,
          provider: values.provider,
          scope,
          models: options,
          ...credentials,
          ...(newServerSubscription && loginId.current
            ? { loginId: loginId.current, acceptedRisk: true }
            : {}),
        });
      if (!values.workspace) {
        await device.finish(
          create,
          (id) =>
            command(aiModelCommands.update, { aiModelId: id, models: options }),
          selected.map((item) => item.modelId),
          same ? model?.id : undefined,
        );
      } else {
        const id = (same ? model?.id : undefined) ?? savedWorkspace.current;
        const saved = id
          ? await command(aiModelCommands.update, {
              aiModelId: id,
              models: options,
              ...credentials,
            })
          : await create();
        savedWorkspace.current = saved.id;
        if (
          hasLocalRuntime() &&
          saved.ownerId === session.member.id &&
          values.method !== "subscription" &&
          values.provider !== "chatgpt" &&
          values.provider !== "claude" &&
          (values.method === "local_llm" || credentials.apiKey)
        )
          await personalModels.saveWorkspace(session, saved.id, {
            provider: values.provider,
            method: values.method,
            ...credentials,
          });
      }
      savedWorkspace.current = undefined;
      if (newServerSubscription) forgetPending(loginId.current);
      setValues((previous) => ({ ...previous, apiKey: "" }));
      onSaved();
    } catch (error) {
      setConnection({ ...connection, adding: false, error: reason(error) });
    } finally {
      adding.current = false;
    }
  }
  const form: AddModelFormProps = {
    values,
    environment,
    connection,
    workspaceLocked: isIPad() || first || !!model,
    onValuesChange(next) {
      if (adding.current || cancelling.current) return;
      begin();
      const changedSource =
        next.method !== values.method ||
        next.provider !== values.provider ||
        next.workspace !== values.workspace;
      if (changedSource) {
        // A scope/provider change is not a page reload. Never import consent
        // from a different sign-in into this selection.
        resumeOnOpen.current = false;
        savedWorkspace.current = undefined;
      }
      setValues({
        ...next,
        workspace:
          isIPad() ||
          first ||
          (model ? model.scope === "workspace" : next.workspace),
        apiKey: changedSource ? "" : next.apiKey,
        acceptedRisk: changedSource ? false : next.acceptedRisk,
      });
      setConnection({ state: "idle" });
    },
    onModelsChange: (items) => {
      if (connection.state === "connected" && !adding.current)
        setConnection({
          ...connection,
          models: checkedChoices(
            items.map((item) =>
              item.modelId === workspaceDefaultId
                ? { ...item, selected: true }
                : item,
            ),
          ),
          error: undefined,
        });
    },
    onConnect: () => void connect(),
    onAdd: () => void add(),
    onCancel: () => void cancel(!first).catch(() => {}),
    onCopy: (text) => {
      void copyText(text)
        .then(() =>
          notifications.add({ title: "Code copied", type: "success" }),
        )
        .catch(() => setFeedback("Select the link or code and copy it."));
    },
  };
  const notice =
    feedback || (local.isEnabled && local.error ? reason(local.error) : "");
  const screen = onSignOut ? (
    <WorkspaceModelScreen
      {...form}
      onSignOut={() => {
        if (!adding.current) {
          run.current?.abort();
          void onSignOut().catch((error) => setFeedback(reason(error)));
        }
      }}
    />
  ) : (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void cancel(true).catch(() => {});
      }}
    >
      {device.verification ? (
        <DialogContent>
          <DialogTitle>Sign in to ChatGPT on this device</DialogTitle>
          <DialogDescription>
            Open the sign-in page and enter this code to connect your personal
            ChatGPT account.
          </DialogDescription>
          <ChatGptDeviceCode
            code={device.verification.userCode}
            url={device.verification.verificationUrl}
            onCopy={form.onCopy}
          />
          <Button
            variant="outline"
            onClick={() => void cancel(true).catch(() => {})}
          >
            Cancel
          </Button>
        </DialogContent>
      ) : (
        <AddModelDialogContent {...form} />
      )}
    </Dialog>
  );
  return (
    <Toaster toastManager={notifications}>
      <div
        className="contents"
        onClickCapture={(event) =>
          openVerificationLink(
            event,
            device.verification?.verificationUrl ??
              (connection.state === "device_code" ? connection.url : undefined),
            setFeedback,
          )
        }
      >
        {screen}
        {notice && (
          <p
            role="alert"
            className="fixed bottom-4 left-4 z-50 rounded-md bg-background p-3 text-sm shadow-sm"
          >
            {notice}
          </p>
        )}
      </div>
    </Toaster>
  );
}
