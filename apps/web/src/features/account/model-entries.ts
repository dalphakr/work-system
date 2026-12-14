import { useQueries, useQuery } from "@tanstack/react-query";
import type { AccountWindow } from "@work-system/protocol/account-windows";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { serverCodexCommands } from "@work-system/protocol/server-codex";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import type {
  AIModelEntry,
  AIModelServerSignIn,
  AIModelStatus,
} from "@work-system/ui/screens/ai-models/models-screen";
import type { ScreenProps } from "../../feature";
import { hasLocalRuntime, LocalCommandError } from "../local/client";
import { personalModels } from "../local/personal-models";
import { getSubscriptionHarnesses } from "../local/subscription-accounts";
import { accountKey } from "./api";
import { providerName, type WorkspaceModel } from "./model-form";
import { totalReportedTokens } from "./usage-tokens";

const attentionMessages = {
  signed_out: "Signed out of ChatGPT on the server.",
  credentials_rejected: "The API key was rejected.",
  usage_limit: "Usage limit reached.",
  unreachable: "Can't reach this model from the server.",
  default_model_unavailable:
    "The workspace default model is no longer available. Choose another default.",
} satisfies Record<NonNullable<WorkspaceModel["reason"]>, string>;

function subscriptionLimits(windows: AccountWindow[] | undefined) {
  if (!windows?.length)
    return [{ label: "Subscription limit", value: "Not available" }];
  return windows.map((w) => {
    const minutes = w.windowDurationMins;
    let duration = w.window === "primary" ? "Primary" : "Secondary";
    if (minutes) {
      if (minutes % 1440 === 0) duration = `${minutes / 1440}-day`;
      else if (minutes % 60 === 0) duration = `${minutes / 60}-hour`;
      else duration = `${minutes}-minute`;
    }
    const bucket =
      w.limitName ?? (w.limitId === "codex" ? undefined : w.limitId);
    const reset = w.resetsAt == null ? undefined : new Date(w.resetsAt * 1000);
    const resets =
      reset && Number.isFinite(reset.getTime())
        ? formatExactDateTime(reset)
        : undefined;
    return {
      label: [bucket, duration, "limit"].filter(Boolean).join(" "),
      value: `${w.usedPercent}% used${resets ? ` · Resets ${resets}` : ""}`,
    };
  });
}

