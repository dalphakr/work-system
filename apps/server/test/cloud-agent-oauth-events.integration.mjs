import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { cloudAgentEventDeliveries as deliveries } from "@work-system/db/schema/cloud-agent-events";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { eq, isNull } from "drizzle-orm";

// The public address is read when the server modules load, so they load after it.
process.env.WORK_SYSTEM_PUBLIC_URL = "https://work.example.test";
const publicUrl = process.env.WORK_SYSTEM_PUBLIC_URL;
const { openDatabase } = await import("@work-system/db/connection");
const { listenToCommands } = await import("./command-http.fixture.mjs");
const { signup } = await import("./directory-session.fixture.mjs");
const { makeRegistry } = await import("../src/commands.ts");
const { deliverDueEvents } = await import(
  "../src/modules/cloud-agents/events.ts"
);
const { setPublicHttpsTransportForTests } = await import(
  "../src/modules/cloud-agents/public-https.ts"
);

const clientId = "https://chatgpt.com/oauth/client.json";
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
const resource = publicUrl + "/api/cloud-agents/mcp";
const hooks = "https://hooks.example.test";
const cookie = (who) => who.state.headers.get("cookie");
const pkce = (verifier) =>
  createHash("sha256").update(verifier).digest("base64url");
const whsec = () => "whsec_" + randomBytes(32).toString("base64");

