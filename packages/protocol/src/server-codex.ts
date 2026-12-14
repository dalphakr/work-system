import { z } from "zod";
import { defineCommand } from "./command.ts";
export const serverCodexStatus = z.object({
  state: z.enum(["signed_out", "pending", "signed_in", "unavailable"]),
  verificationUrl: z.string().nullable(),
  userCode: z.string().nullable(),
  installed: z.boolean(),
  accountEmail: z.string().nullable(),
  loginId: z.string().nullable(),
  aiModelId: z.uuid().nullable().optional(),
  applied: z.boolean().optional(),
  previousAccountEmail: z.string().nullable().optional(),
  plan: z.string().nullable().optional(),
});
export const subscriptionSelector = z.strictObject({
  aiModelId: z.uuid().optional(),
  loginId: z.uuid().optional(),
});
export const modelEfforts = z.array(z.string().trim().min(1).max(32)).max(16);
export const serverModelOption = z.object({
  id: z.string(),
  displayName: z.string(),
  efforts: modelEfforts.optional(),
});
export const completedServerLogin = z.object({
  loginId: z.uuid(),
  accountEmail: z.string().nullable(),
  plan: z.string().nullable(),
  models: z.array(serverModelOption),
});
const input = subscriptionSelector;
export const serverCodexCommands = {
  startServerLogin: defineCommand({
    name: "aiModel.startServerLogin",
    description:
      "Start a new subscription login or reauthorize the selected workspace model",
    input: z.strictObject({
      aiModelId: z.uuid().optional(),
      acceptedRisk: z.boolean().optional(),
    }),
    output: serverCodexStatus,
  }),
  cancelServerLogin: defineCommand({
    name: "aiModel.cancelServerLogin",
    description: "Cancel a subscription login you started",
    input: z.strictObject({ loginId: z.uuid() }),
    output: serverCodexStatus,
  }),
  status: defineCommand({
    name: "serverCodex.status",
    description: "Get the server Codex login state",
    input,
    output: serverCodexStatus,
  }),
  login: defineCommand({
    name: "serverCodex.login",
    description: "Start device authorization for the server Codex installation",
    input: input.extend({ acceptedRisk: z.boolean().optional() }),
    output: serverCodexStatus,
  }),
  cancel: defineCommand({
    name: "serverCodex.cancel",
    description: "Cancel your pending server Codex login",
    input: z.object({ loginId: z.string().min(1) }).strict(),
    output: serverCodexStatus,
  }),
  logout: defineCommand({
    name: "serverCodex.logout",
    description: "Sign out the server Codex installation",
    input,
    output: serverCodexStatus,
  }),
  listModels: defineCommand({
    name: "serverCodex.listModels",
    description: "List models available to the server Codex account",
    input,
    output: z.object({
      models: z.array(serverModelOption),
    }),
  }),
};