export function useModelEntries(
  p: Pick<ScreenProps, "command" | "session">,
  rows: WorkspaceModel[],
  memberNames: ReadonlyMap<string, string>,
  currentDefault: { aiModelId: string; modelId: string } | null,
  admin: boolean,
  fallbackOrder: ReadonlyArray<{ aiModelId: string; modelId: string }>,
  serverSignOut?: { aiModelId: string; pending: boolean; error?: string },
) {
  const key = accountKey(p.session),
    device = hasLocalRuntime();
  const endpoints = rows.filter((r) => r.method !== "subscription");
  const personal = endpoints.filter((r) => r.scope === "personal");
  const now = new Date();
  const from = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).toISOString();
  const usage = useQueries({
    queries: endpoints.map((r) => ({
      queryKey: [...key, "usage", r.id, "month-summary", from],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(
          aiModelCommands.listUsage,
          { aiModelId: r.id, from, groupBy: "purpose" },
          signal,
        ),
      select: (
        value: ReturnType<typeof aiModelCommands.listUsage.output.parse>,
      ) => totalReportedTokens(value.groups),
      retry: false,
    })),
  });
  const catalogs = useQueries({
    queries: personal.map((r) => ({
      queryKey: [...key, "device-catalog", r.id],
      enabled: device,
      queryFn: () => personalModels.catalog(r.id),
      retry: false,
      staleTime: 60000,
    })),
  });
  // 04 Models Server sign-in: every workspace member reads status and account
  // info; sign-in/sign-out actions stay restricted by canManage in ModelsScreen.
  const subscriptions = rows.filter(
    (r) =>
      r.scope === "workspace" &&
      r.provider === "chatgpt" &&
      r.method === "subscription",
  );
  const statuses = useQueries({
    queries: subscriptions.map((r) => ({
      queryKey: [...key, "server-codex", r.id, "status"],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.command(serverCodexCommands.status, { aiModelId: r.id }, signal),
      retry: false,
    })),
  });
  const statusQueries = new Map(
    subscriptions.map((r, i) => [r.id, statuses[i]]),
  );
  // The server sign-in under a workspace subscription card (04 Models, #2039).
  function serverSignIn(aiModelId: string): AIModelServerSignIn | undefined {
    const query = statusQueries.get(aiModelId);
    if (!query) return undefined;
    if (query.isPending) return { state: "checking" };
    if (query.isError) return { state: "check_failed" };
    const { state, accountEmail } = query.data;
    if (state !== "signed_in") return { state };
    const signOut =
      serverSignOut?.aiModelId === aiModelId ? serverSignOut : undefined;
    return {
      state,
      email: accountEmail ?? undefined,
      signingOut: signOut?.pending,
      signOutError: signOut?.error,
    };
  }
  const harnesses = useQuery({
    queryKey: [...key, "subscription-harnesses"],
    enabled:
      device &&
      rows.some((r) => r.scope === "personal" && r.method === "subscription"),
    queryFn: getSubscriptionHarnesses,
    retry: false,
  });
  const totals = new Map(endpoints.map((r, index) => [r.id, usage[index]]));
  const devices = new Map(personal.map((r, index) => [r.id, catalogs[index]]));
  const workspaceCount = rows.filter(
    (r) => r.scope === "workspace" && r.status !== "pending",
  ).length;
  function entry(r: WorkspaceModel): AIModelEntry {
    const workspace = r.scope === "workspace",
      subscription = r.method === "subscription",
      owner = r.ownerId === p.session.member.id;
    const local = devices.get(r.id),
      total = totals.get(r.id);
    const account = statusQueries.get(r.id)?.data;
    const harness =
      !workspace &&
      device &&
      subscription &&
      (r.provider === "chatgpt" || r.provider === "claude")
        ? harnesses.data?.[r.provider]
        : undefined;
    const windows = workspace
      ? r.accountWindows
      : harness?.registrations?.includes(r.id)
        ? harness.accountWindows
        : undefined;
    const canEdit = p.session.member.active && (owner || (workspace && admin));
    let status: AIModelStatus = { state: "ok" };
    if (workspace && r.status === "needs_attention" && r.reason) {
      const message = r.credentialsUnreadable
        ? canEdit
          ? "Server can't read credentials. Edit to reconnect."
          : "Server can't read credentials."
        : attentionMessages[r.reason];
      status = {
        state: "needs_attention",
        reason: r.reason,
        message:
          r.reason === "usage_limit" && r.resumesAt
            ? `${message} Resets ${formatExactDateTime(r.resumesAt)}.`
            : message,
      };
    } else if (harness?.installed === false)
      status = {
        state: "needs_attention",
        reason: "unreachable",
        message: "This harness is not installed on this device.",
      };
    else if (
      local?.error instanceof LocalCommandError &&
      local.error.code === "not_connected"
    )
      status = { state: "needs_credentials" };
    return {
      id: r.id,
      provider: providerName(r.provider),
      method: r.method,
      status,
      keyLast4: r.keyLast4 || undefined,
      baseUrl: r.baseUrl ?? undefined,
      account:
        account?.state === "signed_in" && account.accountEmail
          ? { email: account.accountEmail, plan: account.plan ?? undefined }
          : harness?.account,
      addedBy: workspace ? memberNames.get(r.ownerId) : undefined,
      permissions: {
        canEdit,
        canRemove: canEdit,
        canChangeScope: owner && p.session.member.active && !subscription,
      },
      serverSignIn: serverSignIn(r.id),
      lastWorkspaceModel:
        workspace && r.status !== "pending" && workspaceCount === 1,
      usagePercent: windows?.length
        ? Math.floor(Math.max(...windows.map((w) => w.usedPercent)))
        : total?.data != null && r.monthlyLimit
          ? Math.floor((total.data * 100) / r.monthlyLimit)
          : undefined,
      limits: subscription
        ? subscriptionLimits(windows)
        : [
            {
              label: "Monthly limit",
              value: r.monthlyLimit?.toLocaleString() ?? "No limit",
            },
            {
              label: "This month",
              value:
                total?.data === undefined
                  ? "Not available"
                  : total.data === null
                    ? "Not reported"
                    : `${total.data.toLocaleString()} tokens`,
            },
          ],
      models: r.models.map((m) => {
        const position = fallbackOrder.findIndex(
          (f) => f.aiModelId === r.id && f.modelId === m.modelId,
        );
        return {
          id: m.modelId,
          modelId: m.modelId,
          alias: m.alias,
          enabled: m.enabled,
          efforts: m.efforts ?? [],
          isDefault:
            currentDefault?.aiModelId === r.id &&
            currentDefault.modelId === m.modelId,
          fallbackPosition: position < 0 ? undefined : position + 1,
        };
      }),
    };
  }
  return {
    entries: rows.map((row) => ({
      ...entry(row),
      scope: row.scope,
      pending: row.status === "pending",
    })),
    checkServerSignIn: (aiModelId: string) =>
      void statusQueries.get(aiModelId)?.refetch(),
    failures: [harnesses, ...usage, ...catalogs].filter(
      (q) =>
        q.isEnabled &&
        q.isError &&
        !(
          q.error instanceof LocalCommandError &&
          q.error.code === "not_connected"
        ),
    ),
  };
}
