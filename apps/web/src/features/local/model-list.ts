import { useQuery } from "@tanstack/react-query";
import {
  aiModelCommands,
  officialAgentProvider,
} from "@work-system/protocol/ai-model";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import type { Session } from "../../feature";
import { modelListKey } from "../../model-recovery.ts";
import { localCommand } from "./client.ts";
import type { Agent, AIModelRow, inspected } from "./composer";
import { harnessNames } from "./harness.ts";

type HarnessId = Agent["harness"];
type Inspection = z.infer<typeof inspected>;

/**
 * The member's AI Models, shared with Models. Agent names and on/off follow it,
 * so a change in Models shows wherever an Agent appears (v0.1 04, rules 1-6, 12-9).
 */
export function useModelList(session: Session, enabled = true) {
  return useQuery({
    queryKey: modelListKey(session.workspace.id, session.member.id),
    queryFn: ({ signal }) => callCommand(aiModelCommands.list, {}, signal),
    enabled,
    retry: false,
  });
}

const deviceOptions = z.object({
  options: z.array(
    z.object({
      aiModelId: z.uuid(),
      toolModels: z.array(z.string()).optional(),
    }),
  ),
});
type DeviceOptions = z.output<typeof deviceOptions>["options"];
export function useDeviceAgentOptions(session: Session, enabled: boolean) {
  return useQuery({
    queryKey: [
      ...modelListKey(session.workspace.id, session.member.id),
      "device-agent-options",
    ],
    queryFn: async () =>
      deviceOptions.parse(
        await localCommand("local.models.agentOptions", {
          expectedWorkspaceId: session.workspace.id,
          expectedMemberId: session.member.id,
        }),
      ).options,
    enabled,
    retry: false,
  });
}

export type ModelChoice = {
  id: string;
  aiModelId?: string;
  model: Inspection["models"][number];
  /** The Agent is named {Prefix} {alias} (v0.1 04, rule 1-6). */
  alias: string;
  registered: boolean;
  unavailableReason?: string;
};
// The models the harness can run, under the AI Model each is linked to. A model
// that isn't linked yet is added with the signed-in account (rules 1-9, 12-12).
// A linked model uses its alias from Models and is left out once turned off
// there, also when the off model has dropped out of the binding (rule 12-9). A
// binding whose AI Model was removed no longer links its models. Before an AI
// Model exists the alias starts as the display name. Without the model list
// (undefined) the bindings are taken as they are and the caller turns every
// row off until the list is read.
export function modelChoices(
  h: HarnessId,
  data: Inspection,
  agents: ReadonlyArray<Agent>,
  aiModels: ReadonlyArray<AIModelRow> | undefined,
  ownerId?: string,
  device?: DeviceOptions,
  providerName: (provider: AIModelRow["provider"]) => string = String,
) {
  const rowOf = (aiModelId: string) =>
    aiModels?.find((row) => row.id === aiModelId);
  const bindings = data.boundModels.filter(
    (b) =>
      !aiModels ||
      (rowOf(b.aiModelId) &&
        (!ownerId || rowOf(b.aiModelId)?.ownerId === ownerId)),
  );
  const inList = (aiModelId: string, modelId: string) =>
    rowOf(aiModelId)?.models.find((m) => m.modelId === modelId);
  const choice = (
    model: ModelChoice["model"],
    aiModelId?: string,
  ): ModelChoice => ({
    id: JSON.stringify([aiModelId ?? null, model.model]),
    ...(aiModelId ? { aiModelId } : {}),
    model,
    alias:
      (aiModelId && inList(aiModelId, model.model)?.alias) || model.displayName,
    registered: agents.some(
      (a) =>
        a.harness === h &&
        a.connectionId === data.connectionId &&
        a.model === model.model &&
        a.aiModelId === aiModelId,
    ),
  });
  const on = (aiModelId: string, modelId: string) =>
    !aiModels || !!inList(aiModelId, modelId)?.enabled;
  const off = (aiModelId: string, modelId: string) =>
    !!aiModels && inList(aiModelId, modelId)?.enabled === false;
  const groups = bindings.map((b) => {
    const source = rowOf(b.aiModelId);
    return {
      id: b.aiModelId,
      label: source
        ? providerName(source.provider)
        : (b.label ?? harnessNames[h]),
      choices: data.models
        .filter((m) => b.modelIds.includes(m.model) && on(b.aiModelId, m.model))
        .map((m) => choice(m, b.aiModelId)),
    };
  });
  const email = data.account?.email;
  const unlinked = data.models.filter(
    (m) =>
      !bindings.some(
        (b) => b.modelIds.includes(m.model) || off(b.aiModelId, m.model),
      ),
  );
  if ((h !== "work-system" || email) && unlinked.length > 0)
    groups.push({
      id: "account",
      label: h === "work-system" ? "ChatGPT" : harnessNames[h],
      choices: unlinked.map((m) =>
        email
          ? choice(m)
          : {
              ...choice(m),
              unavailableReason: "Add this model in Models first.",
            },
      ),
    });
  // The Work System harness lists its API registrations from their own catalogs.
  if (h === "work-system") return groups.filter((g) => g.choices.length > 0);
  for (const row of aiModels ?? []) {
    if (row.ownerId !== ownerId) continue;
    const compatible = officialAgentProvider(h, row.provider);
    if (
      row.method === "subscription" &&
      (compatible || row.scope === "workspace")
    )
      continue;
    const available = device?.find((option) => option.aiModelId === row.id);
    groups.push({
      id: row.id,
      label: providerName(row.provider),
      choices: row.models
        .filter((model) => model.enabled)
        .map((model) => ({
          ...choice(
            {
              model: model.modelId,
              displayName: model.displayName ?? model.modelId,
              defaultReasoningEffort: null,
              supportedReasoningEfforts: (model.efforts ?? []).map(
                (reasoningEffort) => ({ reasoningEffort }),
              ),
            },
            row.id,
          ),
          unavailableReason:
            !compatible ||
            (available?.toolModels &&
              !available.toolModels.includes(model.modelId))
              ? `${harnessNames[h]} can't run this model.`
              : available
                ? undefined
                : "Needs credentials on this device.",
        })),
    });
  }
  return groups.filter((g) => g.choices.length > 0);
}

/** A ready device connection whose bound model is still enabled for its owner. */
export function availablePersonalCatalog(
  catalogs: Inspection[],
  rows: readonly AIModelRow[],
  ownerId: string,
) {
  const personal = rows.filter(
    (row) =>
      row.ownerId === ownerId &&
      row.scope === "personal" &&
      row.method !== "subscription",
  );
  return catalogs.find(
    (data) =>
      data.state === "ready" &&
      modelChoices("work-system", data, [], personal, ownerId).some((group) =>
        group.choices.some(
          (choice) => choice.aiModelId && !choice.unavailableReason,
        ),
      ),
  );
}
