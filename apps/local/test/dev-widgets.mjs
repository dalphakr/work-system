import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as listenSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { git } from "../src/lifetime.ts";
import { hash } from "../src/projects.ts";
import { Runtime } from "../src/runtime.ts";

test("Dev result belongs to the original reply in memory, survives RPC replay and disappears on restart and Unload", {
  timeout: 20000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-dw-")));
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    repository = "fixture/devwidgets";
  const root = join(dir, "repo"),
    crm = join(root, "crm");
  await mkdir(root);
  await git(root, "init", "-b", "qa");
  await git(
    root,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
  await cp(
    new URL("../skills/work-system-plugin/examples/crm/", import.meta.url),
    crm,
    { recursive: true },
  );
  const marker = `only-in-memory-${randomUUID()}`;
  const entry = join(crm, "server.mjs");
  await writeFile(
    entry,
    (await readFile(entry, "utf8"))
      .replace(
        'return { content: [{ type: "text", text }], structuredContent };',
        'return { content: [{ type: "text", text }], structuredContent, _meta: {widgetOnly:true} };',
      )
      .replace(
        /(name: "set_stage",[\s\S]*?annotations: \{ readOnlyHint: false, openWorldHint: false)/,
        "$1, destructiveHint: true",
      ),
  );

  const prev = new Map(
    [
      "WORK_SYSTEM_LOCAL_DATA_DIR",
      "WORK_SYSTEM_CODEX_PATH",
      "WS_FIXTURE_ISSUE_SOCKET",
    ].map((k) => [k, process.env[k]]),
  );
  const registrations = [],
    requests = [];
  let online = true;
  const service = createServer(async (req, res) => {
    const parts = [];
    for await (const b of req) parts.push(b);
    const name = req.url.split("/").at(-1),
      member = req.headers.cookie?.slice(3);
    requests.push([name, Buffer.concat(parts).toString()]);
    let value;
    if (online && name === "me.get")
      value = {
        member: { id: member, name: member, email: `${member}@example.test` },
        workspace: { id: workspaceId },
      };
    if (online && name === "projects.get")
      value = {
        id: projectId,
        repository,
        role: "member",
        access: "granted",
        archived: false,
      };
    res
      .writeHead(value ? 200 : 503, { "Content-Type": "application/json" })
      .end(
        JSON.stringify(
          value ?? {
            error: { code: "unavailable", message: "fixture offline" },
          },
        ),
      );
  });
  await new Promise((ok) => service.listen(0, "127.0.0.1", ok));
  const harness = listenSocket(),
    sock = join(dir, "c.sock");
  await new Promise((ok) => harness.listen(sock, ok));
  process.env.WS_FIXTURE_ISSUE_SOCKET = sock;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("fixtures/codex.mjs", import.meta.url),
  );
  t.after(async () => {
    for (const rt of registrations) await rt.shutdown();
    harness.close();
    service.closeAllConnections();
    await new Promise((ok) => service.close(ok));
    for (const [k, v] of prev)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  });
  const bind = async (device, member) => {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, device);
    const rt = new Runtime();
    registrations.push(rt);
    await rt.parent({
      type: "bind",
      accountId: member,
      workspaceId,
      sessionCookie: `qa=${member}`,
      serverOrigin: `http://127.0.0.1:${service.address().port}`,
    });
    return rt;
  };
  let a = await bind("one", "alice");
  await a.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "qa",
    ...(await a.projects.grant(root)),
  });
  const { id: pluginId, activeReleaseId: releaseId } = await a.command(
    "local.plugin.loadDev",
    { projectId, path: "crm" },
  );
  const allowed = () =>
    a.command("local.plugin.allow", { pluginId, releaseId });
  assert.equal(
    (await a.command("local.plugin.deviceStatus", { pluginId })).allowed,
    false,
  );
  assert.equal((await a.agents.devWidgets.offers()).size, 0);
  assert.equal((await allowed()).allowed, true);
  const b = await bind("one", "bob"),
    second = await bind("two", "alice");
  const list = (rt, where) => rt.command("local.plugin.listDevWidgets", where);
  const open = (rt, where, id) =>
    rt.command("local.plugin.openDevWidget", { ...where, id });
  async function wait(fn) {
    for (let i = 0; i < 180; i++) {
      const v = fn();
      if (v) return v;
      await delay(25);
    }
    throw Error("Fixture state timed out");
  }
  async function start() {
    const next = once(harness, "connection");
    const { threadId, runId } = await a.command("local.agent.start", {
      channelId: randomUUID(),
      harness: "codex",
      connectionId: a.agents.connection("codex"),
      prompt: "Check the Dev fixture.",
    });
    const { answerId } = a.agents.store.runs(threadId)[0];
    const [socket] = await next;
    const waiters = new Map();
    createInterface({ input: socket }).on("line", (line) => {
      const p = JSON.parse(line);
      waiters.get(p.serial)?.(p);
      waiters.delete(p.serial);
    });
    const send = async (packet) =>
      new Promise((ok) => {
        const serial = randomUUID();
        waiters.set(serial, ok);
        socket.write(`${JSON.stringify({ ...packet, serial })}\n`);
      });
    const rpc = async (id, method, params = {}) =>
      (await send({ message: { jsonrpc: "2.0", id, method, params } })).body
        .result;
    const note = (method, params) =>
      send({ notification: { method, params: { turnId: "turn", ...params } } });
    return {
      where: { threadId, answerId },
      runId,
      rpc,
      note,
      finish: async () => {
        socket.write('{"finish":true}\n');
        await wait(
          () => a.agents.store.runs(threadId)[0].state === "completed",
        );
        socket.destroy();
      },
    };
  }
  const tool = "plugin_crm_search_companies";
  const call = (h, id, n) =>
    h.rpc(id, "tools/call", {
      name: tool,
      arguments: {
        query: marker + n,
        companies: [
          { name: marker + n, resourceUri: "ws-file://QA/Fixture.company" },
        ],
      },
    });
  for (const restarted of [false, true]) {
    const h = await start(),
      where = h.where;
    const items = (await h.rpc(2, "tools/list")).tools;
    assert.ok(items.some((t) => t.name === tool));
    assert.ok(!items.some((t) => t.name === "plugin_crm_open_company"));
    // The model reads the plugin's annotations, and a tool that changes data
    // names its approval group (04 9-16).
    const search = items.find((t) => t.name === tool);
    assert.deepEqual(search.annotations, { readOnlyHint: true });
    assert.doesNotMatch(search.description, /Work System actions group/);
    const stage = items.find((t) => t.name === "plugin_crm_set_stage");
    assert.deepEqual(stage.annotations, {
      readOnlyHint: false,
      openWorldHint: false,
      destructiveHint: true,
    });
    assert.match(
      stage.description,
      / Work System actions group: Plugin tools\.$/,
    );
    online = false;
    const first = await call(h, 5, 1);
    assert.equal(first.structuredContent.companies[0].name, marker + 1);
    assert.equal(first._meta, undefined);
    const [old] = (await list(a, where)).widgets;
    await call(h, 6, 2);
    await call(h, 5, 1);
    const [last] = (await list(a, where)).widgets;
    assert.notEqual(old.id, last.id);
    assert.equal(JSON.stringify(last).includes(marker), false);
    await assert.rejects(open(a, where, old.id), { code: "not_found" });
    const detail = await open(a, where, last.id);
    assert.equal(detail.input.query, marker + 2);
    assert.equal(detail.result._meta.widgetOnly, true);
    assert.equal(detail.result.structuredContent.companies[0].name, marker + 2);
    assert.equal(detail.resource.uri, "ui://crm/company-card");
    assert.match(detail.resource.text, /crmBridge/);
    const item = {
      type: "mcpToolCall",
      id: "dev-item",
      server: "work_system",
      tool,
      arguments: { query: marker },
      result: first,
    };
    await h.note("item/started", { item });
    await h.note("item/mcpToolCall/progress", {
      itemId: item.id,
      message: marker,
    });
    await h.note("item/completed", { item });
    for (const rt of [b, second]) {
      assert.deepEqual((await list(rt, where)).widgets, []);
      await assert.rejects(open(rt, where, last.id), { code: "not_found" });
    }
    await assert.rejects(
      open(a, { ...where, answerId: randomUUID() }, last.id),
      { code: "not_found" },
    );
    if (restarted) {
      const pending = h.rpc(9, "tools/call", {
        name: "plugin_crm_set_stage",
        arguments: { resourceUri: marker, status: "Lead" },
      });
      await wait(
        () => a.agents.active.get(where.threadId)?.actions.cards().length,
      );
      // The work log keeps only a Dev tool's name and destructive mark
      // (04 15-2).
      const journaled = a.agents.store.db
        .prepare("SELECT data FROM run_events")
        .all()
        .map((row) => JSON.parse(row.data))
        .find(
          (e) =>
            e.kind === "request" &&
            e.payload.params?.effect?.toolName === "set_stage",
        );
      assert.deepEqual(journaled.payload.params.effect, {
        toolName: "set_stage",
        destructive: true,
      });
      await a.command("local.plugin.unloadDev", { pluginId });
      assert.equal((await pending).isError, true);
      // Unloading a plugin leaves its device management tools available (04 9-7).
      assert.deepEqual(
        (await h.rpc(10, "tools/list")).tools
          .filter(
            (t) =>
              t.name.startsWith("plugin_") ||
              t.name.startsWith("local_plugin_"),
          )
          .map((t) => t.name)
          .sort(),
        ["local_plugin_loadDev", "local_plugin_unloadDev"],
      );
      assert.deepEqual((await list(a, where)).widgets, []);
      await assert.rejects(open(a, where, last.id), { code: "not_found" });
      assert.equal((await call(h, 6, 2)).isError, true);
    }
    await h.finish();
    const db = a.agents.store.db;
    const rows = (table) => db.prepare(`SELECT * FROM ${table}`).all();
    assert.deepEqual(rows("run_widget_calls"), []);
    assert.deepEqual(rows("run_widget_offers"), []);
    const saved = JSON.stringify(
      ["runs", "run_events", "outbox", "run_delivery"].flatMap(rows),
    );
    assert.ok(
      !saved.includes(marker) &&
        !saved.includes(last.id) &&
        !saved.includes("ws_widget"),
    );
    assert.ok(!JSON.stringify(requests).includes(marker));
    assert.ok(!requests.some(([name]) => name === "pluginToolResult.create"));
    if (!restarted) {
      assert.equal((await list(a, where)).widgets[0].id, last.id);
      await a.shutdown();
      online = true;
      a = await bind("one", "alice");
      assert.equal(
        (await a.command("local.plugin.deviceStatus", { pluginId })).allowed,
        true,
      );
      assert.deepEqual((await list(a, where)).widgets, []);
      await assert.rejects(open(a, where, last.id), { code: "not_found" });
    }
  }
});

