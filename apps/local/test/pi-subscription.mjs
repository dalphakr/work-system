import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { Runtime } from "../src/runtime.ts";
import { ChatGPTPlan } from "../src/models/chatgpt-plan.ts";
import { keychain } from "../src/models/keychain.ts";
import { hash } from "../src/projects.ts";

test("the Work System ChatGPT grant owns the callback, listed model, first response and resumed history", {
  skip: process.platform !== "darwin",
  timeout: 30000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-plan-"));
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  let rt,
    localDir,
    url,
    mode = "cancel",
    terminal = "completed",
    exchanges = 0,
    refreshes = 0;
  const id = randomUUID(),
    bearer = randomUUID(),
    refresh = randomUUID(),
    code = randomUUID(),
    client = "oaiapp_fixture";
  const usageResetsAt = Math.floor(Date.now() / 1000) + 3 * 24 * 3600;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const calls = [],
    loginUrls = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const b of req) body.push(b);
    if (req.url === "/api/accounts/oauth/token") {
      exchanges++;
      const form = new URLSearchParams(Buffer.concat(body).toString());
      assert.equal(form.get("client_id"), client);
      if (form.get("grant_type") === "refresh_token") {
        assert.equal(form.get("refresh_token"), refresh);
        assert.equal(form.get("resource"), url + "/v1");
        refreshes++;
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            access_token: bearer,
            refresh_token: refresh + "-rotated",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
        return;
      }
      assert.equal(form.get("code"), code);
      assert.equal(form.get("resource"), url + "/v1");
      assert.equal(
        createHash("sha256")
          .update(form.get("code_verifier"))
          .digest("base64url"),
        loginUrls.at(-1).get("code_challenge"),
      );
      assert.equal(
        form.get("redirect_uri"),
        loginUrls.at(-1).get("redirect_uri"),
      );
      const idToken = await new SignJWT({
        email: "a@example.test",
        nonce: mode === "bad-nonce" ? "wrong" : loginUrls.at(-1).get("nonce"),
      })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuedAt()
        .setIssuer(url)
        .setSubject("member-a")
        .setAudience(client)
        .setExpirationTime("5m")
        .sign(privateKey);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id_token: idToken,
          access_token: bearer,
          refresh_token: mode === "identity" ? undefined : refresh,
          expires_in: mode === "ready" ? 30 : 3600,
          token_type: "Bearer",
          scope:
            mode === "identity"
              ? "openid email"
              : "openid email resource.invoke chatgpt.tokens.use.direct",
        }),
      );
      return;
    }
    assert.equal(req.headers.authorization, "Bearer " + bearer);
    if (req.url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          models: [
            {
              slug: "fixture-visible",
              input_modalities: ["text", "image"],
              display_name: "Fixture plan",
              visibility: "list",
            },
            {
              slug: "fixture-hidden",
              display_name: "Hidden",
              visibility: "hide",
            },
          ],
        }),
      );
      return;
    }
    assert.equal(req.url, "/v1/responses");
    const request = JSON.parse(Buffer.concat(body).toString());
    assert.equal(request.store, false);
    assert.equal(request.max_output_tokens, undefined);
    assert.equal(
      request.input.some((m) => m.role === "system"),
      false,
    );
    assert.equal(request.instructions, undefined);
    assert.equal(request.input[0].role, "developer");
    assert.match(request.input[0].content, /Work System tools act as the owner/);
    assert.equal(request.stream, true);
    assert.ok(request.tools.some(tool => tool.name === "request_user_input"));
    assert.equal(request.model, "fixture-visible");
    calls.push(
      request.input
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => [
          m.role,
          typeof m.content === "string"
            ? m.content
            : m.content.map((c) => c.text).join(""),
        ]),
    );
    const text = calls.length === 1 ? "First reply" : "Second reply";
    const refusals = {
      usage_limit: [
        429,
        {
          type: "usage_limit_reached",
          message: "The usage limit has been reached",
          plan_type: "pro",
          resets_at: usageResetsAt,
        },
      ],
      expired: [
        401,
        {
          message: "Provided authentication token is expired.",
          code: "token_expired",
        },
      ],
      not_eligible: [
        403,
        {
          message: "This user is not eligible for Subscription Sharing.",
          code: "subscription_sharing_user_not_eligible",
        },
      ],
    };
    if (refusals[terminal]) {
      const [status, error] = refusals[terminal];
      res
        .writeHead(status, {
          "Content-Type": "application/json",
          "x-should-retry": "false",
        })
        .end(JSON.stringify({ error }));
      return;
    }
    if (terminal === "stream_usage_limit") {
      // Sign in with ChatGPT refused the turn inside an accepted stream (12-16).
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        "data: " +
          JSON.stringify({
            type: "error",
            code: "subscription_sharing_usage_limit_exceeded",
            message:
              "The ChatGPT user has reached their Subscription Sharing usage limit.",
          }) +
          "\n\n",
      );
      return;
    }
    const item = {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [],
    };
    const part = { type: "output_text", text: "", annotations: [] };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of [
      {
        type: "response.created",
        response: { id: "resp_1", status: "in_progress" },
      },
      { type: "response.output_item.added", item },
      { type: "response.content_part.added", part },
      { type: "response.output_text.delta", delta: text },
      {
        type: "response.output_item.done",
        item: { ...item, content: [{ ...part, text }] },
      },
      ...(terminal === "eof"
        ? []
        : [
            {
              type: "response." + terminal,
              response: { id: "resp_1", status: terminal },
            },
          ]),
    ])
      res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port;
  const provider = {
    issuer: url,
    api: url + "/v1",
    keys,
    open: async (href) => {
      const u = new URL(href);
      assert.equal(u.origin, url);
      const q = u.searchParams;
      loginUrls.push(q);
      assert.match(q.get("ext_agent_host_id"), /^urn:uuid:/);
      const callback = new URL(q.get("redirect_uri"));
      callback.search = new URLSearchParams({
        state: "wrong",
        code,
        client_id: client,
      });
      assert.equal((await fetch(callback)).status, 400);
      if (mode === "cancel") return;
      callback.searchParams.set("state", q.get("state"));
      assert.equal((await fetch(callback)).status, 200);
    },
  };
  const bind = {
    type: "bind",
    serverOrigin: "https://fixture.invalid",
    workspaceId: "workspace",
    accountId: "member",
  };
  const h = {
    harness: "work-system",
    expectedMemberId: "member",
    expectedWorkspaceId: "workspace",
  };
  async function restart() {
    if (rt) await rt.shutdown();
    rt = new Runtime();
    await rt.parent(bind);
    localDir = rt.agents.projects.dir;
    rt.agents.chatGPTPlan = new ChatGPTPlan(
      localDir,
      rt.controller.signal,
      provider,
    );
  }
  t.after(async () => {
    if (rt) await rt.shutdown();
    if (localDir)
      await keychain(
        "remove",
        hash(JSON.stringify([localDir, "work-system-plan"])),
        undefined,
        "Work System ChatGPT plan",
      );
    server.closeAllConnections();
    server.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await restart();
  const inspect = () => rt.command("local.agent.inspect", h);
  assert.equal((await inspect()).state, "signed_out");
  const agreed = {
    ...h,
    acceptedRisk: true,
    expectedConnectionId: (await inspect()).connectionId,
  };
  const cancel = rt.command("local.agent.signIn", agreed);
  while (!loginUrls.length) await delay(10);
  assert.equal((await inspect()).state, "signing_in");
  assert.equal(
    (await rt.command("local.agent.cancelSignIn", h)).state,
    "signed_out",
  );
  assert.equal((await cancel).state, "signed_out");
  assert.equal(exchanges, 0);
  for (mode of ["bad-nonce", "identity", "ready"]) {
    const status = await rt.command("local.agent.signIn", agreed);
    assert.equal(status.state, mode === "ready" ? "ready" : "signed_out");
    for (const secret of [bearer, refresh, code])
      assert.ok(!JSON.stringify(status).includes(secret));
  }
  assert.equal(
    new Set(loginUrls.map((q) => q.get("ext_agent_host_id"))).size,
    1,
  );
  assert.equal(loginUrls.at(-1).get("client_id"), client);
  const status = await inspect();
  assert.deepEqual(
    status.models.map((m) => m.model),
    ["fixture-visible"],
  );
  assert.equal(status.account.email, "a@example.test");
  assert.equal(refreshes, 1);
  assert.deepEqual(
    (await rt.agents.chatGPTPlan.connection("fixture-visible", () => {})).model
      .input,
    ["text", "image"],
  );
  await assert.rejects(
    rt.command("local.agent.inspect", { ...h, expectedMemberId: "other" }),
    { code: "wrong_account" },
  );
  await assert.rejects(
    rt.command("local.agent.inspect", {
      ...h,
      expectedWorkspaceId: "other-workspace",
    }),
    { code: "wrong_account" },
  );
  const a = {
    id,
    ownerId: "member",
    method: "subscription",
    scope: "personal",
    provider: "chatgpt",
    models: [{ modelId: "fixture-visible", enabled: true, alias: "My alias" }],
    baseUrl: null,
    keyLast4: "",
    monthlyLimit: null,
    defaultModelId: "fixture-visible",
    workspaceDefault: false,
    status: "ready",
  };
  rt.agents.cache = {
    call: async (name) => {
      assert.equal(name, "aiModel.list");
      return { models: [a], default: null };
    },
  };
  await rt.command("local.agent.registrations.bindModels", {
    ...h,
    connectionId: status.connectionId,
    aiModelId: id,
    modelIds: ["fixture-visible"],
    expectedAccountEmail: "a@example.test",
  });
  rt.agents.cache = undefined;
  const choice = {
    harness: h.harness,
    connectionId: status.connectionId,
    aiModelId: id,
    model: "fixture-visible",
  };
  await rt.command("local.agent.registrations.add", {
    ...h,
    agent: { ...choice, prefix: "Work System", alias: "My alias", efforts: [] },
  });
  async function ended(turn, state = "completed") {
    for (let i = 0; i < 200; i++) {
      const run = (
        await rt.command("local.agent.read", { threadId: turn.threadId })
      ).runs.find((r) => r.id === turn.runId);
      if (run?.endedAt) {
        assert.equal(run.state, state, run.error);
        return run;
      }
      await delay(25);
    }
    assert.fail("Turn did not end");
  }
  const first = await rt.command("local.agent.start", {
    ...h,
    ...choice,
    channelId: "channel",
    workspaceName: "Fixture-" + id,
    prompt: "First prompt",
  });
  assert.equal((await ended(first)).answer, "First reply");
  await restart();
  assert.equal(
    (await rt.command("local.agent.inspect", { ...h, aiModelId: id }))
      .boundModels[0].aiModelId,
    id,
  );
  const second = await rt.command("local.agent.reply", {
    ...h,
    threadId: first.threadId,
    prompt: "Second prompt",
  });
  const run = await ended(second);
  assert.equal(run.answer, "Second reply");
  assert.deepEqual(calls, [
    [["user", "First prompt"]],
    [
      ["user", "First prompt"],
      ["assistant", "First reply"],
      ["user", "Second prompt"],
    ],
  ]);
  const journal = await rt.command("local.agent.getRun", {
    threadId: first.threadId,
    answerId: run.answerId,
  });
  assert.equal(journal.run.body, "Second reply");
  for (const secret of [bearer, refresh, code])
    assert.ok(!JSON.stringify(journal).includes(secret));
  const completions = async (turn) => {
    const { events } = await rt.command("local.agent.events", {
      threadId: turn.threadId,
      runId: turn.runId,
    });
    return events.filter((e) => e.method === "work-system/answerCompleted");
  };
  assert.deepEqual(
    (await completions(second)).map((e) => e.payload.providerTerminal),
    ["response.completed"],
  );
  for (terminal of ["eof", "incomplete", "failed"]) {
    const interrupted = await rt.command("local.agent.reply", {
      ...h,
      threadId: first.threadId,
      prompt: "Test interrupted stream",
    });
    await ended(interrupted, "failed");
    assert.deepEqual(await completions(interrupted), []);
  }
  const failures = {
    usage_limit: `Usage limit reached for Fixture plan. Resets ${new Date(usageResetsAt * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`,
    stream_usage_limit: "Usage limit reached for Fixture plan.",
    expired: "Sign in to Work System and try again.",
    not_eligible: "This ChatGPT plan can't be used here.",
  };
  for (terminal of Object.keys(failures)) {
    const rejected = await rt.command("local.agent.reply", {
      ...h,
      threadId: first.threadId,
      prompt: "Test provider rejection",
    });
    assert.equal((await ended(rejected, "failed")).error, failures[terminal]);
  }
});
