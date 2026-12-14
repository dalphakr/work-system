import { EventSourceParserStream } from "eventsource-parser/stream";
import { z } from "zod";
import { CommandError } from "../../registry.ts";

const failure = () =>
  new CommandError(
    "model_unavailable",
    "The provider did not complete a text response.",
    502,
  );
const tokens = z.number().int().nonnegative().optional();
const usage = z.object({
  input_tokens: tokens,
  output_tokens: tokens,
  prompt_tokens: tokens,
  completion_tokens: tokens,
});
const openAI = z.object({
  error: z.unknown().optional(),
  usage: usage.nullish(),
  choices: z.array(
    z.object({
      index: z.number().optional(),
      finish_reason: z.string().nullish(),
      delta: z.object({
        content: z.string().nullish(),
        tool_calls: z.unknown().optional(),
        function_call: z.unknown().optional(),
      }),
    }),
  ),
});
const anthropic = z.object({
  type: z.string(),
  message: z.object({ usage: usage.optional() }).optional(),
  usage: usage.optional(),
  content_block: z
    .object({ type: z.string(), text: z.string().optional() })
    .optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      stop_reason: z.string().nullish(),
    })
    .optional(),
});

export async function readModelStream(
  response: Response,
  isAnthropic: boolean,
  onText: (text: string) => Promise<void>,
) {
  if (
    !response.body ||
    !response.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("text/event-stream")
  )
    throw failure();
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream({ maxBufferSize: 1024 * 1024 }))
    .getReader();
  const pieces: string[] = [];
  let inputTokens: number | null = null,
    outputTokens: number | null = null,
    finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      let text: string | undefined;
      if (isAnthropic) {
        const e = anthropic.parse(JSON.parse(value.data));
        if (e.type === "error" || e.delta?.stop_reason === "tool_use")
          throw failure();
        if (e.type === "message_stop") {
          finished = true;
          break;
        }
        if (e.message?.usage?.input_tokens !== undefined)
          inputTokens = e.message.usage.input_tokens;
        if (e.usage?.output_tokens !== undefined)
          outputTokens = e.usage.output_tokens;
        if (e.type === "content_block_start") {
          if (e.content_block?.type !== "text") throw failure();
          text = e.content_block.text;
        } else if (e.type === "content_block_delta") {
          if (e.delta?.type !== "text_delta") throw failure();
          text = e.delta.text;
        }
      } else {
        if (value.data === "[DONE]") {
          finished = true;
          break;
        }
        const e = openAI.parse(JSON.parse(value.data));
        if (e.error) throw failure();
        if (e.usage?.prompt_tokens !== undefined)
          inputTokens = e.usage.prompt_tokens;
        if (e.usage?.completion_tokens !== undefined)
          outputTokens = e.usage.completion_tokens;
        const first = e.choices.find((c) => !c.index);
        if (
          first?.delta.tool_calls != null ||
          first?.delta.function_call != null ||
          first?.finish_reason === "tool_calls" ||
          first?.finish_reason === "function_call"
        )
          throw failure();
        text = first?.delta.content ?? undefined;
      }
      if (text) {
        pieces.push(text);
        await onText(text);
      }
    }
    if (!finished || !pieces.length) throw failure();
    return { text: pieces.join(""), inputTokens, outputTokens };
  } catch {
    throw failure();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
