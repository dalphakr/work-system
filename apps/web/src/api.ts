import { runReadHeaders } from "@work-system/protocol/agent-run-read";
import {
  type CommandDefinition,
  type commandErrorDetails,
  commandErrorResponse,
  invalidInputMessage,
} from "@work-system/protocol/command";
import type { z } from "zod";
import { deviceInput } from "./device.ts";
import { allowIPadCommand, filterIPadCommandResult } from "./ipad/builtins.ts";
import { padAction } from "./ipad/native.ts";
import { isIPad } from "./ipad/platform.ts";
import {
  checkTabletNavigation,
  readForStartup,
  returningToTablet,
  tabletRequestSignal,
  visibleReadSignal,
} from "./ipad/session-requests.ts";

export class CommandError extends Error {
  readonly code: string;
  readonly status: number;
  readonly line?: number;
  readonly validationErrors?: string[];
  /** Each input path a schema refused and why (02 invalid_input). */
  readonly inputIssues?: { path: string; message: string }[];
  readonly byteSize?: number;
  /** The people `channel.addMembers` turned away (01 C-08). */
  readonly memberIds?: string[];
  constructor(
    code: string,
    message: string,
    status: number,
    details?: z.output<typeof commandErrorDetails>,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.line = details?.line;
    if (code === "invalid_input") {
      this.validationErrors = details?.validationErrors;
      this.inputIssues = details?.inputIssues;
    }
    if (code === "too_large" && status === 413)
      this.byteSize = details?.byteSize;
    if (code === "member_unavailable") this.memberIds = details?.memberIds;
    this.name = "CommandError";
  }
}

// Failures the client raises itself. Their raw cause (a fetch TypeError or a
// Zod issue dump) goes to the console; screens get a sentence instead.
const unreachableCode = "server_unreachable";
const unreachableMessage = "Can't reach the server.";

/**
 * The schema's own wording for a refused input, as servers before
 * `inputIssues` put it in the message. Capability probes match on it.
 */
export function refusedInput(error: CommandError): string {
  return (
    error.inputIssues?.map((issue) => issue.message).join(" ") ?? error.message
  );
}

/** True when the request never reached the server or its reply was lost. */
export function serverUnreachable(error: unknown): boolean {
  return error instanceof CommandError && error.code === unreachableCode;
}

export async function requestCommand(
  name: string,
  input: unknown = {},
  signal?: AbortSignal,
): Promise<unknown> {
  signal = tabletRequestSignal(signal);
  // The native session tries its offline cache after 15 seconds. Also
  // bound the loopback read itself, including a partially delivered body.
  if (isIPad() && (name === "server.getInfo" || name === "me.get")) {
    return readForStartup(signal, 25000, (bounded) =>
      sendCommand(name, input, bounded),
    );
  }
  if (isIPad() && signal && wakeReads.has(name)) {
    return readAfterWake(name, input, signal);
  }
  return sendCommand(name, input, signal);
}

// Only repeat these read-only operations, never arbitrary POSTs. A failed
// navigation verdict otherwise stays failed until the user reopens each tab.
const wakeReads = new Set([
  "channel.list",
  "channel.get",
  "projects.list",
  "navigation.checkLocations",
  "thread.listInChannel",
  "thread.get",
]);
let repairing: Promise<unknown> | undefined;

