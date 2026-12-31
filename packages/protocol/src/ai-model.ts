import { z } from "zod";
import { accountWindow } from "./account-windows.ts";
import { defineCommand } from "./command.ts";
import {
  completedServerLogin,
  modelEfforts,
  serverModelOption,
} from "./server-codex.ts";
export const modelMethod = z.enum(["api_key", "local_llm", "subscription"]);
export const modelScope = z.enum(["workspace", "personal"]);
export const modelCatalogItem = serverModelOption;
export const modelOption = z.object({
  modelId: z.string().trim().min(1).max(256),
  alias: z.string().trim().min(1).max(40),
  enabled: z.boolean().default(true),
  displayName: z.string().trim().min(1).max(256).optional(),
  efforts: modelEfforts.optional(),
});
export const modelOptions = z
  .array(modelOption)
  .min(1)
  .max(500)
  .refine(
    (items) =>
      new Set(items.map((i) => i.modelId)).size === items.length &&
      new Set(items.map((i) => i.alias.toLowerCase())).size === items.length,
    "Model IDs and aliases must be unique.",
  );
export const modelPurpose = z.enum([
  "agent_run",
  "channel_context",
  "thread_context",
  "issue_title",
  "pr_description",
  "pr_summary",
  "conflict_resolution",
  "transcription",
]);
const url = z.url({ protocol: /^https?$/ }).refine((value) => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return !u.username && !u.password && !u.hash && !u.search;
}, "Invalid endpoint.");
const create = z.object({
  provider: z.enum([
    "openai",
    "anthropic",
    "compatible",
    "ollama",
    "lmstudio",
    "chatgpt",
    "claude",
  ]),
  method: modelMethod,
  scope: modelScope,
  baseUrl: url.optional(),
  apiKey: z.string().max(8192).optional(),
  grant: z.unknown().optional(),
  loginId: z.uuid().optional(),
  acceptedRisk: z.boolean().optional(),
  models: modelOptions,
  monthlyLimit: z.number().int().positive().nullable().optional(),
});
const id = z.object({ aiModelId: z.uuid() });
// One model of a workspace AI Model in the fallback order (rule 12-23).
export const fallbackModel = z.object({
  aiModelId: z.uuid(),
  modelId: modelOption.shape.modelId,
});
export const aiModel = z.object({
  id: z.uuid(),
  ownerId: z.string(),
  provider: create.shape.provider,
  method: modelMethod,
  scope: modelScope,
  models: modelOptions,
  baseUrl: url.nullable(),
  keyLast4: z.string(),
  monthlyLimit: z.number().nullable(),
  accountWindows: z.array(accountWindow).optional(),
  defaultModelId: z.string(),
  workspaceDefault: z.boolean(),
  status: z.enum(["ready", "pending", "needs_attention"]),
  // Older clients can still parse the existing "unreachable" reason.
  credentialsUnreadable: z.literal(true).optional(),
  reason: z
    .enum([
      "default_model_unavailable",
      "credentials_rejected",
      "signed_out",
      "usage_limit",
      "unreachable",
    ])
    .nullable()
    .optional(),
  resumesAt: z.iso.datetime().nullable().optional(),
});
export function officialAgentProvider(
  harness: "codex" | "claude",
  provider: z.output<typeof aiModel>["provider"],
) {
  return harness === "claude"
    ? provider === "anthropic" || provider === "claude"
    : provider !== "anthropic" && provider !== "claude";
}
const usage = z.object({
  purpose: modelPurpose,
  modelId: z.string(),
  targetId: z.string().nullable(),
  memberId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
});
export const aiModelCommands = {
  ensureAgentSubscription: defineCommand({
    name: "aiModel.ensureAgentSubscription",
    description:
      "Resolve the member's confirmed harness account when adding an Agent",
    input: z.strictObject({
      provider: z.enum(["chatgpt", "claude"]),
      accountEmail: z
        .string()
        .trim()
        .max(254)
        .pipe(z.email())
        .transform((email) => email.toLowerCase()),
      model: z.strictObject({
        modelId: modelOption.shape.modelId,
        alias: modelOption.shape.alias,
        displayName: modelOption.shape.displayName,
        efforts: modelOption.shape.efforts,
      }),
    }),
    output: z.object({ model: aiModel }),
  }),
  connect: defineCommand({
    name: "aiModel.connect",
    description: "Check a workspace provider and preview its model catalog",
    input: create
      .pick({ baseUrl: true, apiKey: true })
      .extend({
        provider: z.enum([
          "openai",
          "anthropic",
          "compatible",
          "ollama",
          "lmstudio",
        ]),
        method: z.enum(["api_key", "local_llm"]),
        scope: z.literal("workspace"),
        modelId: z.string().trim().min(1).optional(),
      })
      .strict(),
    output: z.object({
      models: z.array(modelCatalogItem),
    }),
  }),
  list: defineCommand({
    name: "aiModel.list",
    description: "List your personal models and workspace models",
    input: z.object({}),
    output: z.object({
      models: z.array(aiModel),
      serverLogins: z.array(completedServerLogin).optional(),
      default: z
        .object({ aiModelId: z.uuid(), modelId: z.string() })
        .nullable(),
      /** The models the server tries in order when the default can't be used. */
      fallbackOrder: z.array(fallbackModel).optional(),
    }),
  }),
  create: defineCommand({
    name: "aiModel.create",
    description: "Connect a model provider",
    input: create,
    output: aiModel,
  }),
  update: defineCommand({
    name: "aiModel.update",
    description: "Change model settings",
    input: id.extend({
      scope: modelScope.optional(),
      models: modelOptions.optional(),
      apiKey: create.shape.apiKey,
      grant: create.shape.grant,
      monthlyLimit: create.shape.monthlyLimit,
      baseUrl: create.shape.baseUrl,
    }),
    output: aiModel,
  }),
  refresh: defineCommand({
    name: "aiModel.refreshModels",
    description: "Refresh available models",
    input: id.extend({ models: modelOptions.optional() }),
    output: aiModel,
  }),
  remove: defineCommand({
    name: "aiModel.remove",
    description: "Remove a model provider",
    input: id,
    output: z.object({ ok: z.literal(true) }),
  }),
  setDefault: defineCommand({
    name: "aiModel.setWorkspaceDefault",
    description: "Set the server's default model",
    input: id.extend({ modelId: z.string() }),
    output: aiModel,
  }),
  setFallbackOrder: defineCommand({
    name: "aiModel.setWorkspaceFallbackOrder",
    description:
      "Set the workspace models the server tries when the default can't be used",
    input: z.object({ order: z.array(fallbackModel).max(500) }),
    output: z.object({ order: z.array(fallbackModel) }),
  }),
  listUsage: defineCommand({
    name: "aiModel.listUsage",
    description: "Get recent model calls and grouped token usage",
    input: id.extend({
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
      groupBy: z.enum(["purpose", "model", "date"]).default("purpose"),
    }),
    output: z.object({
      records: z.array(usage),
      groups: z.array(
        z.object({
          key: z.string(),
          calls: z.number(),
          inputMeasuredCalls: z.number().optional(),
          outputMeasuredCalls: z.number().optional(),
          inputTokens: z.number(),
          outputTokens: z.number(),
        }),
      ),
      monthlyLimit: z.number().nullable(),
    }),
  }),
};