// ChatGPT's client document and a webhook receiver under public names. Names
// resolve through a test resolver and pass the server's address checks; only
// then does the socket go to this local server.
async function outsideParties(t) {
  const received = [];
  const plans = new Map();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const host = (req.headers.host ?? "").split(":")[0];
    if (host === "chatgpt.com") {
      const documents = {
        "/oauth/client.json": clientId,
        // A document that names another client.
        "/oauth/other.json": clientId,
      };
      const named = documents[req.url];
      res.writeHead(named ? 200 : 404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          client_id: named,
          client_name: "ChatGPT",
          redirect_uris: [redirectUri],
        }),
      );
      return;
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const json = JSON.parse(body);
    const verification = json.type === "verification";
    const status = verification ? 200 : (plans.get(req.url)?.shift() ?? 200);
    received.push({ path: req.url, headers: req.headers, body, json, status });
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(verification ? { challenge: json.challenge } : {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const names = {
    "chatgpt.com": "93.184.216.34",
    "hooks.example.test": "93.184.216.35",
    "inside.example.test": "10.0.0.7",
  };
  const restore = setPublicHttpsTransportForTests({
    resolve(hostname, _options, callback) {
      const address = names[hostname];
      if (!address)
        return callback(
          Object.assign(new Error("not found"), { code: "ENOTFOUND" }),
          [],
        );
      callback(null, [{ address, family: 4 }]);
    },
    request(url, options, callback) {
      return httpRequest(
        {
          host: url.hostname,
          port,
          path: url.pathname + url.search,
          method: options.method,
          headers: options.headers,
          timeout: options.timeout,
          agent: false,
          lookup(hostname, lookupOptions, done) {
            options.lookup(hostname, lookupOptions, (error) => {
              if (error) return done(error);
              if (lookupOptions.all)
                return done(null, [{ address: "127.0.0.1", family: 4 }]);
              done(null, "127.0.0.1", 4);
            });
          },
        },
        callback,
      );
    },
  });
  t.after(async () => {
    restore();
    await new Promise((resolve) => server.close(resolve));
  });
  const sent = (path) =>
    received.filter((e) => e.path === path && e.json.type !== "verification");
  return { received, plans, sent };
}

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-oauth-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret),
    b = await signup(host, "Member", workspaceId, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: a.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values([
    { channelId: general, userId: a.id },
    { channelId: general, userId: b.id },
  ]);
  const { origin, invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );

  const form = (path, params) =>
    fetch(origin + path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
  async function command(name, body, auth) {
    const headers = { "content-type": "application/json" };
    if (auth?.startsWith("Bearer ")) headers.authorization = auth;
    else if (auth) headers.cookie = auth;
    const reply = await fetch(origin + "/api/commands/" + name, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: reply.status, body: await reply.json().catch(() => null) };
  }
  let rpcId = 0;
  async function mcp(token, method, params = {}) {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (token) headers.authorization = "Bearer " + token;
    const reply = await fetch(resource.replace(publicUrl, origin), {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
    return {
      status: reply.status,
      headers: reply.headers,
      body: await reply.json().catch(() => null),
    };
  }
  function authorizeUrl(verifier, extra = {}) {
    const url = new URL(origin + "/oauth/authorize");
    const params = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: pkce(verifier),
      code_challenge_method: "S256",
      state: randomUUID(),
      scope: "mentions:read",
      resource,
      ...extra,
    };
    for (const [key, value] of Object.entries(params))
      if (value !== null) url.searchParams.set(key, value);
    return url;
  }
  async function authorize(verifier) {
    const url = authorizeUrl(verifier);
    const reply = await fetch(url, { redirect: "manual" });
    assert.equal(reply.status, 302);
    const location = reply.headers.get("location");
    assert.match(location, /^\/oauth\/consent#[A-Za-z0-9_-]{32,}$/);
    return {
      handle: location.split("#")[1],
      state: url.searchParams.get("state"),
    };
  }
  const exchange = (code, verifier) =>
    form("/oauth/token", {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
      resource,
    });
  async function grant(who, agentId) {
    const verifier = randomBytes(48).toString("base64url");
    const { handle, state } = await authorize(verifier);
    const allowed = await command(
      "cloudAgentAuthorization.allow",
      { request: handle, agentId },
      cookie(who),
    );
    assert.equal(allowed.status, 200);
    const back = new URL(allowed.body.redirectTo);
    assert.equal(back.origin + back.pathname, redirectUri);
    assert.equal(back.searchParams.get("state"), state);
    assert.equal(back.searchParams.get("iss"), publicUrl);
    const tokens = await exchange(back.searchParams.get("code"), verifier);
    assert.equal(tokens.status, 200);
    return tokens.json();
  }
  async function addAgent(who, alias) {
    const created = await command(
      "cloudAgent.create",
      { service: "chatgpt_dot", alias },
      cookie(who),
    );
    const connected = await command("cloudAgent.connect", {
      code: created.body.connection.code,
    });
    assert.equal(connected.status, 200);
    return { id: created.body.agent.id, credential: connected.body.credential };
  }
  return {
    db,
    secret,
    a,
    b,
    general,
    invoke,
    form,
    command,
    mcp,
    authorizeUrl,
    authorize,
    exchange,
    grant,
    addAgent,
  };
}

// 04 9-17, P-271: ChatGPT connects to one cloud Agent's read-only MCP through
// Work System's OAuth 2.1 server.
test("04 9-17: ChatGPT authorizes one cloud Agent's read-only MCP with OAuth 2.1", async (t) => {
  const w = await workspace(t);
  await outsideParties(t);
  const dot = await w.addAgent(w.a, "Dot");
  const bee = await w.addAgent(w.b, "Bee");
  const initialize = {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "openai-mcp", version: "1.0.0" },
  };

  // Discovery as ChatGPT does it.
  const anonymous = await w.mcp(null, "initialize", initialize);
  assert.equal(anonymous.status, 401);
  assert.match(
    anonymous.headers.get("www-authenticate"),
    /^Bearer resource_metadata="https:\/\/work\.example\.test\/\.well-known\/oauth-protected-resource\/api\/cloud-agents\/mcp"/,
  );
  const base = resource.replace(/\/api\/cloud-agents\/mcp$/, "");
  const local = (path) =>
    fetch(path.replace(base, new URL(w.authorizeUrl("x".repeat(43))).origin));
  const protectedResource = await (
    await local(
      base + "/.well-known/oauth-protected-resource/api/cloud-agents/mcp",
    )
  ).json();
  assert.deepEqual(protectedResource.authorization_servers, [publicUrl]);
  assert.equal(protectedResource.resource, resource);
  const server = await (
    await local(base + "/.well-known/oauth-authorization-server")
  ).json();
  assert.equal(server.issuer, publicUrl);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.equal(server.client_id_metadata_document_supported, true);
  assert.equal(server.authorization_response_iss_parameter_supported, true);

  // An unknown client, a client document naming another client, and an
  // unregistered redirect stay on the server's page.
  const page = async (extra) =>
    (await fetch(w.authorizeUrl("v".repeat(43), extra), { redirect: "manual" }))
      .status;
  assert.equal(
    await page({ redirect_uri: "https://evil.example.com/cb" }),
    400,
  );
  assert.equal(
    await page({ client_id: "https://evil.example.com/client.json" }),
    400,
  );
  assert.equal(
    await page({ client_id: "https://chatgpt.com/oauth/other.json" }),
    400,
  );
  // Once the redirect is the client's, errors go back to it with iss.
  const back = async (extra) => {
    const reply = await fetch(w.authorizeUrl("v".repeat(43), extra), {
      redirect: "manual",
    });
    assert.equal(reply.status, 302);
    const url = new URL(reply.headers.get("location"));
    assert.equal(url.searchParams.get("iss"), publicUrl);
    return url.searchParams.get("error");
  };
  assert.equal(
    await back({ code_challenge: null, code_challenge_method: null }),
    "invalid_request",
  );
  assert.equal(
    await back({ code_challenge_method: "plain" }),
    "invalid_request",
  );
  assert.equal(
    await back({ resource: publicUrl + "/api/other" }),
    "invalid_target",
  );

  // Each member sees only their own connected Agents, and only with their
  // browser session.
  const verifier = randomBytes(48).toString("base64url");
  const { handle, state } = await w.authorize(verifier);
  assert.equal(
    (await w.command("cloudAgentAuthorization.get", { request: handle }))
      .status,
    401,
  );
  assert.notEqual(
    (
      await w.command(
        "cloudAgentAuthorization.get",
        { request: handle },
        "Bearer " + dot.credential,
      )
    ).status,
    200,
  );
  const ownerView = await w.command(
    "cloudAgentAuthorization.get",
    { request: handle },
    cookie(w.a),
  );
  assert.deepEqual(
    ownerView.body.agents.map((agent) => agent.alias),
    ["Dot"],
  );
  const memberView = await w.command(
    "cloudAgentAuthorization.get",
    { request: handle },
    cookie(w.b),
  );
  assert.deepEqual(
    memberView.body.agents.map((agent) => agent.alias),
    ["Bee"],
  );
  assert.equal(
    (
      await w.command(
        "cloudAgentAuthorization.allow",
        { request: handle, agentId: bee.id },
        cookie(w.a),
      )
    ).status,
    404,
  );

  // A code goes back once, works once, and only with its PKCE verifier.
  const allowed = await w.command(
    "cloudAgentAuthorization.allow",
    { request: handle, agentId: dot.id },
    cookie(w.a),
  );
  const returned = new URL(allowed.body.redirectTo);
  assert.equal(returned.searchParams.get("state"), state);
  assert.equal(returned.searchParams.get("iss"), publicUrl);
  const code = returned.searchParams.get("code");
  assert.equal(
    (
      await w.command(
        "cloudAgentAuthorization.allow",
        { request: handle, agentId: dot.id },
        cookie(w.a),
      )
    ).status,
    404,
  );
  const wrong = await w.exchange(code, randomBytes(48).toString("base64url"));
  assert.equal(wrong.status, 400);
  assert.equal((await w.exchange(code, verifier)).status, 400);

  // Deny goes back with access_denied.
  const refused = await w.authorize(randomBytes(48).toString("base64url"));
  const denied = await w.command(
    "cloudAgentAuthorization.deny",
    { request: refused.handle },
    cookie(w.a),
  );
  assert.equal(
    new URL(denied.body.redirectTo).searchParams.get("error"),
    "access_denied",
  );

  // The token reads Dot's mentions through the MCP and nothing else.
  const tokens = await w.grant(w.a, dot.id);
  assert.match(tokens.access_token, /^wsoa_/);
  assert.match(tokens.refresh_token, /^wsor_/);
  assert.equal(tokens.scope, "mentions:read");
  const init = await w.mcp(tokens.access_token, "initialize", initialize);
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, "2025-11-25");
  const listed = await w.mcp(tokens.access_token, "tools/list");
  assert.deepEqual(listed.body.result.tools.map((tool) => tool.name).sort(), [
    "list_pending_mentions",
    "read_discussion",
  ]);
  assert.ok(
    listed.body.result.tools.every(
      (tool) => tool.annotations.readOnlyHint === true,
    ),
  );
  await w.invoke(w.b, "thread.create", {
    channelId: w.general,
    body: "[@Dot](agent://" + dot.id + ") please look at this",
  });
  const call = (token, name, args = {}) =>
    w.mcp(token, "tools/call", { name, arguments: args });
  const pending = (await call(tokens.access_token, "list_pending_mentions"))
    .body.result.structuredContent.mentions;
  assert.equal(pending.length, 1);
  const discussion = await call(tokens.access_token, "read_discussion", {
    requestId: pending[0].requestId,
  });
  assert.notEqual(discussion.body.result.isError, true);
  const beeTokens = await w.grant(w.b, bee.id);
  assert.deepEqual(
    (await call(beeTokens.access_token, "list_pending_mentions")).body.result
      .structuredContent.mentions,
    [],
  );
  assert.equal(
    (
      await call(beeTokens.access_token, "read_discussion", {
        requestId: pending[0].requestId,
      })
    ).body.result.isError,
    true,
  );

  // A CLI credential is not an MCP token, and an MCP token is not a CLI credential.
  assert.equal((await w.mcp(dot.credential, "tools/list")).status, 401);
  assert.equal(
    (
      await w.command(
        "cloudAgent.listMentions",
        {},
        "Bearer " + tokens.access_token,
      )
    ).status,
    401,
  );

  // Refresh rotates. A retry with the previous token inside the window fails
  // without ending the grant; the previous access token stops.
  const refresh = (token) =>
    w.form("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: token,
      client_id: clientId,
      resource,
    });
  const rotated = await refresh(tokens.refresh_token);
  assert.equal(rotated.status, 200);
  const next = await rotated.json();
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  assert.equal((await w.mcp(tokens.access_token, "tools/list")).status, 401);
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
  assert.equal((await w.mcp(next.access_token, "tools/list")).status, 200);

  // Revoking the refresh token ends the grant.
  const revoked = await w.form("/oauth/revoke", {
    token: next.refresh_token,
    client_id: clientId,
  });
  assert.equal(revoked.status, 200);
  assert.equal((await w.mcp(next.access_token, "tools/list")).status, 401);

  // Disconnecting Dot ends its grants and its open requests.
  const second = await w.grant(w.a, dot.id);
  const open = await w.authorize(randomBytes(48).toString("base64url"));
  await w.invoke(w.a, "cloudAgent.disconnect", { id: dot.id });
  assert.equal((await w.mcp(second.access_token, "tools/list")).status, 401);
  assert.equal((await refresh(second.refresh_token)).status, 400);
  const after = await w.command(
    "cloudAgentAuthorization.get",
    { request: open.handle },
    cookie(w.a),
  );
  assert.deepEqual(after.body.agents, []);
  assert.equal(
    (
      await w.command(
        "cloudAgentAuthorization.allow",
        { request: open.handle, agentId: dot.id },
        cookie(w.a),
      )
    ).status,
    404,
  );

  // A deactivated member's Agent stops reading.
  assert.equal((await w.mcp(beeTokens.access_token, "tools/list")).status, 200);
  await w.db
    .update(members)
    .set({ active: false })
    .where(eq(members.id, w.b.id));
  assert.equal((await w.mcp(beeTokens.access_token, "tools/list")).status, 401);
});

