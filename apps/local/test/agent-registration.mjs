import assert from "node:assert/strict";
import { chmod, copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  agentPreferences,
  changeHarnessPrefix,
  changeRegistration,
  getAgentComposerOptions,
  rememberAgentChoice,
  sendAgentPrompt,
} from "../../web/src/features/local/composer.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { listen } from "../src/http.ts";
import { Runtime } from "../src/runtime.ts";

test("registered agents and the original reply survive gateway changes while each registration keeps its own catalog", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws registrations "));
  const trace = join(dir, "stdio.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WS_SIDE_TRACE: trace,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/side-harness.mjs", import.meta.url),
    ),
  };
  const originalEnv = Object.keys(env).map((k) => process.env[k]);
  Object.assign(process.env, env);
  const originalFetch = globalThis.fetch;
  const savedGlobals = ["window", "location", "localStorage"].map((k) =>
    Object.getOwnPropertyDescriptor(globalThis, k),
  );
  const session = { workspace: { id: "workspace" }, member: { id: "owner" } };
  let opened;
  const listening = [];
  async function closeDevice() {
    if (!opened) return;
    await opened.rt.shutdown();
    opened.server.closeAllConnections();
    await new Promise((r) => opened.server.close(r));
    opened = undefined;
  }
  t.after(async () => {
    await closeDevice();
    for (const s of listening) {
      s.closeAllConnections();
      await new Promise((r) => s.close(r));
    }
    globalThis.fetch = originalFetch;
    ["window", "location", "localStorage"].forEach((k, i) => {
      if (savedGlobals[i])
        Object.defineProperty(globalThis, k, savedGlobals[i]);
      else delete globalThis[k];
    });
    Object.keys(env).forEach((k, i) => {
      if (originalEnv[i] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[i];
    });
    await rm(dir, { recursive: true, force: true });
  });
  async function open(s = session, origin = "https://primary.example.test") {
    await closeDevice();
    const gateway = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("aiThread.getPromptSettings"))
        res.end('{"settings":null,"revision":0}');
      else {
        res.writeHead(503);
        res.end('{"error":{"code":"unavailable","message":"offline"}}');
      }
    });
    await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
    listening.push(gateway);
    const address = "http://127.0.0.1:" + gateway.address().port;
    const rt = new Runtime();
    await rt.parent({
      type: "bind",
      accountId: s.member.id,
      workspaceId: s.workspace.id,
      serverOrigin: origin,
    });
    const { server, discovery } = await listen(address, (n, p) =>
      rt.command(n, p),
    );
    opened = { rt, server };
    const storage = new Map();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { workSystemLocal: { discovery: async () => discovery } },
    });
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: new URL(address),
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (k) => storage.get(k) ?? null },
    });
    globalThis.fetch = (url, init) =>
      originalFetch(new URL(url, address), {
        ...init,
        headers: { ...init?.headers, origin: address },
      });
    return { rt, address, storage };
  }
  const a = await open(),
    agent = {
      harness: "codex",
      connectionId: a.rt.agents.connection("codex"),
      model: "fixture-model",
      alias: "Personal",
      prefix: "QA",
      efforts: ["high"],
      defaultEffort: "high",
    };
  const custom = join(dir, "chosen codex.mjs");
  await copyFile(env.WORK_SYSTEM_CODEX_PATH, custom);
  await chmod(custom, 0o700);
  await assert.rejects(a.rt.parent({ type: "codexExecutable", path: dir }), {
    code: "invalid_executable",
  });
  await a.rt.parent({ type: "codexExecutable", path: custom });
  const inspect = (rt, identity = session) =>
    rt.command("local.agent.inspect", {
      harness: "codex",
      expectedMemberId: identity.member.id,
      expectedWorkspaceId: identity.workspace.id,
    });
  assert.equal((await inspect(a.rt)).path, custom);
  const { agents, harnessPrefixes } = await changeHarnessPrefix(
    session,
    "codex",
    "QA",
  );
  assert.deepEqual(agents, []);
  assert.deepEqual(harnessPrefixes, { codex: "QA" });
  await assert.rejects(changeHarnessPrefix(session, "codex", "x".repeat(21)));
  await changeRegistration(session, "add", agent);
  const selection = {
    connectionId: agent.connectionId,
    model: agent.model,
    effort: "high",
  };
  await rememberAgentChoice(session, selection);
  const args = {
    ...selection,
    channelId: "channel",
    projectId: null,
    parentThreadId: null,
    prompt: "original",
  };
  const first = await sendAgentPrompt(session, args);
  const ended = async (rt, id) => {
    for (let i = 0; i < 150; i++) {
      const r = rt.agents.store.runs(first.threadId).find((v) => v.id === id);
      if (r?.endedAt) {
        assert.equal(r.state, "completed", r.error);
        return r;
      }
      await wait(20);
    }
    assert.fail("native turn did not finish");
  };
  const original = await ended(a.rt, first.runId);
  assert.equal(a.storage.size, 0);
  const second = await open();
  assert.notEqual(second.address, a.address);
  assert.equal((await inspect(second.rt)).path, custom);
  assert.deepEqual((await agentPreferences(session)).harnessPrefixes, {
    codex: "QA",
  });
  const renamed = await changeHarnessPrefix(session, "codex", "QA updated");
  assert.equal(renamed.agents[0].prefix, "QA updated");
  assert.deepEqual(
    (await getAgentComposerOptions(session)).selected,
    selection,
  );
  const next = await sendAgentPrompt(session, {
    ...args,
    remoteThreadId: first.threadId,
    parentThreadId: original.answerId,
    prompt: "reply at X",
  });
  const reply = await ended(second.rt, next.runId);
  assert.equal(next.threadId, first.threadId);
  assert.equal(reply.parentThreadId, original.answerId);
  const events = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(events.filter((e) => e.method === "turn/start").length, 2);
  // No proof survived the offline gateway change. Keep the owner prompt,
  // not an unchecked native history. A confirmed session can resume again.
  assert.equal(events.filter((e) => e.method === "thread/start").length, 2);
  assert.equal(events.filter((e) => e.method === "thread/resume").length, 0);
  const injected = events.filter((e) => e.method === "thread/inject_items");
  assert.equal(injected.length, 1);
  assert.deepEqual(
    injected[0].params.items.map((item) => item.role),
    ["user"],
  );
  assert.equal(
    injected[0].params.items[0].content[0].text.split("\n").at(-1),
    args.prompt,
  );
  const snapshots = [];
  second.rt.agents.cache = new ConversationCache(
    second.rt.projects.dir,
    "owner",
    async (name, input) => {
      if (name === "me.get") return session;
      if (name !== "context.assemble") throw Error(name);
      snapshots.push(input);
      const asOf = new Date().toISOString();
      return {
        context: "",
        asOf,
        cursor: { sequence: 1, asOf, receipt: "registration" },
        composition: {
          mode: input.cursor ? "delta" : "full",
          characters: 0,
          eventCount: 0,
          threadIds: [],
          omitted: [],
          coveredUntil: null,
        },
      };
    },
    "workspace",
  );
  for (const prompt of ["Reconnect", "Continue the verified session"]) {
    const run = await second.rt.command("local.agent.reply", {
      threadId: first.threadId,
      prompt,
    });
    await ended(second.rt, run.runId);
  }
  assert.equal(snapshots[0].cursor, undefined);
  assert.equal(snapshots[1].cursor.receipt, "registration");
  const verified = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.equal(verified.filter((e) => e.method === "thread/resume").length, 1);
  assert.equal(verified.filter((e) => e.method === "turn/start").length, 4);
  for (const [who, origin] of [
    [session, "https://other.example.test"],
    [{ ...session, member: { id: "other" } }, undefined],
    [{ ...session, workspace: { id: "other" } }, undefined],
  ]) {
    const other = await open(who, origin);
    assert.equal(
      (await inspect(other.rt, who)).path,
      env.WORK_SYSTEM_CODEX_PATH,
    );
    const key = JSON.stringify([
      "work-system",
      "local-agents",
      other.address,
      who.workspace.id,
      who.member.id,
    ]);
    other.storage.set(key, JSON.stringify([agent])); // Mismatched native connection, even with a copied browser entry.
    assert.deepEqual(await agentPreferences(who), {
      agents: [],
      selected: null,
    });
    await assert.rejects(changeRegistration(who, "add", agent), {
      code: "invalid_connection",
    });
  }
  const old = { workspace: { id: "legacy" }, member: session.member };
  const legacy = await open(old),
    item = { ...agent, connectionId: legacy.rt.agents.connection("codex") },
    chosen = { ...selection, connectionId: item.connectionId };
  const k = JSON.stringify([
    "work-system",
    "local-agents",
    legacy.address,
    old.workspace.id,
    old.member.id,
  ]);
  legacy.storage.set(k, JSON.stringify([item]));
  legacy.storage.set(k + ".selection", JSON.stringify(chosen));
  assert.deepEqual(await agentPreferences(old), {
    agents: [item],
    selected: chosen,
  });
  await changeRegistration(old, "remove", item);
  assert.deepEqual(await agentPreferences(old), { agents: [], selected: null });
  await open(old);
  assert.deepEqual(await agentPreferences(old), { agents: [], selected: null });
  await open(session);
  // The device keeps the date it first registered the agent.
  const restored = await agentPreferences(session);
  const addedAt = restored.agents[0]?.addedAt;
  assert.match(addedAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(restored, {
    agents: [{ ...agent, prefix: "QA updated", addedAt }],
    selected: selection,
    harnessPrefixes: { codex: "QA updated" },
  });
});
