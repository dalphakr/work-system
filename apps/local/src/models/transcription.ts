import { createHmac, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { parseOrganizerPrompt } from "@work-system/protocol/transcription-organizer";
import { transcriptionReply } from "@work-system/protocol/transcription-provider";
import { transcriptionCommands } from "@work-system/protocol/transcriptions";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { hash } from "../projects.ts";
import type { PrivateSync } from "../sync.ts";
import {
  type Credential,
  endpoint,
  type PersonalModels,
  requestPersonalText,
} from "./personal.ts";

const permission = transcriptionCommands.personal;
const usage = transcriptionCommands.personalUsage;
const { workspaceId, memberId, rootId, aiModelId, modelId } =
  permission.input.shape;
const request = z.strictObject({
  rootId,
  aiModelId,
  modelId,
  expectedWorkspaceId: workspaceId,
  expectedMemberId: memberId,
  batch: transcriptionCommands.organize.input.shape.batch,
});

type Binding = {
  workspaceId: string;
  memberId: string;
  db: DatabaseSync;
  models: Pick<PersonalModels, "read" | "credentialRevision">;
  sync: Pick<PrivateSync, "post">;
  current: () => boolean;
  signal: AbortSignal;
};

const wrongAccount = () =>
  new LocalError("wrong_account", "The desktop account changed.", 403);
const unavailable = () =>
  new LocalError("model_unavailable", "Choose an enabled personal model.", 409);
const changed = () =>
  new LocalError(
    "model_changed",
    "Restore the original personal model connection to retry this recording.",
    409,
  );
const providerError = () =>
  new LocalError(
    "provider_error",
    "The model did not return a usable reply.",
    502,
  );

// The workspace cannot see the Mac's provider address or credential. Keep
// only a per-recording tag in this account's private store. Use the effective
// endpoint and the entire key, including rotations with the same last digits.
function connectionVersion(
  request: z.output<typeof permission.input>,
  credential: Credential,
) {
  return createHmac(
    "sha256",
    JSON.stringify([endpoint(credential), credential.apiKey ?? ""]),
  )
    .update(
      JSON.stringify([
        "work-system/personal-transcription/v1",
        request.workspaceId,
        request.memberId,
        request.rootId.toLowerCase(),
        request.aiModelId,
        request.modelId,
        credential.provider,
        credential.method,
      ]),
    )
    .digest("base64url");
}

function verifyConnection(
  db: DatabaseSync,
  recording: string,
  version: string,
  pin: boolean,
) {
  try {
    // A surrounding transaction could roll back a pin after dispatch.
    if (db.isTransaction) throw new Error("Uncommitted private store.");
    if (pin)
      db.prepare(
        "INSERT INTO transcription_connections(recording,version) VALUES(?,?) ON CONFLICT(recording) DO NOTHING",
      ).run(recording, version);
    const saved = db
      .prepare(
        "SELECT version FROM transcription_connections WHERE recording=?",
      )
      .get(recording);
    if (saved ? saved.version !== version : pin) throw changed();
  } catch (error) {
    if (error instanceof LocalError) throw error;
    throw new LocalError(
      "local_storage",
      "Couldn't verify the recording's personal model connection.",
      503,
    );
  }
}

// Bound the decoded body, including chunked and compressed provider replies.
// Never return the raw provider error, which can echo credentials or speech.
async function responseBody(response: Response): Promise<unknown> {
  const limit = 256 * 1024;
  if (!response.ok || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429)
      throw new LocalError(
        "model_limit_reached",
        "The provider usage limit was reached.",
        429,
      );
    throw providerError();
  }
  if (!response.body) throw providerError();
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw providerError();
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function complete(
  credential: Credential,
  modelId: string,
  prompt: string,
  signal: AbortSignal,
) {
  let response: Response;
  try {
    response = await requestPersonalText(
      credential,
      modelId,
      prompt,
      "transcription",
      signal,
    );
  } catch {
    throw new LocalError(
      "provider_unavailable",
      "Couldn't reach the model provider.",
      502,
    );
  }
  return responseBody(response);
}

export class PersonalTranscription {
  private readonly active = new Map<string, string>();
  private attempts: { registration: string; time: number }[] = [];

  async invoke(raw: unknown, binding: Binding) {
    const selected = request.safeParse(raw);
    if (!selected.success)
      throw new LocalError("invalid_input", "Invalid transcription request.");
    const {
      expectedMemberId,
      expectedWorkspaceId,
      aiModelId,
      modelId,
      rootId,
      batch,
    } = selected.data;
    if (
      expectedWorkspaceId !== binding.workspaceId ||
      expectedMemberId !== binding.memberId
    )
      throw wrongAccount();
    let prompt: string;
    try {
      prompt = parseOrganizerPrompt(batch);
      if (prompt !== batch) throw new Error();
    } catch {
      throw new LocalError(
        "invalid_input",
        "Invalid transcription model request.",
      );
    }

    if (
      this.active.size >= 2 ||
      this.active.has(aiModelId) ||
      [...this.active.values()].includes(rootId)
    )
      throw new LocalError(
        "model_busy",
        "This device is already processing a recording.",
        429,
      );
    const now = performance.now();
    this.attempts = this.attempts.filter(({ time }) => now - time < 60_000);
    if (
      this.attempts.filter(({ registration }) => registration === aiModelId)
        .length >= 120
    )
      throw new LocalError(
        "model_busy",
        "Too many model requests. Try again shortly.",
        429,
      );
    this.active.set(aiModelId, rootId);
    const deadline = AbortSignal.timeout(90_000);
    const signal = AbortSignal.any([binding.signal, deadline]);
    const check = () => {
      if (!binding.current()) throw wrongAccount();
      if (binding.signal.aborted)
        throw new LocalError("cancelled", "Transcription was cancelled.", 409);
      if (deadline.aborted)
        throw new LocalError(
          "provider_timeout",
          "The model request timed out.",
          504,
        );
    };
    const post = async (name: string, body: unknown) => {
      check();
      const limit = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      try {
        const value = await binding.sync.post(name, body, limit);
        check();
        return value;
      } catch (error) {
        check();
        if (
          error instanceof LocalError &&
          error.status >= 400 &&
          error.status < 500
        )
          throw new LocalError(
            error.code,
            "The workspace refused this transcription request.",
            error.status,
          );
        throw new LocalError(
          "sync_failed",
          "Couldn't verify access with the workspace.",
          503,
        );
      }
    };
    try {
      const list = aiModelCommands.list;
      const result = list.output.safeParse(await post(list.name, {}));
      const row = result.data?.models.find((model) => model.id === aiModelId);
      if (
        row?.scope !== "personal" ||
        row.ownerId !== expectedMemberId ||
        row.status !== "ready" ||
        row.credentialsUnreadable ||
        row.method === "subscription" ||
        row.provider === "chatgpt" ||
        row.provider === "claude" ||
        !row.models.some(
          (choice) => choice.enabled && choice.modelId === modelId,
        )
      )
        throw unavailable();

      check();
      const revision = binding.models.credentialRevision(aiModelId);
      const credential = await binding.models.read(row).catch(() => null);
      if (
        !credential ||
        credential.provider !== row.provider ||
        credential.method !== row.method
      )
        throw new LocalError(
          "not_connected",
          "Reconnect this personal model on your Mac.",
          409,
        );

      // The credential lookup may outlive channel access. Reserve exactly
      // this invocation after it finishes, with no further wait before dispatch.
      check();
      const invocation = permission.input.parse({
        workspaceId: expectedWorkspaceId,
        memberId: expectedMemberId,
        rootId,
        aiModelId,
        modelId,
        callId: randomUUID(),
      });
      const recording = hash(rootId.toLowerCase());
      const version = connectionVersion(invocation, credential);
      if (binding.models.credentialRevision(aiModelId) !== revision)
        throw changed();
      verifyConnection(binding.db, recording, version, false);
      const grant = await post(permission.name, invocation);
      if (!permission.output.safeParse(grant).success)
        throw new LocalError(
          "forbidden",
          "This recording is no longer available.",
          403,
        );
      check();
      if (
        binding.models.credentialRevision(aiModelId) !== revision ||
        connectionVersion(invocation, credential) !== version
      )
        throw changed();
      // Pin only an authorized request, durably, before its first network
      // attempt. A timeout or missing usage acknowledgment must keep the pin.
      verifyConnection(binding.db, recording, version, true);
      this.attempts.push({ registration: aiModelId, time: performance.now() });
      const json = await complete(credential, modelId, prompt, signal);
      check();

      // A provider can bill a malformed or truncated answer. Record measured
      // usage before accepting text. A lost receipt reuses its call ID and
      // never repeats inference or rechecks the now-consumed quota.
      const { text, inputTokens, outputTokens } = transcriptionReply(
        credential.provider,
        json,
      );
      const receipt = usage.input.parse({
        ...invocation,
        inputTokens,
        outputTokens,
      });
      const accepted = await post(usage.name, receipt).catch(
        (error: unknown) => {
          if (
            error instanceof LocalError &&
            error.code === "sync_failed" &&
            error.status === 503
          )
            return post(usage.name, receipt);
          throw error;
        },
      );
      if (!usage.output.safeParse(accepted).success)
        throw new LocalError(
          "forbidden",
          "The recording is no longer available.",
          403,
        );
      check();
      if (!text || (credential.apiKey && text.includes(credential.apiKey)))
        throw providerError();
      return { text };
    } catch (error) {
      check();
      if (error instanceof LocalError) throw error;
      throw providerError();
    } finally {
      this.active.delete(aiModelId);
    }
  }
}
