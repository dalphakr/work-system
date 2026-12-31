import type { HttpBindings } from "@hono/node-server";
import type { Database } from "@work-system/db";
import type { Hono } from "hono";
import { commandTextResponse } from "./command-stream.ts";
import { execute } from "./commands.js";
import type { RequestState } from "./modules/account/auth.js";
import { CommandError, type Registry } from "./registry.js";

export function registerCommandHttp(
  app: Hono<{ Bindings: HttpBindings }>,
  db: Database,
  registry: Registry,
  requestState: (request: Request, peer: string) => RequestState,
  onOwnerCreated?: () => void | Promise<void>,
) {
  app.post("/api/commands/:name", async (c) => {
    if (
      c.req.header("content-type")?.split(";")[0]?.trim() !== "application/json"
    )
      throw new CommandError("invalid_input", "Send a JSON request.", 415);
    const state = requestState(
      c.req.raw,
      c.env.incoming.socket.remoteAddress ?? "",
    );
    let input: unknown;
    try {
      input = await c.req.json();
    } catch {
      throw new CommandError("invalid_input", "Malformed JSON.");
    }
    const name = c.req.param("name");
    if (
      (name === "pullRequest.generateDescription" ||
        name === "pullRequest.suggestResolution") &&
      c.req
        .header("accept")
        ?.split(",")
        .some((type) => type.trim() === "application/x-ndjson")
    ) {
      const closed = new AbortController();
      const outgoing = c.env.outgoing;
      outgoing.once("close", () => closed.abort());
      return commandTextResponse(
        (stream) => execute(db, registry, name, input, state, false, stream),
        AbortSignal.any([closed.signal, c.req.raw.signal]),
        state.responseHeaders,
      );
    }
    const result = await execute(
      db,
      registry,
      name,
      input,
      state,
      false,
      undefined,
      c.req.raw.signal,
    );
    if (name === "setup.createOwner") await onOwnerCreated?.();
    state.responseHeaders.set("cache-control", "no-store");
    return Response.json(result, { headers: state.responseHeaders });
  });
}
