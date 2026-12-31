import { z } from "zod";

const openAISnapshot = /-\d{4}-\d{2}-\d{2}$/;
function openAIReasoning(modelId: string) {
  const id = modelId.replace(openAISnapshot, "");
  return (
    /^gpt-[56](?:\.\d)?(?:-mini|-nano)?$/.test(id) ||
    /^gpt-(?:5\.6|6(?:\.\d)?)-(?:luna|terra|sol|astra)$/.test(id) ||
    /^(?:o1(?:-mini|-preview)?|o3(?:-mini)?|o4-mini)$/.test(id)
  );
}

function claudeReasoning(modelId: string) {
  return /^claude-(?:opus|sonnet|haiku)-5[-.][56](?:-\d{8}|-latest)?$/.test(
    modelId,
  );
}

function reasoningModel(provider: string, modelId: string) {
  if (provider === "openai") return openAIReasoning(modelId);
  if (provider === "anthropic") return claudeReasoning(modelId);
  return (
    provider === "compatible" &&
    (openAIReasoning(modelId.replace(/^openai\//, "")) ||
      claudeReasoning(modelId.replace(/^anthropic\//, "")))
  );
}

// The provider's total includes invisible reasoning. A gateway can expose
// the same model ID without supporting native effort settings.
export function transcriptionCompletionOptions(
  provider: string,
  modelId: string,
  baseUrl: string,
) {
  const limit = reasoningModel(provider, modelId) ? 8192 : 2048;
  if (provider !== "openai") return { max_tokens: limit };
  const luna =
    modelId.replace(openAISnapshot, "") === "gpt-6-luna" &&
    baseUrl.replace(/\/+$/, "") === "https://api.openai.com/v1";
  return {
    max_completion_tokens: limit,
    ...(luna ? { reasoning_effort: "medium" } : {}),
  };
}

const textBlock = z.object({ type: z.literal("text"), text: z.string() });
const thinking = z.object({ type: z.enum(["thinking", "redacted_thinking"]) });
const assistant = z.object({
  role: z.literal("assistant").optional(),
  refusal: z.null().optional(),
  tool_calls: z.array(z.never()).length(0).nullish(),
  function_call: z.null().optional(),
  audio: z.null().optional(),
});
const envelope = z.object({
  error: z.null().optional(),
  refusal: z.null().optional(),
});
const choice = envelope.extend({
  finish_reason: z.literal("stop").nullish(),
  message: assistant.extend({
    content: z.union([
      z.string(),
      z
        .array(textBlock)
        .transform((blocks) => blocks.map((b) => b.text).join("")),
    ]),
  }),
});
const chat = envelope.extend({ choices: z.tuple([choice]).rest(choice) });
const messages = envelope.extend({
  role: z.literal("assistant").optional(),
  stop_reason: z.enum(["end_turn", "stop_sequence"]).nullish(),
  content: z.array(z.discriminatedUnion("type", [textBlock, thinking])),
});
const count = z.int().nonnegative().max(2_147_483_647).nullish();
const measured = z.object({
  usage: z
    .object({
      input_tokens: count,
      output_tokens: count,
      prompt_tokens: count,
      completion_tokens: count,
    })
    .nullish(),
});

// A provider may bill even a refusal, tool call or truncated response. Return
// measured totals once, including reasoning, and withhold unusable content.
export function transcriptionReply(provider: string, json: unknown) {
  const { usage } = measured.parse(json);
  const anthropic = provider === "anthropic";
  const text = anthropic
    ? messages
        .safeParse(json)
        .data?.content.map((block) => (block.type === "text" ? block.text : ""))
        .join("")
    : chat.safeParse(json).data?.choices[0].message.content;
  return {
    text:
      text?.trim() && text.length <= 24_576 && !text.includes("\0") ? text : "",
    inputTokens:
      (anthropic ? usage?.input_tokens : usage?.prompt_tokens) ?? null,
    outputTokens:
      (anthropic ? usage?.output_tokens : usage?.completion_tokens) ?? null,
  };
}

// Only a connection check can succeed without text. Require evidence that
// reasoning consumed the entire check, without paying for a second request.
export const connectionTestTokens = 64;
const exhausted = z.literal(connectionTestTokens);
const chatCheck = envelope.extend({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("length"),
      message: assistant.extend({ content: z.literal("").nullish() }),
    }),
  ]),
  usage: z.object({
    prompt_tokens: count,
    completion_tokens: exhausted,
    completion_tokens_details: z.object({ reasoning_tokens: exhausted }),
  }),
});
const messagesCheck = messages.extend({
  stop_reason: z.literal("max_tokens"),
  content: z.array(thinking).min(1),
  usage: z.object({ input_tokens: count, output_tokens: exhausted }),
});

export function reasoningConnectionCheck(
  provider: string,
  modelId: string,
  json: unknown,
) {
  if (!reasoningModel(provider, modelId)) return;
  const result = (
    provider === "anthropic" ? messagesCheck : chatCheck
  ).safeParse(json);
  if (result.success) return transcriptionReply(provider, json);
}
