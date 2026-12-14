import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";

/** Screen-only File and Preview have initial arguments but no tool result. */
export async function sendScreenInput(
  bridge: Pick<AppBridge, "sendToolInput" | "sendToolResult">,
  input: Record<string, unknown>,
  result: unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await bridge.sendToolInput({ arguments: input });
  signal.throwIfAborted();
  if (result !== null)
    await bridge.sendToolResult(CallToolResultSchema.parse(result));
}
