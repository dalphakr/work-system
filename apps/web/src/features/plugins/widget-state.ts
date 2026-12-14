import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { WidgetState } from "../../layout";
import { readStorageJson, removeStorage, writeStorage } from "../../storage.ts";

// 07 PB-08: window.openai.widgetState stays on this device. A tab or Drawer
// keeps it in its frame history entry, an answer widget block in localStorage.
export const blockWidgetStatePrefix = "work-system:plugin-widget-state:block:";
const widgetStateLimit = 256 * 1024;

/** The `work-system/widgetState` request that window.openai.setWidgetState sends. */
export function parseWidgetState(params: unknown) {
  const request = z.object({ state: z.json() }).strict().safeParse(params);
  if (!request.success)
    throw new McpError(ErrorCode.InvalidParams, "Invalid widget state.");
  if (JSON.stringify(request.data.state).length > widgetStateLimit)
    throw new McpError(
      ErrorCode.InvalidParams,
      "The widget state is too large.",
    );
  return request.data.state;
}

export type WidgetStateStore = {
  read(): WidgetState | null;
  save(state: WidgetState | null): void;
  forget(): void;
};

export function blockWidgetState(instance: string): WidgetStateStore {
  const key = blockWidgetStatePrefix + instance;
  return {
    read: () => z.json().catch(null).parse(readStorageJson(key, "local")),
    save(state) {
      if (state === null) removeStorage(key, "local");
      else writeStorage(key, JSON.stringify(state), "local");
    },
    forget: () => removeStorage(key, "local"),
  };
}
