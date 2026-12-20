import { constants as bufferLimits } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { StringDecoder } from "node:string_decoder";
import { invalidInputMessage } from "@work-system/protocol/command";
import { ZodError, z } from "zod";

export class LocalError extends Error {
  code: string;
  status: number;
  // The server's reason for a refused Agent call, such as "agent_action_off".
  reason?: string;
  // The first call of a two-step Agent action: the token and effect the
  // harness repeats the call with (04 9-15).
  confirmation?: { confirm_token: string; effect?: Record<string, unknown> };
  // Structured error details such as the active run count for agent_run_in_progress.
  details?: Record<string, unknown>;
  constructor(
    code: string,
    message: string,
    status = 400,
    reason?: string,
    confirmation?: LocalError["confirmation"],
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.reason = reason;
    this.confirmation = confirmation;
    this.details = details;
  }
}

const refusedIssues = z.array(z.object({ message: z.string() }));
/**
 * The schema's own wording for an input the server refused, as servers before
 * `inputIssues` put it in the message. Capability probes match on it.
 */
export function refusedInput(error: LocalError): string {
  const issues = refusedIssues.safeParse(error.details?.issues);
  return issues.success
    ? issues.data.map((issue) => issue.message).join(" ")
    : error.message;
}

/**
 * Reads an Agent tool's arguments. A refusal reads like the server's schema
 * refusal, keeping each input path and reason in `issues` (02 invalid_input).
 */
export function toolInput<T extends z.ZodType>(
  schema: T,
  raw: unknown,
): z.output<T> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new LocalError(
    "invalid_input",
    invalidInputMessage,
    400,
    undefined,
    undefined,
    {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    },
  );
}

export const maxExportBytes = 100 * 1024 ** 2;
// Standard base64 plus escaped project paths and account identifiers.
export const maxExportBodyBytes = Math.ceil(maxExportBytes / 3) * 4 + 64 * 1024;

async function bodyOf(request: IncomingMessage, name: string) {
  // A drop can contain multiple 20 MiB images in one JSON string.
  const maxBytes =
    name === "local.plugin.prepareAssets"
      ? bufferLimits.MAX_STRING_LENGTH
      : name === "local.saveImage" || name === "local.plugin.saveImage"
        ? 28 * 1024 ** 2
        : name === "local.files.export"
          ? maxExportBodyBytes
          : 2 ** 21;
  if (
    name === "local.files.export" &&
    Number(request.headers["content-length"]) > maxBytes
  )
    throw new LocalError("too_large", "Request too large.", 413);
  const decoder = new StringDecoder("utf8");
  let text = "";
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new LocalError("too_large", "Request too large.", 413);
    }
    text += decoder.write(chunk);
  }
  try {
    const body: unknown = JSON.parse(text + decoder.end());
    return body;
  } catch {
    throw new LocalError("invalid_input", "Expected a JSON body.");
  }
}

export async function listen(
  origin: string,
  dispatch: (
    name: string,
    body: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>,
  media?: (
    id: string,
    request: IncomingMessage,
    response: ServerResponse,
  ) => Promise<void>,
) {
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer(async (request, response) => {
    try {
      const localHost = `127.0.0.1:${request.socket.localPort}`;
      if (
        request.headers.host !== localHost ||
        request.headers.origin !== origin
      ) {
        throw new LocalError("forbidden", "Untrusted origin or host.", 403);
      }
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
      response.setHeader("Cache-Control", "no-store");
      const name = /^\/api\/commands\/([a-zA-Z.]+)$/.exec(
        request.url ?? "",
      )?.[1];
      const mediaId = /^\/api\/local-media\/([A-Za-z0-9_-]{43})$/.exec(
        request.url ?? "",
      )?.[1];
      if (!name && !(media && mediaId))
        throw new LocalError("not_found", "Unknown endpoint.", 404);
      if (name && request.method === "OPTIONS") {
        response
          .writeHead(204, {
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Private-Network": "true",
          })
          .end();
        return;
      }
      const received = Buffer.from(request.headers.authorization ?? "");
      if (
        received.length !== expected.length ||
        !timingSafeEqual(expected, received)
      ) {
        throw new LocalError("unauthenticated", "Invalid local session.", 401);
      }
      if (media && mediaId) {
        if (request.method !== "GET" && request.method !== "HEAD")
          throw new LocalError("method_not_allowed", "Use GET or HEAD.", 405);
        await media(mediaId, request, response);
        return;
      }
      if (!name) throw new LocalError("not_found", "Unknown endpoint.", 404);
      if (request.method !== "POST")
        throw new LocalError("method_not_allowed", "Use POST.", 405);
      if (
        request.headers["content-type"]?.split(";")[0] !== "application/json"
      ) {
        throw new LocalError(
          "invalid_input",
          "Expected application/json.",
          415,
        );
      }
      const body = await bodyOf(request, name);
      const lifetime = new AbortController();
      const abort = () => lifetime.abort();
      if (response.destroyed) return;
      response.once("close", abort);
      let result: unknown;
      try {
        result = await dispatch(name, body, lifetime.signal);
      } finally {
        response.off("close", abort);
      }
      if (response.destroyed) return;
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(result));
    } catch (cause) {
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      const error =
        cause instanceof LocalError
          ? cause
          : cause instanceof ZodError
            ? new LocalError("invalid_input", "Invalid command input.")
            : new LocalError("local_failed", "Local operation failed.", 500);
      // Resume after the async iterator has detached. Its cleanup pauses the stream.
      if (error.status === 413) request.resume();
      response
        .writeHead(error.status, { "Content-Type": "application/json" })
        .end(
          JSON.stringify({
            error: {
              ...error.details,
              code: error.code,
              message: error.message,
            },
          }),
        );
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing local listener.");
  return {
    server,
    discovery: {
      version: 1,
      baseUrl: `http://127.0.0.1:${address.port}`,
      token,
    },
  };
}