function signedBy(entry, key) {
  const signature = createHmac(
    "sha256",
    Buffer.from(key.slice("whsec_".length), "base64"),
  )
    .update(
      entry.headers["webhook-id"] +
        "." +
        entry.headers["webhook-timestamp"] +
        "." +
        entry.body,
    )
    .digest("base64");
  return entry.headers["webhook-signature"] === "v1," + signature;
}

// 04 9-17, P-271: a mention wakes the Agent's service through MCP Events.
test("an answered thread delivers a follow-up once through MCP and polling", async (t) => {
  const w = await workspace(t);
  const outside = await outsideParties(t);
  const dot = await w.addAgent(w.a, "Dot");
  const second = await w.addAgent(w.a, "Other");
  const token = (await w.grant(w.a, dot.id)).access_token;
  const key = whsec();
  const subscription = await w.mcp(token, "events/subscribe", {
    name: "mention.requested",
    arguments: {},
    cursor: null,
    delivery: { mode: "webhook", url: hooks + "/thread", secret: key },
  });
  const cli = (name, input, agent = dot) =>
    w.command(name, input, "Bearer " + agent.credential);
  const status = (await cli("cloudAgent.deliveryStatus", {})).body;
  assert.equal(status.authorized, true);
  assert.deepEqual(status.subscriptions, [
    {
      id: subscription.body.result.id,
      refreshBefore: subscription.body.result.refreshBefore,
    },
  ]);
  const unrelated = (await cli("cloudAgent.deliveryStatus", {}, second)).body;
  assert.equal(unrelated.authorized, false);
  assert.deepEqual(unrelated.subscriptions, []);
  const mention = "[@Dot](agent://" + dot.id + ")";
  const root = await w.invoke(w.b, "thread.create", {
    channelId: w.general,
    body: mention + " Hi!",
  });
  const [request] = (await cli("cloudAgent.listMentions", {})).body.mentions;
  assert.equal(request.followUp, undefined);
  assert.equal(
    (
      await cli("thread.replyToAgentMention", {
        requestId: request.requestId,
        body: "Hello!",
      })
    ).status,
    200,
  );
  const add = (body) =>
    w.invoke(w.b, "thread.create", {
      channelId: w.general,
      parentThreadId: root.id,
      body,
    });
  const follow = await add("Please react to the original post.");
  await deliverDueEvents(w.db, w.secret);
  const sent = outside.sent("/thread");
  assert.equal(sent.length, 1);
  assert.ok(signedBy(sent[0], key));
  const { data } = sent[0].json;
  assert.equal(data.threadId, follow.id);
  assert.equal(data.followUp, true);
  assert.deepEqual((await cli("cloudAgent.listMentions", {})).body.mentions, [
    data,
  ]);
  const input = { requestId: data.requestId };
  const discussion = await w.mcp(token, "tools/call", {
    name: "read_discussion",
    arguments: input,
  });
  assert.equal(discussion.body.result.structuredContent.followUp, true);
  assert.equal(
    (await cli("cloudAgent.completeMention", input, second)).status,
    404,
  );
  assert.equal((await cli("cloudAgent.completeMention", input)).status, 200);
  assert.deepEqual(
    (await cli("cloudAgent.listMentions", {})).body.mentions,
    [],
  );
  const direct = await add(mention + " Is Friday still open?");
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/thread").length, 2);
  const last = outside.sent("/thread")[1].json.data;
  assert.equal(last.threadId, direct.id);
  assert.equal(last.followUp, undefined);
  await w.mcp(token, "events/unsubscribe", {
    name: "mention.requested",
    arguments: {},
    delivery: { url: hooks + "/thread" },
  });
  const polling = (await cli("cloudAgent.deliveryStatus", {})).body;
  assert.equal(polling.authorized, true);
  assert.deepEqual(polling.subscriptions, []);
});

