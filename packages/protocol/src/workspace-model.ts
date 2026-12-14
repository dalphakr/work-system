import { z } from "zod";
import { defineCommand } from "./command.js";

const baseUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, "Enter a base URL without credentials, query or fragment.");
export const workspaceModel = z.object({
  id: z.uuid(),
  alias: z.string(),
  modelId: z.string(),
  baseUrl,
  keyLast4: z.string(),
  ownerId: z.string(),
});
export const modelCommands = {
  get: defineCommand({
    name: "workspace_model.get",
    description: "Get the configured workspace models",
    input: z.object({}),
    output: z.object({
      model: workspaceModel.nullable(),
      models: z.array(workspaceModel),
    }),
  }),
  set: defineCommand({
    name: "workspace_model.set",
    description: "Verify and save a workspace model",
    input: z.object({
      id: z.uuid().optional(),
      alias: z.string().trim().min(1).max(100),
      modelId: z.string().trim().min(1).max(256),
      baseUrl: baseUrl.default("https://api.openai.com/v1"),
      apiKey: z.string().max(8192).optional(),
    }),
    output: workspaceModel,
  }),
  remove: defineCommand({
    name: "workspace_model.remove",
    description: "Remove a workspace model",
    input: z.object({ id: z.uuid() }),
    output: z.object({ ok: z.literal(true) }),
  }),
};
