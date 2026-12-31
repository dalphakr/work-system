import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { firstLine } from "@work-system/markdown/first-line";
import { aiModelCommands, modelPurpose } from "@work-system/protocol/ai-model";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { Toaster, toast } from "@work-system/ui/components/ui/toast";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import type { AIModelLimit } from "@work-system/ui/screens/ai-models/models-screen";
import {
  UsageDialogContent,
  type UsagePeriod,
} from "@work-system/ui/screens/ai-models/usage-dialog";
import { useState } from "react";
import { notifyFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { accountKey } from "./api";
import { providerName, type WorkspaceModel } from "./model-form";
import { totalReportedTokens } from "./usage-tokens";

export function ModelUsage({
  session,
  command,
  navigate,
  model,
  subscriptionLimits,
  memberNames,
  onClose,
}: Pick<ScreenProps, "session" | "command" | "navigate"> & {
  model: WorkspaceModel;
  subscriptionLimits?: ReadonlyArray<AIModelLimit>;
  memberNames: ReadonlyMap<string, string>;
  onClose: () => void;
}) {
  const [period, setPeriod] = useState<UsagePeriod>("this-month");
  const [draft, setDraft] = useState<string>();
  const key = accountKey(session);
  const today = new Date();
  const year = today.getUTCFullYear(),
    month = today.getUTCMonth(),
    day = today.getUTCDate();
  const from = new Date(
    Date.UTC(year, month, period === "this-month" ? 1 : day - 29),
  ).toISOString();
  const to = new Date(
    Date.UTC(year, month, day, 23, 59, 59, 999),
  ).toISOString();
  const client = useQueryClient();
  const usage = useQuery({
    queryKey: [...key, "usage", model.id, from, to],
    queryFn: ({ signal }) =>
      command(
        aiModelCommands.listUsage,
        { aiModelId: model.id, from, to, groupBy: "purpose" },
        signal,
      ),
    retry: false,
  });
  const data = usage.data;
  const limit = draft ?? String(data?.monthlyLimit ?? "");
  const save = useMutation({
    mutationFn: async () => {
      const amount = limit.trim();
      if (
        amount &&
        (!/^\d+$/.test(amount) ||
          !Number.isSafeInteger(Number(amount)) ||
          Number(amount) < 1)
      )
        throw new Error("Enter a positive whole number of tokens.");
      await command(aiModelCommands.update, {
        aiModelId: model.id,
        monthlyLimit: amount ? Number(amount) : null,
      });
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: [...key, "usage", model.id] }),
        client.invalidateQueries({ queryKey: [...key, "models"] }),
      ]);
      setDraft(undefined);
    },
    onError: (error) => {
      notifyFailure(
        toast,
        "Couldn't save this setting.",
        error,
        () => {
          save.mutate();
        },
        error.message,
      );
    },
  });
  const name = providerName(model.provider);
  const recent = (data?.records ?? []).slice(0, 50);
  const targetKey = (record: (typeof recent)[number]) =>
    record.targetId
      ? JSON.stringify([
          record.purpose === "channel_context" ? "channel" : "thread",
          record.targetId,
        ])
      : undefined;
  const destinations = new Map<string, { channel: boolean; id: string }>();
  for (const record of recent) {
    const ref = targetKey(record);
    if (ref && record.targetId)
      destinations.set(ref, {
        channel: record.purpose === "channel_context",
        id: record.targetId,
      });
  }
  const refs = [...destinations];
  const labels = useQueries({
    queries: refs.map(([, { channel, id }]) => ({
      queryKey: [...key, "usage-target", channel ? "channel" : "thread", id],
      gcTime: 0,
      refetchOnMount: "always" as const,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (channel) {
          const row = await command(
            conversationCommands.getChannel,
            { channelId: id },
            signal,
          );
          return { kind: "channel", id: row.id, title: row.name };
        }
        const { thread } = await command(
          conversationCommands.getThread,
          { threadId: id },
          signal,
        );
        if (
          thread.id !== id ||
          thread.deletedAt ||
          (thread.isPrivate && thread.authorId !== session.member.id)
        )
          return null;
        return {
          kind: thread.type === "pr" ? "pull-request" : "thread",
          id: thread.id,
          title: firstLine(thread.body) || "Thread",
        };
      },
      retry: false,
    })),
  });
  const links = new Map(
    refs.map(([ref], index) => [
      ref,
      labels[index]?.isSuccess && labels[index].fetchStatus === "idle"
        ? labels[index].data
        : undefined,
    ]),
  );
  const records = recent.map((record, index) => {
    const ref = targetKey(record);
    return {
      id: String(index),
      time: formatExactDateTime(record.createdAt),
      purpose: record.purpose,
      modelId: record.modelId,
      member: record.memberId ? memberNames.get(record.memberId) : undefined,
      target: ref ? links.get(ref)?.title : undefined,
    };
  });
  const byPurpose = (data?.groups ?? []).map((group) => ({
    purpose: modelPurpose.parse(group.key),
    calls: group.calls,
    inputTokens: group.inputMeasuredCalls === 0 ? undefined : group.inputTokens,
    outputTokens:
      group.outputMeasuredCalls === 0 ? undefined : group.outputTokens,
  }));
  return (
    <Toaster>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        {usage.isError ? (
          <UsageDialogContent
            aiModel={name}
            state="error"
            onRetry={() => void usage.refetch()}
          />
        ) : !data ? (
          <UsageDialogContent aiModel={name} state="loading" />
        ) : (
          <UsageDialogContent
            aiModel={name}
            period={period}
            onPeriodChange={setPeriod}
            limits={
              model.method === "subscription"
                ? (subscriptionLimits ?? [
                    { label: "Subscription limit", value: "Not available" },
                  ])
                : [
                    {
                      label: "Monthly limit",
                      value: data.monthlyLimit?.toLocaleString() ?? "No limit",
                    },
                    {
                      label: "Period tokens",
                      value:
                        totalReportedTokens(data.groups)?.toLocaleString() ??
                        "Not reported",
                    },
                  ]
            }
            monthlyLimit={
              model.method !== "subscription" &&
              model.ownerId === session.member.id
                ? {
                    value: limit,
                    onValueChange: setDraft,
                    onSave: () => {
                      if (!save.isPending) save.mutate();
                    },
                  }
                : undefined
            }
            byPurpose={byPurpose}
            records={records}
            onOpenTarget={(record) => {
              const entry = recent[Number(record.id)];
              const ref = entry && targetKey(entry);
              const target = ref ? links.get(ref) : undefined;
              if (target) {
                onClose();
                navigate(target);
              }
            }}
          />
        )}
      </Dialog>
    </Toaster>
  );
}