test("04 9-17: a cloud Agent's mentions reach its subscribed service as signed MCP Events", async (t) => {
  const w = await workspace(t);
  const outside = await outsideParties(t);
  const dot = await w.addAgent(w.a, "Dot");
  const token = (await w.grant(w.a, dot.id)).access_token;
  const subscribe = (url, key, extra = {}) =>
    w.mcp(token, "events/subscribe", {
      name: "mention.requested",
      arguments: {},
      cursor: null,
      delivery: { mode: "webhook", url, secret: key },
      ...extra,
    });
  const mention = (text) =>
    w.invoke(w.b, "thread.create", {
      channelId: w.general,
      body: "[@Dot](agent://" + dot.id + ") " + text,
    });
  const retryNow = () =>
    w.db
      .update(deliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1000).toISOString() })
      .where(isNull(deliveries.outcome));

  const init = await w.mcp(token, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "openai-mcp", version: "1.0.0" },
  });
  assert.deepEqual(init.body.result.capabilities.events, {});
  const events = await w.mcp(token, "events/list");
  assert.deepEqual(
    events.body.result.events.map((event) => event.name),
    ["mention.requested"],
  );

  // Callback addresses that aren't public HTTPS on 443 never get a request.
  for (const url of [
    "http://hooks.example.test/x",
    "https://127.0.0.1/x",
    "https://10.0.0.1/x",
    "https://[::1]/x",
    "https://169.254.169.254/latest",
    "https://user:pass@hooks.example.test/x",
    "https://hooks.example.test:8443/x",
    "https://inside.example.test/x",
  ]) {
    const refused = await subscribe(url, whsec());
    assert.equal(refused.body.error?.code, -32015, url);
  }
  assert.equal(
    (await subscribe(hooks + "/x", "whsec_short")).body.error.code,
    -32602,
  );
  assert.equal(outside.received.length, 0);

  // A new address is challenged once. Subscribing again keeps the id and
  // extends it without another challenge; the lifetime has a floor.
  const keyA = whsec();
  const first = await subscribe(hooks + "/a", keyA);
  assert.match(first.body.result.id, /^sub_/);
  assert.equal(outside.received.length, 1);
  assert.equal(outside.received[0].json.type, "verification");
  assert.ok(signedBy(outside.received[0], keyA));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const short = await subscribe(hooks + "/a", keyA, { ttlMs: 1000 });
  assert.equal(short.body.result.id, first.body.result.id);
  assert.ok(Date.parse(short.body.result.refreshBefore) - Date.now() >= 55_000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = await subscribe(hooks + "/a", keyA);
  assert.equal(again.body.result.id, first.body.result.id);
  assert.ok(
    Date.parse(again.body.result.refreshBefore) >
      Date.parse(first.body.result.refreshBefore),
  );
  assert.equal(outside.received.length, 1);
  const listed = await w.invoke(w.a, "cloudAgent.list", {});
  assert.equal(listed.agents[0].wakesOnMention, true);

  // A mention goes out signed, with the same data list_pending_mentions shows.
  await mention("can you check this?");
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/a").length, 1);
  const [delivered] = outside.sent("/a");
  assert.ok(signedBy(delivered, keyA));
  assert.equal(delivered.json.name, "mention.requested");
  const pending = await w.mcp(token, "tools/call", {
    name: "list_pending_mentions",
    arguments: {},
  });
  assert.deepEqual(
    delivered.json.data,
    pending.body.result.structuredContent.mentions[0],
  );

  // A failed delivery is sent again with the same webhook-id.
  outside.plans.set("/a", [500]);
  await mention("and this one?");
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/a").at(-1).status, 500);
  await retryNow();
  await deliverDueEvents(w.db, w.secret);
  const [failed, retried] = outside.sent("/a").slice(-2);
  assert.equal(retried.status, 200);
  assert.equal(retried.headers["webhook-id"], failed.headers["webhook-id"]);
  assert.equal(outside.sent("/a").length, 3);

  // A new subscription also gets the mentions already waiting.
  const keyC = whsec();
  await subscribe(hooks + "/c", keyC);
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/c").length, 2);
  assert.ok(outside.sent("/c").every((entry) => signedBy(entry, keyC)));

  // After unsubscribing, that address gets nothing more.
  await w.mcp(token, "events/unsubscribe", {
    name: "mention.requested",
    arguments: {},
    delivery: { url: hooks + "/c" },
  });
  await mention("one more");
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/c").length, 2);
  assert.equal(outside.sent("/a").length, 4);

  // Five live subscriptions per Agent.
  for (const n of [1, 2, 3, 4])
    assert.match(
      (await subscribe(hooks + "/limit" + n, whsec())).body.result.id,
      /^sub_/,
    );
  assert.equal(
    (await subscribe(hooks + "/limit5", whsec())).body.error.code,
    -32602,
  );
  await deliverDueEvents(w.db, w.secret);

  // Disconnecting the Agent stops a delivery waiting to be retried.
  outside.plans.set("/a", [500]);
  await mention("last one");
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.sent("/a").at(-1).status, 500);
  const before = outside.received.length;
  await w.invoke(w.a, "cloudAgent.disconnect", { id: dot.id });
  await retryNow();
  await deliverDueEvents(w.db, w.secret);
  assert.equal(outside.received.length, before);
  assert.equal((await w.mcp(token, "tools/list")).status, 401);
});
