import { randomUUID } from "node:crypto";
import { models } from "@work-system/db/schema/account";

// Personal registrations store only catalog metadata on the server.
export async function personalModel(db, workspaceId, creatorId) {
  const aiModelId = randomUUID();
  const modelId = "local-voice-editor";
  await db.insert(models).values({
    id: aiModelId,
    workspaceId,
    creatorId,
    modelId,
    scope: "personal",
    provider: "ollama",
    method: "local_llm",
    alias: "Voice editor",
    baseUrl: "",
    secret: "",
    keyLast4: "",
  });
  // These fixtures choose the personal connection after accepting its
  // unpriced notice. The endpoint itself stays on the recording device.
  return { scope: "personal", aiModelId, modelId, confirmedCost: true };
}

export async function checkPersonal(run, identity, model) {
  const target = {
    ...identity,
    callId: randomUUID(),
    aiModelId: model.aiModelId,
    modelId: model.modelId,
  };
  await run("transcription.personal", target);
  return run("transcription.personalUsage", {
    ...target,
    inputTokens: null,
    outputTokens: null,
  });
}
