import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { fixtureOAuth } from "./oauth.fixture.mjs";

// Translate only this fixture's logical HTTPS origin to its loopback listener.
export async function exerciseRemote(t, call, member, guest, db, registry) {
  const origin = "https://mcp.fixture.test";
  const oauth = fixtureOAuth(origin);
  const callers = [],
    openers = [];
  const tools = [
    {
      name: "dashboard",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
      _meta: {
        ui: { resourceUri: "ui://demo/home" },
        "openai/ui": { entrypoints: [{ type: "global" }] },
      },
    },
  ];
  const http = createServer(async (req, res) => {
    if (await oauth.handle(req, res)) return;
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks));
    if (id === undefined) {
      res.writeHead(202).end();
      return;
    }
    let result;
    switch (method) {
      case "initialize":
        result = {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: {
            name: "remote-example",
            title: "Remote example",
            version: "1.0",
          },
        };
        break;
      case "tools/list":
        result = { tools };
        break;
      case "resources/read":
        result = {
          contents: [
            {
              uri: params.uri,
              mimeType: "text/html;profile=mcp-app",
              text: "<p>Remote dashboard</p>",
            },
          ],
        };
        break;
      case "tools/call":
        if (req.url === "/private") {
          openers.push(oauth.actor(req));
          assert.equal(oauth.actor(req), params._meta["work-system/caller"].id);
        }
        callers.push(params._meta["work-system/caller"].id);
        if (params.arguments?.fault) {
          res.writeHead(502).end();
          return;
        }
        result = {
          content: [{ type: "text", text: "opened" }],
          ...(params._meta["work-system/caller"].agent && {
            structuredContent: {
              agent: params._meta["work-system/caller"].agent,
            },
            _meta: { widget: "private-metadata" },
          }),
        };
        break;
      default:
        res.writeHead(400).end();
        return;
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const base = `http://127.0.0.1:${http.address().port}`,
    real = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", (url, init) => {
    assert.equal(new URL(url).origin, origin);
    const { dispatcher: _, ...options } = init ?? {};
    return real(
      new URL(new URL(url).pathname + new URL(url).search, base),
      options,
    );
  });
  try {
    const input = { source: "remote", url: origin + "/mcp" };
    const inspection = await call(member, "plugin.inspect", input);
    assert.deepEqual(
      [inspection.source, inspection.name, inspection.requiresOAuth],
      ["remote", "remote-example", false],
    );
    const p = await call(member, "plugin.add", {
      ...input,
      name: "remote-home",
      displayName: "My dashboard",
    });
    assert.deepEqual(
      [p.name, p.displayName, p.source, p.builtIn],
      ["remote-home", "My dashboard", "remote", false],
    );
    for (const actor of [member, guest]) {
      const view = await call(actor, "plugin.open", {
        pluginId: p.id,
        entrypoint: "global",
      });
      assert.equal(view.resource.text, "<p>Remote dashboard</p>");
      assert.equal(view.result.content[0].text, "opened");
    }
    assert.deepEqual(callers, [member.memberId, guest.memberId]);
    await assert.rejects(call(guest, "plugin.remove", { pluginId: p.id }), {
      code: "forbidden",
    });
    await assert.rejects(
      call(member, "plugin.setActiveRelease", {
        pluginId: p.id,
        releaseId: p.activeReleaseId,
      }),
      { code: "forbidden" },
    );
    await assert.rejects(
      call(member, "plugin.add", { ...input, name: "media" }),
      { code: "name_taken" },
    );
    await call(member, "plugin.remove", { pluginId: p.id });
    await oauth.verify({
      db,
      registry,
      call,
      member,
      guest,
      wire: globalThis.fetch,
      openers,
    });
  } finally {
    mock.mock.restore();
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  }
}