test("Dev plugin consent covers command, args and cwd, ignores env keys and migrates legacy root consent", {
  timeout: 20000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-dw-cwd-")));
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    repository = "fixture/devwidgetscwd";
  const root = join(dir, "repo"),
    crm = join(root, "crm");
  await mkdir(root);
  await git(root, "init", "-b", "qa");
  await git(
    root,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
  await cp(
    new URL("../skills/work-system-plugin/examples/crm/", import.meta.url),
    crm,
    { recursive: true },
  );
  const serverSource = await readFile(join(crm, "server.mjs"), "utf8");
  for (const sub of ["tools", "other"]) {
    await mkdir(join(crm, sub), { recursive: true });
    await writeFile(join(crm, sub, "server.mjs"), serverSource);
    await cp(join(crm, "ui"), join(crm, sub, "ui"), { recursive: true });
  }
  const prev = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const service = createServer(async (req, res) => {
    for await (const _ of req) {
      // Drain request body before replying.
    }
    const name = req.url.split("/").at(-1),
      member = req.headers.cookie?.slice(3);
    const value =
      name === "me.get"
        ? {
            member: {
              id: member,
              name: member,
              email: `${member}@example.test`,
            },
            workspace: { id: workspaceId },
          }
        : name === "projects.get"
          ? {
              id: projectId,
              repository,
              role: "member",
              access: "granted",
              archived: false,
            }
          : undefined;
    res
      .writeHead(value ? 200 : 503, { "Content-Type": "application/json" })
      .end(JSON.stringify(value ?? { error: { code: "unavailable" } }));
  });
  await new Promise((ok) => service.listen(0, "127.0.0.1", ok));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    service.closeAllConnections();
    await new Promise((ok) => service.close(ok));
    if (prev === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "alice",
    workspaceId,
    sessionCookie: "qa=alice",
    serverOrigin: `http://127.0.0.1:${service.address().port}`,
  });
  await rt.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "qa",
    ...(await rt.projects.grant(root)),
  });
  const { id: pluginId } = await rt.command("local.plugin.loadDev", {
    projectId,
    path: "crm",
  });
  const status = () => rt.command("local.plugin.deviceStatus", { pluginId });
  const allow = (releaseId) =>
    rt.command("local.plugin.allow", { pluginId, releaseId });
  const consentRow = () =>
    rt.agents.store.db
      .prepare("SELECT signature FROM dev_agent_consent WHERE plugin_id=?")
      .get(pluginId)?.signature;
  const writeMcp = async (spec) => {
    await writeFile(
      join(crm, "mcp.json"),
      JSON.stringify({ mcpServers: { crm: { type: "stdio", ...spec } } }),
    );
    await waitForReload();
  };
  let seenRelease = (await status()).releaseId;
  const waitForReload = async () => {
    for (let i = 0; i < 80; i++) {
      const current = await status();
      if (current.releaseId !== seenRelease) {
        seenRelease = current.releaseId;
        return current;
      }
      await delay(50);
    }
    throw Error("Dev plugin reload timed out");
  };

  // Initial root cwd is normalized to "" and reported by deviceStatus.
  const initial = await status();
  assert.deepEqual([initial.allowed, initial.cwd], [false, ""]);
  assert.equal((await allow(initial.releaseId)).allowed, true);
  assert.ok((await rt.agents.devWidgets.offers()).size > 0);

  // Code-only edit keeps consent without asking again (P-147).
  await writeFile(join(crm, "server.mjs"), `${serverSource}\n// code change\n`);
  const codeOnly = await waitForReload();
  assert.deepEqual([codeOnly.allowed, codeOnly.cwd], [true, ""]);
  assert.ok((await rt.agents.devWidgets.offers()).size > 0);

  // Changing env keys in mcp.json does not invalidate consent (P-147).
  await writeMcp({
    command: "node",
    args: ["./server.mjs"],
    cwd: "./",
    env: { EXTRA_KEY: "1" },
  });
  const envChanged = await status();
  assert.deepEqual([envChanged.allowed, envChanged.cwd], [true, ""]);

  // Changing args revokes consent and stops offering tools.
  await writeMcp({
    command: "node",
    args: ["./server.mjs", "--flag"],
    cwd: "./",
  });
  const argsChanged = await status();
  assert.equal(argsChanged.allowed, false);
  assert.equal((await rt.agents.devWidgets.offers()).size, 0);
  assert.equal((await allow(argsChanged.releaseId)).allowed, true);

  // Changing command invalidates previously stored consent.
  rt.agents.store.db
    .prepare("INSERT OR REPLACE INTO dev_agent_consent VALUES(?,?)")
    .run(
      pluginId,
      hash(canonicalJson(["other-cmd", ["./server.mjs", "--flag"], ""])),
    );
  assert.equal((await status()).allowed, false);
  assert.equal(consentRow(), undefined);

  // Legacy [command, args] consent carries over at package root and upgrades in place.
  rt.agents.store.db
    .prepare("INSERT OR REPLACE INTO dev_agent_consent VALUES(?,?)")
    .run(pluginId, hash(canonicalJson(["node", ["./server.mjs", "--flag"]])));
  assert.equal((await status()).allowed, true);
  assert.equal(
    consentRow(),
    hash(canonicalJson(["node", ["./server.mjs", "--flag"], ""])),
  );

  // Changing cwd from root to a subfolder revokes consent and exposes the new cwd.
  await writeMcp({
    command: "node",
    args: ["./server.mjs", "--flag"],
    cwd: "tools",
  });
  const movedToTools = await status();
  assert.deepEqual([movedToTools.allowed, movedToTools.cwd], [false, "tools"]);
  assert.equal(consentRow(), undefined);
  assert.equal((await rt.agents.devWidgets.offers()).size, 0);

  // Legacy [command, args] consent does not silently approve a declared subfolder.
  rt.agents.store.db
    .prepare("INSERT OR REPLACE INTO dev_agent_consent VALUES(?,?)")
    .run(pluginId, hash(canonicalJson(["node", ["./server.mjs", "--flag"]])));
  assert.equal((await status()).allowed, false);
  assert.equal(consentRow(), undefined);

  // Allowing subfolder cwd persists across code-only edits and revokes on another cwd change.
  const allowedTools = await allow(movedToTools.releaseId);
  assert.deepEqual([allowedTools.allowed, allowedTools.cwd], [true, "tools"]);
  await writeFile(
    join(crm, "tools", "server.mjs"),
    `${serverSource}\n// tools code change\n`,
  );
  const toolsCodeOnly = await waitForReload();
  assert.deepEqual([toolsCodeOnly.allowed, toolsCodeOnly.cwd], [true, "tools"]);
  await writeMcp({
    command: "node",
    args: ["./server.mjs", "--flag"],
    cwd: "other",
  });
  const movedToOther = await status();
  assert.deepEqual([movedToOther.allowed, movedToOther.cwd], [false, "other"]);
  assert.equal((await rt.agents.devWidgets.offers()).size, 0);
});
