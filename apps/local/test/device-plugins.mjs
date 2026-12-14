import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { entrypoints } from "@work-system/plugin-runtime";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import { observedGlobalStatus } from "@work-system/protocol/plugins";
import { changes } from "../src/file-operations.ts";
import { listen } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { hash } from "../src/projects.ts";
import { Runtime } from "../src/runtime.ts";

test("Allow binds the displayed command to one registration and device before any plugin process starts", {
  timeout: 30000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws installed device "));
  const program = await readFile(
    new URL("./fixtures/device-plugin.mjs", import.meta.url),
  );
  const pluginId = randomUUID(),
    work = randomUUID(),
    otherWork = randomUUID(),
    owner = randomUUID(),
    peer = randomUUID();
  let offline = false;
  let legacyCatalog = false;
  let settings = { runOn: "device" };
  let releaseId = randomUUID(),
    args = ["server.mjs"],
    command = "node",
    cwd = ".",
    envSpec = { PERSONAL: "" },
    codeNote = "",
    enabled = true,
    missingEnv = [];
  const reports = new Map(),
    views = new Map(),
    runtimes = new Set(),
    accounts = new Map();
  const requests = [];
  const http = createServer(async (req, res) => {
    const json = (status, value) =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(value));
    if (offline)
      return json(503, {
        error: { code: "unavailable", message: "Fixture offline." },
      });
    const who = accounts.get(req.headers.cookie);
    const deny = () =>
      json(403, {
        error: { code: "forbidden", message: "Fixture permission denied." },
      });
    if (!who) return deny();
    const name = req.url.split("/").at(-1);
    if (req.method === "GET") {
      const key = req.headers["x-work-system-device-key"];
      if (
        !enabled ||
        name !== releaseId ||
        !key ||
        createHash("sha256").update(key).digest("hex") !==
          req.headers["x-work-system-device-id"]
      )
        return deny();
      const files = [
        [
          "plugin.json",
          JSON.stringify({
            name: "device-tools",
            version: "1",
            extensions: { "work-system": settings },
          }),
        ],
        [
          "mcp.json",
          JSON.stringify({
            mcpServers: {
              fixture: { command, args, cwd, env: envSpec },
            },
          }),
        ],
        ["server.mjs", Buffer.concat([program, Buffer.from(codeNote)])],
        ["tools/server.mjs", Buffer.concat([program, Buffer.from(codeNote)])],
        ["other/server.mjs", Buffer.concat([program, Buffer.from(codeNote)])],
      ].map(([path, v]) => ({ path, data: Buffer.from(v).toString("base64") }));
      return json(200, { files });
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const p = JSON.parse(Buffer.concat(chunks));
    requests.push(name);
    const member = {
      id: who.member,
      name: "Fixture user",
      email: "fixture@example.test",
    };
    if (name === "me.get")
      return json(200, {
        workspace: { id: who.workspace, name: "Space" },
        member,
      });
    const credential =
      p.deviceId &&
      createHash("sha256").update(p.deviceKey).digest("hex") === p.deviceId;
    const binding = JSON.stringify([
      who.workspace,
      who.member,
      p.deviceId,
      pluginId,
      releaseId,
    ]);
    if (name === "plugin.getDeviceRuntime") {
      if (!credential || !enabled || p.pluginId !== pluginId) return deny();
      return json(200, {
        pluginId,
        pluginName: "device-tools",
        releaseId,
        source: "fixture/repo",
        addedBy: "Owner",
        downloadUrl: `/package/${releaseId}`,
        env: missingEnv.length ? {} : { PERSONAL: "fixture-value" },
        missingEnv,
        globalStatus: reports.has(binding)
          ? observedGlobalStatus(entrypoints(reports.get(binding)))
          : "unverified",
      });
    }
    if (name === "plugin.reportDeviceCatalog") {
      if (
        !credential ||
        !enabled ||
        p.releaseId !== releaseId ||
        p.pluginId !== pluginId
      )
        return deny();
      reports.set(binding, p.tools);
      return json(200, { ok: true });
    }
    if (name === "plugin.getToolCatalog") {
      if (!credential) return deny();
      if (legacyCatalog && Object.hasOwn(p, "annotations"))
        return json(400, {
          error: { code: "invalid_input", message: "Unrecognized key." },
        });
      return json(200, {
        toolCatalogId: randomUUID(),
        tools: !enabled
          ? []
          : (reports.get(binding) ?? [])
              .filter((v) => v._meta.ui.visibility.includes("model"))
              .map((v) => ({
                pluginId,
                releaseId,
                pluginName: "device-tools",
                runOn: "device",
                resource: null,
                toolName: v.name,
                inputSchema: v.inputSchema,
              })),
      });
    }
    if (name === "plugin.bindDeviceView") {
      if (
        !credential ||
        !reports.has(binding) ||
        p.pluginId !== pluginId ||
        p.releaseId !== releaseId ||
        p.entrypoint !== "global"
      )
        return deny();
      assert.equal("fileTypes" in p, false);
      const viewId = randomUUID();
      views.set(viewId, who);
      return json(200, {
        viewId,
        hostContext: {
          workspace: { id: who.workspace, name: "Space" },
          member,
          path: "/",
        },
      });
    }
    if (name === "plugin.viewStatus") {
      if (!enabled || views.get(p.viewId) !== who) return deny();
      return json(200, {
        state: "active",
        writable: false,
        canComment: false,
        attachment: false,
      });
    }
    if (name === "plugin.closeView") {
      if (views.get(p.viewId) !== who) return deny();
      views.delete(p.viewId);
      return json(200, { ok: true });
    }
    return json(404, {
      error: {
        code: "unknown_command",
        message: "Fixture command unavailable.",
      },
    });
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${http.address().port}`;
  const prev = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  t.after(async () => {
    for (const r of runtimes) await r.shutdown();
    await new Promise((resolve) => http.close(resolve));
    if (prev === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  });
  const vault = new Map();
  const device = async (name, member, workspace = work) => {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, name);
    const r = new Runtime(undefined, async (op, id, v) => {
        if (op === "save") vault.set(id, v);
        return vault.get(id) ?? null;
      }),
      cookie = `fixture=${randomUUID()}`;
    accounts.set(cookie, { workspace, member });
    await r.parent({
      type: "bind",
      accountId: member,
      workspaceId: workspace,
      serverOrigin: origin,
      sessionCookie: cookie,
    });
    runtimes.add(r);
    return r;
  };
  let a = await device("A", owner);
  const other = await device("B", owner),
    otherMember = await device("A", peer),
    otherRegistration = await device("A", owner, otherWork);
  const status = (r) => r.command("local.plugin.deviceStatus", { pluginId });
  const allow = (r, release) =>
    r.command("local.plugin.allow", { pluginId, releaseId: release });
  const starts = async (r) =>
    await readFile(
      join(
        r.projects.dir,
        "device-plugin-runtime",
        "data",
        pluginId,
        "started",
      ),
      "utf8",
    ).then(
      (s) => s.trim().split("\n").length,
      (e) => {
        if (e.code === "ENOENT") return 0;
        throw e;
      },
    );
  const offer = (r) => r.agents.toolOffer();
  const open = (r, id) =>
    r.command("local.plugin.open", {
      pluginId,
      releaseId: id,
      entrypoint: "global",
    });
  const state = await status(a);
  assert.equal(state.allowed, false);
  assert.equal(state.globalStatus, "unverified");
  assert.deepEqual([state.command, state.args], ["node", ["server.mjs"]]);
  assert.ok(!JSON.stringify(state).includes("fixture-value"));
  assert.deepEqual((await offer(a)).tools, []);
  await assert.rejects(open(a, releaseId), { code: "consent_required" });
  assert.equal(await starts(a), 0);
  assert.equal(reports.size, 0);
  const granted = await Promise.all([allow(a, releaseId), allow(a, releaseId)]);
  assert.ok(granted.every((value) => value.globalStatus === "present"));
  assert.equal(await starts(a), 1);
  assert.equal(reports.size, 1);
  for (const r of [other, otherMember, otherRegistration]) {
    assert.equal((await status(r)).allowed, false);
    assert.deepEqual((await offer(r)).tools, []);
    assert.equal(await starts(r), 0);
  }
  const snapshot = await offer(a);
  assert.deepEqual(
    snapshot.tools.map((v) => v.toolName),
    ["peek", "change"],
  );
  // A server from before tool annotations rejects the flag. The runtime asks
  // again without it and keeps offering the same tools.
  legacyCatalog = true;
  const asked = requests.length;
  assert.deepEqual(
    (await offer(a)).tools.map((v) => v.toolName),
    ["peek", "change"],
  );
  assert.deepEqual(
    requests.slice(asked).filter((v) => v === "plugin.getToolCatalog"),
    ["plugin.getToolCatalog", "plugin.getToolCatalog"],
  );
  legacyCatalog = false;
  const project = join(dir, "project folder");
  const outside = join(dir, "outside");
  await mkdir(join(project, "거래처", "한빛.company"), { recursive: true });
  await mkdir(outside);
  await symlink(outside, join(project, "escape"));
  await promisify(execFile)("git", ["init", "-q"], { cwd: project });
  const thread = {
    id: randomUUID(),
    channelId: "channel",
    connectionId: "fixture-agent",
    harness: "codex",
    sessionId: "fixture",
    projectId: randomUUID(),
    cwd: project,
  };
  const run = a.agents.store.newRun(
    thread,
    "fixture",
    true,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    "Codex Fixture",
  );
  a.agents.store.delivery.widgets.freeze(run.id, thread.connectionId, snapshot);
  let onCard;
  const actions = new IssueActions(
    a.agents.store,
    thread,
    run,
    a.agents.actionAccess,
    () => onCard?.(),
  );
  t.after(() => actions.close());
  assert.deepEqual(
    actions.pluginTools().map((t) => t.name),
    ["plugin_device_tools_peek", "plugin_device_tools_change"],
  );
  const peek = await actions.callPlugin(1, "plugin_device_tools_peek", {});
  assert.deepEqual(peek.structuredContent.caller, {
    id: owner,
    name: "Fixture user",
    email: "fixture@example.test",
    // The plugin sees the Agent's post name (04 1-6, 15-6).
    agent: "Codex Fixture",
  });
  const { callId, ...context } = peek.structuredContent.run;
  assert.deepEqual(context, {
    projectId: thread.projectId,
    cwd: thread.cwd,
  });
  assert.match(callId, /^[0-9a-f-]{36}$/);
  assert.ok(!peek._meta && peek.structuredContent.hasValue);
  // The sandboxed plugin cannot touch the project. The host writes for it inside the
  // run's working folder, and only while the tool call is in flight.
  const activity = "거래처/한빛.company/activity.jsonl";
  const line = '{"note":"Called Han Lee."}\n';
  const attempts = [
    [{ append: activity, text: line }, "written"],
    [
      { append: activity, text: line, previousCall: true },
      "Project files can be written only during the tool call.",
    ],
    [
      { append: "escape/log.jsonl", text: line },
      "This folder is not in the project.",
    ],
    [
      { append: "../outside/log.jsonl", text: line },
      "Enter a project file path.",
    ],
    [
      { append: "missing/log.jsonl", text: line },
      "This folder is not in the project.",
    ],
  ];
  for (const [index, [input, host]] of attempts.entries()) {
    const result = await actions.callPlugin(
      10 + index,
      "plugin_device_tools_peek",
      input,
    );
    assert.deepEqual(
      [result.structuredContent.direct, result.structuredContent.host],
      ["EPERM", host],
    );
  }
  assert.equal(await readFile(join(project, activity), "utf8"), line);
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(
    (await changes(project))
      .map((change) => [change.path, change.status])
      .sort(),
    [
      ["escape", "added"],
      [activity, "added"],
    ].sort(),
  );
  const wait = new Promise((resolve) => {
    onCard = resolve;
  });
  const change = actions.callPlugin(2, "plugin_device_tools_change", {
    text: "example",
  });
  await wait;
  const [card] = actions.cards();
  assert.equal(card.params.effect.toolName, "change");
  await actions.respond({
    runId: run.id,
    requestId: card.requestId,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  const first = await change;
  assert.equal(first.structuredContent.count, 2 + attempts.length);
  assert.deepEqual(
    await actions.callPlugin(2, "plugin_device_tools_change", {
      text: "example",
    }),
    first,
  );
  assert.ok(
    !requests.includes("plugin.callRunTool") &&
      !requests.includes("agentRun.approveAction"),
  );
  const view = await open(a, releaseId);
  assert.equal(view.hostViewId, view.viewId);
  assert.match(view.resource.text, /Device panel/);
  assert.equal(view.hostContext.member.id, owner);
  await assert.rejects(
    other.command("local.plugin.readResource", {
      viewId: view.viewId,
      uri: "ui://fixture/panel",
    }),
    { code: "forbidden" },
  );
  assert.equal(
    (
      await a.command("local.plugin.callTool", {
        viewId: view.viewId,
        name: "panel",
        arguments: {},
      })
    ).structuredContent.caller.id,
    owner,
  );
  await assert.rejects(
    a.command("local.plugin.callTool", {
      viewId: view.viewId,
      name: "change",
      arguments: {},
    }),
    { code: "forbidden" },
  );
  await a.command("local.plugin.closeView", { viewId: view.viewId });
  await assert.rejects(
    a.command("local.plugin.readResource", {
      viewId: view.viewId,
      uri: "ui://fixture/panel",
    }),
    { code: "forbidden" },
  );
  assert.equal(views.has(view.viewId), false);
  const oldWait = new Promise((resolve) => {
    onCard = resolve;
  });
  const staleWrite = actions.callPlugin(3, "plugin_device_tools_change", {
    text: "pending",
  });
  const rejected = assert.rejects(staleWrite, { code: "release_changed" });
  await oldWait;
  const [staleCard] = actions.cards();
  const initial = releaseId;
  releaseId = randomUUID();
  await assert.rejects(
    actions.respond({
      runId: run.id,
      requestId: staleCard.requestId,
      responseId: randomUUID(),
      result: { decision: "allow" },
    }),
    { code: "release_changed" },
  );
  await rejected;
  assert.equal((await status(a)).allowed, true);
  assert.equal((await offer(a)).tools[0].releaseId, releaseId);
  await assert.rejects(actions.callPlugin(1, "plugin_device_tools_peek", {}), {
    code: "release_changed",
  });
  const before = await starts(a);
  args = ["server.mjs", "new-arg"];
  releaseId = randomUUID();
  assert.deepEqual((await offer(a)).tools, []);
  assert.equal(await starts(a), before);
  await assert.rejects(allow(a, initial), { code: "release_changed" });
  missingEnv = ["PERSONAL"];
  const pending = await allow(a, releaseId);
  assert.deepEqual(pending.missingEnv, ["PERSONAL"]);
  assert.equal(await starts(a), before);
  await assert.rejects(open(a, releaseId), { code: "setup_required" });
  missingEnv = [];
  assert.equal((await offer(a)).tools.length, 2);
  assert.equal(await starts(a), before + 1);
  actions.close();
  await a.shutdown();
  runtimes.delete(a);
  a = await device("A", owner);
  assert.equal((await status(a)).allowed, true);
  assert.equal((await offer(a)).tools.length, 2);
  assert.equal(await starts(a), before + 1);
  offline = true;
  const remembered = await offer(a);
  assert.deepEqual(
    remembered.tools.map((t) => t.toolName),
    ["peek", "change"],
  );
  assert.ok(
    !a.agents.store.db
      .prepare("SELECT data FROM device_plugin_offline")
      .get()
      .data.includes("fixture-value"),
  );
  const again = a.agents.store.newRun(thread, "offline", true);
  a.agents.store.delivery.widgets.freeze(
    again.id,
    thread.connectionId,
    remembered,
  );
  const localActions = new IssueActions(
    a.agents.store,
    thread,
    again,
    a.agents.actionAccess,
    () => {},
  );
  const local = await localActions.callPlugin(
    1,
    "plugin_device_tools_peek",
    {},
  );
  assert.equal(local.structuredContent.hasValue, true);
  localActions.close();
  offline = false;
  command = "different-command";
  releaseId = randomUUID();
  assert.equal((await status(a)).allowed, false);
  assert.deepEqual((await offer(a)).tools, []);
  assert.equal(await starts(a), before + 2);
  const consentRow = () =>
    a.agents.store.db
      .prepare("SELECT signature FROM device_plugin_consent WHERE plugin_id=?")
      .get(pluginId)?.signature;
  const legacyConsent = () =>
    a.agents.store.db
      .prepare("INSERT OR REPLACE INTO device_plugin_consent VALUES(?,?)")
      .run(pluginId, hash(canonicalJson([command, args])));
  command = "node";
  releaseId = randomUUID();
  legacyConsent();
  assert.equal((await status(a)).allowed, true);
  assert.equal(consentRow(), hash(canonicalJson([command, args, ""])));
  cwd = "tools";
  releaseId = randomUUID();
  const moved = await status(a);
  assert.deepEqual([moved.allowed, moved.cwd], [false, "tools"]);
  assert.equal(consentRow(), undefined);
  legacyConsent();
  assert.equal((await status(a)).allowed, false);
  assert.deepEqual(
    [(await allow(a, releaseId)).allowed, (await status(a)).cwd, consentRow()],
    [true, "tools", hash(canonicalJson([command, args, "tools"]))],
  );
  codeNote = "\n// code-only update in tools\n";
  envSpec = { PERSONAL: "", EXTRA: "1" };
  releaseId = randomUUID();
  assert.deepEqual(
    [(await status(a)).allowed, (await status(a)).cwd],
    [true, "tools"],
  );
  cwd = "other";
  releaseId = randomUUID();
  const movedAgain = await status(a);
  assert.deepEqual([movedAgain.allowed, movedAgain.cwd], [false, "other"]);
  assert.equal(consentRow(), undefined);
  cwd = ".";
  envSpec = { PERSONAL: "" };
  codeNote = "";
  enabled = false;
  await assert.rejects(status(a), { code: "forbidden" });
  offline = true;
  assert.ok(!(await offer(a))?.tools.length);

  await t.test(
    "a device reports a menu without a Global only after consent and setup",
    async (t) => {
      enabled = true;
      offline = false;
      releaseId = randomUUID();
      command = "node";
      args = ["server.mjs", "--file-only"];
      missingEnv = ["PERSONAL"];
      const fileTypes = [{ extension: "note", kind: "file", name: "Note" }];
      settings = {
        runOn: "device",
        fileTypes,
        menu: [{ title: "Notes", path: "/notes", icon: null }],
      };
      const { server, discovery } = await listen(origin, (n, input) =>
        a.command(n, input),
      );
      t.after(() => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      });
      const post = async () => {
        const res = await fetch(
          discovery.baseUrl + "/api/commands/local.plugin.allow",
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: "Bearer " + discovery.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              pluginId,
              releaseId,
              expectedMemberId: owner,
            }),
          },
        );
        return { status: res.status, body: await res.json() };
      };
      const before = await starts(a),
        registered = reports.size;
      assert.equal((await status(a)).allowed, false);
      const setup = await post();
      assert.deepEqual(setup.body.missingEnv, ["PERSONAL"]);
      assert.equal(setup.body.globalStatus, "unverified");
      assert.equal(await starts(a), before);
      missingEnv = [];
      const error = await post();
      assert.equal(error.status, 400);
      assert.equal(error.body.error.code, "invalid_plugin");
      assert.match(error.body.error.message, /menu/i);
      assert.equal(await starts(a), before + 1);
      assert.equal(reports.size, registered);
      assert.equal((await status(a)).globalStatus, "unverified");
      assert.equal((await status(other)).allowed, false);
      assert.equal(await starts(other), 0);

      settings = { runOn: "device", fileTypes };
      releaseId = randomUUID();
      const accepted = await post();
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.globalStatus, "absent");
      assert.equal((await status(a)).globalStatus, "absent");
      assert.equal((await status(other)).globalStatus, "unverified");
      assert.equal(reports.size, registered + 1);
    },
  );
});
