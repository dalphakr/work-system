import { modelCatalogItem } from "@work-system/protocol/ai-model";
import { z } from "zod";
import type { Session } from "../../feature";
import { localCommand } from "./client";

const models = z.array(modelCatalogItem);
const login = z.object({
  loginId: z.string(),
  verificationUrl: z.url(),
  userCode: z.string(),
});
const ok = z.object({ ok: z.literal(true) });
export interface PersonalProvider {
  method: "api_key" | "local_llm";
  provider: "openai" | "anthropic" | "compatible" | "ollama" | "lmstudio";
  baseUrl?: string;
  apiKey?: string;
}
export const personalModels = {
  connect: async (input: PersonalProvider) =>
    z
      .object({ connectionId: z.string(), models })
      .parse(await localCommand("local.models.connect", input)),
  save: async (connectionId: string, modelId: string) =>
    ok.parse(
      await localCommand("local.models.save", { connectionId, modelId }),
    ),
  saveWorkspace: async (
    session: Session,
    aiModelId: string,
    credential: PersonalProvider,
  ) =>
    ok.parse(
      await localCommand("local.models.saveWorkspace", {
        expectedWorkspaceId: session.workspace.id,
        expectedMemberId: session.member.id,
        aiModelId,
        credential,
      }),
    ),
  cancel: async (connectionId: string) =>
    ok.parse(await localCommand("local.models.cancel", { connectionId })),
  catalog: async (modelId: string) =>
    z
      .object({ models })
      .parse(await localCommand("local.models.catalog", { modelId })),
  remove: async (modelId: string) =>
    ok.parse(await localCommand("local.models.remove", { modelId })),
  loginStart: async () =>
    login.parse(await localCommand("local.codex.loginStart")),
  loginStatus: async (loginId: string) =>
    z
      .object({
        state: z.enum(["pending", "completed", "failed", "cancelled"]),
      })
      .parse(await localCommand("local.codex.loginStatus", { loginId })),
  loginCancel: async (loginId: string) =>
    ok.parse(await localCommand("local.codex.loginCancel", { loginId })),
};
