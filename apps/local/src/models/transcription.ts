import { randomUUID } from "node:crypto";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { parseOrganizerPrompt } from "@work-system/protocol/transcription-organizer";
import { transcriptionCommands } from "@work-system/protocol/transcriptions";
import { z } from "zod";
import { LocalError } from "../http.ts";
import type { PrivateSync } from "../sync.ts";
import {
  type Credential,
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
  models: Pick<PersonalModels, "read">;
  sync: Pick<PrivateSync, "post">;
  current: () => boolean;
  signal: AbortSignal;
};

const wrongAccount = () =>
  new LocalError("wrong_account", "The desktop account changed.", 403);
const unavailable = () =>
  new LocalError("model_unavailable", "Choose an enabled personal model.", 409);
const providerError = () =>
  new LocalError(
    "provider_error",
    "The model did not return a usable reply.",
    502,
  );

const { inputTokens, outputTokens } = usage.input.shape;
const openAiUsage = z.object({
  usage: z
    .object({
      prompt_tokens: inputTokens.optional(),
      completion_tokens: outputTokens.optional(),
    })
    .nullish(),
});
const anthropicUsage = z.object({
  usage: z
    .object({
      input_tokens: inputTokens.optional(),
      output_tokens: outputTokens.optional(),
    })
    .nullish(),
});
const completion = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop").nullish(),
      message: z.object({
        role: z.literal("assistant").optional(),
        content: z.string(),
        tool_calls: z.array(z.never()).length(0).nullish(),
        function_call: z.null().optional(),
        refusal: z.null().optional(),
      }),
    }),
  ]),
});
const messages = z.object({
  stop_reason: z.enum(["end_turn", "stop_sequence"]).nullish(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
});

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
      2048,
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

function measured(credential: Credential, json: unknown) {
  if (credential.provider === "anthropic") {
    const { usage } = anthropicUsage.parse(json);
    return {
      inputTokens: usage?.input_tokens ?? null,
      outputTokens: usage?.output_tokens ?? null,
    };
  }
  const { usage } = openAiUsage.parse(json);
  return {
    inputTokens: usage?.prompt_tokens ?? null,
    outputTokens: usage?.completion_tokens ?? null,
  };
}

function answer(credential: Credential, json: unknown) {
  const text =
    credential.provider === "anthropic"
      ? messages
          .parse(json)
          .content.map((part) => part.text)
          .join("")
      : completion.parse(json).choices[0].message.content;
  if (
    !text.trim() ||
    text.length > 24_576 ||
    (credential.apiKey && text.includes(credential.apiKey))
  )
    throw providerError();
  return { text };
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
      const grant = await post(permission.name, invocation);
      if (!permission.output.safeParse(grant).success)
        throw new LocalError(
          "forbidden",
          "This recording is no longer available.",
          403,
        );
      check();
      this.attempts.push({ registration: aiModelId, time: performance.now() });
      const json = await complete(credential, modelId, prompt, signal);
      check();

      // A provider can bill a malformed or truncated answer. Record measured
      // usage before accepting text. A lost receipt reuses its call ID and
      // never repeats inference or rechecks the now-consumed quota.
      const receipt = usage.input.parse({
        ...invocation,
        ...measured(credential, json),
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
      return answer(credential, json);
    } catch (error) {
      check();
      if (error instanceof LocalError) throw error;
      throw providerError();
    } finally {
      this.active.delete(aiModelId);
    }
  }
}