async function readAfterWake(
  name: string,
  input: unknown,
  signal: AbortSignal,
) {
  const delays = [180, 600, 1600];
  // A tentative switch only suspends visible reads. If it is refused,
  // the original workspace still owns its running requests. Bind retries
  // to the old selection, and let document retirement cancel all requests.
  const selection = visibleReadSignal();
  const waking = returningToTablet();
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const attemptSignal =
        attempt && selection ? AbortSignal.any([signal, selection]) : signal;
      attemptSignal.throwIfAborted();
      const result = await sendCommand(name, input, attemptSignal);
      attemptSignal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      selection?.throwIfAborted();
      const delay = delays[attempt];
      if (
        delay === undefined ||
        !(error instanceof CommandError) ||
        (!waking && !returningToTablet()) ||
        !(
          serverUnreachable(error) ||
          error.code === "cancelled" ||
          (error.code === "http_error" && error.status === 403)
        )
      )
        throw error;
      if (error.status === 0 || error.status === 403) {
        if (!repairing)
          repairing = padAction("restoreTransport")
            .catch(() => false)
            .finally(() => {
              repairing = undefined;
            });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function sendCommand(name: string, input: unknown, signal?: AbortSignal) {
  if (isIPad() && !allowIPadCommand(name, input))
    throw new CommandError(
      "forbidden",
      "Only built-in apps are available on this iPad.",
      403,
    );
  if (
    isIPad() &&
    (name === "plugin.viewStatus" || name === "plugin.setEditing")
  ) {
    const { tabletEditorLifecycle } = await import(
      "./ipad/plugin-files/offline.ts"
    );
    const result = await tabletEditorLifecycle(name, input, signal);
    if (result !== undefined) return result;
  }
  const bodyText = JSON.stringify(await deviceInput(name, input));
  const hostHeaders =
    typeof window === "undefined"
      ? undefined
      : await window.workSystemWorkspaces?.hostRequestHeaders?.(name);
  // Preparing the device identity and host headers above can span a reload.
  if (isIPad()) checkTabletNavigation();
  let response: Response;
  try {
    response = await fetch(`/api/commands/${encodeURIComponent(name)}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        ...hostHeaders,
        "Content-Type": "application/json",
        ...runReadHeaders(name),
      },
      ...(hostHeaders &&
        Object.keys(hostHeaders).length > 0 && { redirect: "error" }),
      body: bodyText,
      signal,
    });
  } catch (error) {
    // A cancelled request keeps its AbortError for the caller to ignore.
    if (signal?.aborted) throw error;
    console.error(`Command ${name} could not reach the server`, error);
    throw new CommandError(unreachableCode, unreachableMessage, 0);
  }
  const body: unknown = await response.json().catch(() => undefined);
  // A request cancelled while its body was read stays an AbortError, not a bad reply.
  signal?.throwIfAborted();
  if (!response.ok) {
    const result = commandErrorResponse.safeParse(body);
    const error = result.success
      ? result.data.error
      : {
          code: "http_error",
          message: `Request failed (HTTP ${response.status}).`,
        };
    if (error.code === "unauthenticated" && typeof window !== "undefined") {
      window.dispatchEvent(new Event("work-system:unauthenticated"));
    }
    throw new CommandError(
      error.code,
      error.message,
      response.status,
      result.data?.error.details,
    );
  }
  return isIPad() ? filterIPadCommandResult(name, body) : body;
}

export function parseCommandInput<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.output<S> {
  // An input the command schema refuses fails here before the request leaves.
  // It reads as the server's own refusal (commandFailure on the server), so
  // screens that check CommandError codes or show its message handle both.
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    console.error("Command input was refused", parsed.error.issues);
    throw new CommandError("invalid_input", invalidInputMessage, 400, {
      inputIssues: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

export async function callCommand<I extends z.ZodType, O extends z.ZodType>(
  definition: CommandDefinition<I, O>,
  input: z.input<I>,
  signal?: AbortSignal,
): Promise<z.output<O>> {
  const parsed = parseCommandInput(definition.input, input);
  return requestCommandOutput(
    definition.output,
    definition.name,
    parsed,
    signal,
  );
}

/** Sends a command and reads its reply with a schema; a reply that doesn't fit reads as a sentence. */
export async function requestCommandOutput<S extends z.ZodType>(
  schema: S,
  name: string,
  input?: unknown,
  signal?: AbortSignal,
): Promise<z.output<S>> {
  return readCommandOutput(
    schema,
    name,
    await requestCommand(name, input, signal),
  );
}

/** Reads a command reply with a schema; a reply that doesn't fit reads as a sentence. */
export function readCommandOutput<S extends z.ZodType>(
  schema: S,
  name: string,
  result: unknown,
): z.output<S> {
  const output = schema.safeParse(result);
  if (output.success) return output.data;
  console.error(
    `Command ${name} returned an unexpected response`,
    output.error.issues,
  );
  throw new CommandError(
    "invalid_response",
    "Couldn't read the server's response.",
    0,
  );
}
