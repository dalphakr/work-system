import { z } from "zod";
import { LocalError } from "./http.ts";

// Accept a window only when the selected model actually advertises it.
// Unknown model metadata never supplies a token measurement.
export const windowFields = {
  contextWindow: z.unknown().optional(),
  context_window: z.unknown().optional(),
  context_length: z.unknown().optional(),
  modelContextWindow: z.unknown().optional(),
  max_context_tokens: z.unknown().optional(),
  max_input_tokens: z.unknown().optional(),
};
const fields = z.object(windowFields);
export function reportedWindow(metadata: unknown) {
  const data = fields.safeParse(metadata).data;
  if (!data) return;
  const windows = Object.values(data).filter(
    (v): v is number =>
      typeof v === "number" && Number.isSafeInteger(v) && v > 0,
  );
  if (windows.length) return Math.min(...windows);
}

export function contextTooLarge() {
  return new LocalError(
    "context_too_large",
    "The current request and its required context exceed this model's input window.",
    400,
  );
}

// A conservative allocation in UTF-8 bytes, not reported token usage. A
// character cap alone can under-budget Hangul by 3x. The final payload is
// checked again, including the protocol's 4096-character minimum snapshot.
export function characterBudget(
  window: number | undefined,
  request: string,
  instructions: string,
  plugin: string,
  retained = 0,
) {
  if (!window) return undefined;
  const reserve = Math.min(8192, Math.ceil(window / 4));
  const fixed =
    Buffer.byteLength(request) +
    Buffer.byteLength(instructions) +
    Buffer.byteLength(plugin) +
    1024 +
    Math.min(10, request.match(/attachment:\/\//g)?.length ?? 0) * 1500;
  return Math.max(0, Math.min(600000, window - reserve - fixed - retained));
}

export function assemblyLimit(available?: number) {
  // A UTF-16 code unit takes at most three UTF-8 bytes. Reserve room for
  // local history. A tiny window can still admit a short actual response.
  return available === undefined
    ? 120000
    : Math.min(120000, Math.max(4096, Math.floor((available * 0.7) / 3)));
}

export function historyLimit(
  available: number | undefined,
  external: string | undefined,
) {
  return available === undefined
    ? 80000
    : Math.max(
        0,
        Math.min(
          80000,
          Math.floor((available - Buffer.byteLength(external ?? "")) / 3),
        ),
      );
}
