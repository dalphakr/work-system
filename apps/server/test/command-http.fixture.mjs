import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { registerCommandHttp } from "../src/command-http.ts";
import { commandFailure } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { mcpResponse } from "../src/mcp.ts";
import { principal } from "../src/modules/account/auth.ts";
import { avatarResponse } from "../src/modules/account/profile.ts";
import { requests } from "../src/modules/account/request.ts";
import {
  cliPath,
  cliScript,
  mcpPath,
} from "../src/modules/cloud-agents/cli.ts";
import { cloudAgentMcpResponse } from "../src/modules/cloud-agents/mcp.ts";
import { oauthRoutes } from "../src/modules/cloud-agents/oauth.ts";
import { packageResponse } from "../src/modules/plugins/device-runtime.ts";
import { mediaResponse } from "../src/modules/plugins/media.ts";
import { registerProjectMediaHttp } from "../src/modules/projects/media.ts";
import { CommandError } from "../src/registry.ts";

export async function listenToCommands(t, db, registry, secret) {
  const app = new Hono();
  let loseReply = false;
  const beforeCommand = new Map();
  const afterCommand = new Map();
  app.use("/api/commands/*", async (c, next) => {
    const after = afterCommand.get(c.req.path);
    afterCommand.delete(c.req.path);
    const intercept = beforeCommand.get(c.req.path);
    if (intercept) {
      beforeCommand.delete(c.req.path);
      const response = await intercept(c.req.raw);
      if (response) return response;
    }
    await next();
    if (after) c.res = await after(c.res);
    if (
      loseReply &&
      c.res.ok &&
      [
        "/api/commands/data.apply",
        "/api/commands/pullRequest.createData",
        "/api/commands/pullRequest.addDataChanges",
        "/api/commands/pullRequest.merge",
        "/api/commands/projects.pull.attachFiles",
        "/api/commands/thread.publish",
      ].includes(c.req.path)
    ) {
      loseReply = false;
      c.res = Response.json(
        { error: { code: "unavailable", message: "Reply lost after commit." } },
        { status: 503 },
      );
    }
  });
  app.onError((error) => {
    const e = commandFailure(error);
    return Response.json(
      {
        error: {
          code: e.code,
          message: e.message,
          ...(e.httpDetails && { details: e.httpDetails }),
        },
      },
      { status: e.status },
    );
  });
  const requestState = (req, address) => ({
    address,
    origin: new URL(req.url).origin,
    headers: req.headers,
    responseHeaders: new Headers(),
    secret,
    setupCode: "",
  });
  registerCommandHttp(app, db, registry, requestState);
  registerProjectMediaHttp(app, db, registry, requestState);
  app.get("/api/avatars/:id", (c) => {
    const state = requestState(c.req.raw, c.env.incoming.socket.remoteAddress);
    return db.transaction((tx) => avatarResponse(tx, state, c.req.param("id")));
  });
  // Use the same authenticated range handler as the deployed workspace.
  app.get("/api/plugin-media/:id", async (c) => {
    const state = requestState(c.req.raw, c.env.incoming.socket.remoteAddress);
    return db.transaction(async (tx) => {
      const { actor, sessionId } = await principal(tx, state);
      if (actor.agentId)
        throw new CommandError("forbidden", "Permission denied.", 403);
      return requests.run({ ...state, sessionId }, () =>
        mediaResponse(
          db,
          registry,
          context(tx, actor),
          c.req.param("id"),
          c.req.raw,
        ),
      );
    });
  });
  // The CLI download a Cloud Agent updates itself from, as in start.ts.
  app.get(cliPath, () => new Response(cliScript));
  // The cloud Agents' read-only MCP and its OAuth server, as in start.ts.
  app.all(mcpPath, (c) =>
    cloudAgentMcpResponse(
      c.req.raw,
      requestState(c.req.raw, c.env.incoming.socket.remoteAddress),
      db,
      registry,
    ),
  );
  app.route("/", oauthRoutes(db));
  // The package download a device plugin starts from, as in start.ts.
  app.get("/api/plugin-packages/:pluginId/:releaseId", (c) => {
    const state = requestState(c.req.raw, c.env.incoming.socket.remoteAddress);
    return db.transaction(async (tx) => {
      const { actor, sessionId } = await principal(tx, state);
      return requests.run({ ...state, sessionId }, () =>
        packageResponse(
          context(tx, actor),
          c.req.param("pluginId"),
          c.req.param("releaseId"),
          c.req.raw,
        ),
      );
    });
  });
  app.post("/mcp", (c) =>
    mcpResponse(
      c.req.raw,
      requestState(c.req.raw, c.env.incoming.socket.remoteAddress),
      db,
      registry,
    ),
  );
  const server = createServer(getRequestListener(app.fetch));
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ),
  );
  const origin = "http://127.0.0.1:" + server.address().port;
  async function invoke(who, name, body) {
    const response = await fetch(origin + "/api/commands/" + name, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: who.state.headers.get("cookie"),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(result.error.message), {
        code: result.error.code,
        status: response.status,
        details: result.error.details,
      });
    return result;
  }
  return {
    origin,
    server,
    invoke,
    beforeNextCommand(name, intercept) {
      beforeCommand.set("/api/commands/" + name, intercept);
    },
    afterNextCommand(name, intercept) {
      afterCommand.set("/api/commands/" + name, intercept);
    },
    loseNextPostReply: () => {
      loseReply = true;
    },
  };
}
