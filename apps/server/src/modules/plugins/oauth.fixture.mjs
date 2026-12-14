import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { session } from "@work-system/db/schema/account";
import { pluginConnections } from "@work-system/db/schema/plugins";
import { requests } from "../account/request.ts";
import { runToolFixture } from "./run-tool.fixture.mjs";
import { catalogDevice } from "./tool-catalog.fixture.mjs";

export function fixtureOAuth(origin) {
  const refreshTokens = new Map();
  const tokens = new Map(),
    codes = new Map(),
    clients = new Map();
  const json = (res, obj, status = 200) =>
    res
      .writeHead(status, { "content-type": "application/json" })
      .end(JSON.stringify(obj));
  const read = async (req) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    return Buffer.concat(chunks).toString();
  };
  return {
    async handle(req, res) {
      const { pathname, searchParams } = new URL(req.url, origin);
      switch (pathname) {
        case "/.well-known/oauth-protected-resource/private":
          json(res, {
            resource: origin + "/private",
            authorization_servers: [origin],
          });
          return true;
        case "/.well-known/oauth-authorization-server":
          json(res, {
            issuer: origin,
            authorization_endpoint: origin + "/authorize",
            token_endpoint: origin + "/token",
            registration_endpoint: origin + "/register",
            userinfo_endpoint: origin + "/userinfo",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
          });
          return true;
        case "/register": {
          const metadata = JSON.parse(await read(req)),
            client_id = randomUUID();
          clients.set(client_id, metadata.redirect_uris);
          json(res, { ...metadata, client_id }, 201);
          return true;
        }
        case "/authorize": {
          const redirect = searchParams.get("redirect_uri"),
            client = searchParams.get("client_id"),
            actor = req.headers["x-fixture-member"];
          if (
            !clients.get(client)?.includes(redirect) ||
            searchParams.get("code_challenge_method") !== "S256" ||
            !actor
          ) {
            json(res, {}, 400);
            return true;
          }
          const location = new URL(redirect),
            code = randomUUID();
          codes.set(code, {
            actor,
            client,
            redirect,
            challenge: searchParams.get("code_challenge"),
          });
          location.searchParams.set("state", searchParams.get("state"));
          location.searchParams.set("code", code);
          res.writeHead(302, { location: location.href }).end();
          return true;
        }
        case "/token": {
          const params = new URLSearchParams(await read(req));
          if (params.get("grant_type") === "refresh_token") {
            const grant = refreshTokens.get(params.get("refresh_token"));
            if (!grant || params.get("client_id") !== grant.client) {
              json(res, { error: "invalid_grant" }, 400);
              return true;
            }
            const token = randomUUID();
            tokens.set(token, grant.actor);
            json(res, {
              token_type: "Bearer",
              access_token: token,
              expires_in: 3600,
            });
            return true;
          }
          const code = params.get("code"),
            grant = codes.get(code);
          if (
            !grant ||
            grant.client !== params.get("client_id") ||
            grant.redirect !== params.get("redirect_uri") ||
            grant.challenge !==
              createHash("sha256")
                .update(params.get("code_verifier") ?? "")
                .digest("base64url")
          ) {
            json(res, { error: "invalid_grant" }, 400);
            return true;
          }
          codes.delete(code);
          const token = randomUUID();
          tokens.set(token, grant.actor);
          const refresh = randomUUID();
          refreshTokens.set(refresh, grant);
          json(res, {
            token_type: "Bearer",
            access_token: token,
            refresh_token: refresh,
            expires_in: 1,
          });
          return true;
        }
        case "/userinfo":
          json(res, {
            preferred_username: tokens.get(req.headers.authorization?.slice(7)),
          });
          return true;
        case "/private":
          if (!tokens.has(req.headers.authorization?.slice(7))) {
            res
              .writeHead(401, {
                "www-authenticate":
                  'Bearer resource_metadata="' +
                  origin +
                  '/.well-known/oauth-protected-resource/private"',
              })
              .end();
            return true;
          }
          return false;
        default:
          return false;
      }
    },
    async verify({ db, registry, call, member, guest, wire, openers }) {
      for (const a of [member, guest])
        await db.insert(session).values({
          id: a.memberId + "-oauth",
          userId: a.memberId,
          token: randomUUID(),
          expiresAt: new Date(Date.now() + 3600000),
        });
      const run = (actor, name, input) =>
        requests.run(
          {
            sessionId: actor.memberId + "-oauth",
            origin: "https://workspace.fixture.test",
          },
          () => call(actor, name, input),
        );
      const input = {
          source: "remote",
          url: origin + "/private",
          name: "personal-mcp",
        },
        draft = { url: input.url };
      const inspect = () => run(member, "plugin.inspect", input);
      assert.equal((await inspect()).requiresOAuth, true);
      assert.equal((await inspect()).connection.connected, false);
      await assert.rejects(run(member, "plugin.add", input), {
        code: "connection_required",
      });
      const authorize = async (a, target) => {
        const { authorizationUrl } = await run(a, "plugin.connect", target);
        const res = await wire(authorizationUrl, {
          headers: { "x-fixture-member": a.memberId },
          redirect: "manual",
        });
        assert.equal(res.status, 302);
        const callback = new URL(res.headers.get("location"));
        assert.equal(callback.pathname, "/plugins/oauth/callback");
        return Object.fromEntries(callback.searchParams);
      };
      const finish = (a, params) => run(a, "plugin.completeConnection", params);
      const initial = await authorize(member, draft);
      await assert.rejects(finish(guest, initial), { code: "not_found" });
      assert.deepEqual(await finish(member, initial), {
        connected: true,
        accountLabel: member.memberId,
      });
      await assert.rejects(finish(member, initial), { code: "not_found" });
      assert.equal((await inspect()).connection.accountLabel, member.memberId);
      await assert.rejects(run(guest, "plugin.add", input), {
        code: "connection_required",
      });
      const p = await run(member, "plugin.add", input),
        target = { pluginId: p.id };
      const device = catalogDevice();
      const listed = async (a) =>
        (await run(a, "plugin.getToolCatalog", device)).tools.some(
          (t) => t.pluginId === p.id,
        );
      assert.equal(await listed(member), true);
      assert.equal(await listed(guest), false);
      const open = (a) =>
        run(a, "plugin.open", { ...target, entrypoint: "global" });
      const info = (a) => run(a, "plugin.get", target);
      assert.equal(
        (await info(member)).connection.accountLabel,
        member.memberId,
      );
      assert.equal((await info(guest)).connection.connected, false);
      const memberView = await open(member);
      await assert.rejects(open(guest), { code: "connection_required" });
      const canceled = await authorize(guest, target);
      await run(guest, "plugin.disconnect", target);
      await assert.rejects(finish(guest, canceled), { code: "not_found" });
      const denied = await authorize(guest, target);
      assert.equal(
        (await finish(guest, { state: denied.state, error: "access_denied" }))
          .connected,
        false,
      );
      assert.equal(
        (await finish(guest, await authorize(guest, target))).accountLabel,
        guest.memberId,
      );
      await open(guest);
      assert.deepEqual(openers, [member.memberId, guest.memberId]);
      const records = await db.select().from(pluginConnections);
      assert.equal(records.length, 2);
      for (const token of tokens.keys()) {
        assert.ok(!JSON.stringify(records).includes(token));
        assert.ok(!JSON.stringify(await info(guest)).includes(token));
      }
      const before = openers.length;
      const tool = await runToolFixture({
        db,
        registry,
        call,
        member,
        guest,
        pluginId: p.id,
        toolName: "dashboard",
        sessionId: member.memberId + "-oauth",
      });
      assert.equal(tool.p.requiresApproval, false);
      assert.deepEqual(tool.annotated.annotations, { readOnlyHint: true });
      assert.equal(tool.p.effect.destructive, undefined);
      assert.equal(openers.length, before + 1);
      assert.deepEqual(tool.first, {
        content: [{ type: "text", text: "opened" }],
        structuredContent: { agent: "Codex Tool fixture" },
        _meta: { widget: "private-metadata" },
      });
      const lost = randomUUID();
      await assert.rejects(tool.fault(lost));
      await assert.rejects(tool.fault(lost), { code: "call_outcome_unknown" });
      assert.equal(openers.length, before + 2);
      await run(member, "plugin.disconnect", target);
      await assert.rejects(tool.invoke(), { code: "connection_required" });
      await assert.rejects(tool.invoke(randomUUID()), {
        code: "connection_required",
      });
      assert.equal(openers.length, before + 2);
      await tool.close();
      await assert.rejects(open(member), { code: "connection_required" });
      await assert.rejects(
        run(member, "plugin.viewStatus", { viewId: memberView.viewId }),
      );
      await open(guest);
      assert.equal(await listed(member), false);
      assert.equal(await listed(guest), true);
      await run(member, "plugin.remove", target);
    },
    actor(req) {
      return tokens.get(req.headers.authorization?.slice(7));
    },
  };
}
