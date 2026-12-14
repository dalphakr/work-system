import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../../src/runtime.ts";

// The caller owns the isolated PostgreSQL server and the three authenticated sessions.
export async function exerciseOfflineDevice(
  t,
  { origin, dir, owner, another, second, get, workspaceId, memberId },
) {
  const { port } = new URL(origin);
  if (!Number(port) || origin !== `http://127.0.0.1:${port}`)
    throw Error("Expected an HTTP fixture on a loopback port.");
  const keys = [
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    "WORK_SYSTEM_CODEX_PATH",
    "WS_FIXTURE_ISSUE_SOCKET",
  ];
  const before = new Map(keys.map((k) => [k, process.env[k]]));
  const rtList = [];
  t.after(async () => {
    for (const rt of rtList) await rt.shutdown();
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  const root = join(dir, "fixture");
  await mkdir(root);
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  const program = (
    await readFile(
      new URL("../fixtures/device-plugin.mjs", import.meta.url),
      "utf8",
    )
  ).replace(
    '...(name === "panel" && { resourceUri: "ui://fixture/panel" })',
    'resourceUri: "ui://fixture/panel"',
  );
  await writeFile(join(root, "server.mjs"), program);
  async function pack(v) {
    await writeFile(
      join(root, "plugin.json"),
      JSON.stringify({
        name: "device-tools",
        version: String(v),
        extensions: { "work-system": { runOn: "device" } },
      }),
    );
    await writeFile(
      join(root, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          fixture: {
            command: "node",
            args: v === 1 ? ["server.mjs"] : ["server.mjs", "--changed"],
            env: { PERSONAL: "" },
          },
        },
      }),
    );
    git("add", ".");
    const zip = git(
      "archive",
      "--format=zip",
      git("write-tree").toString().trim(),
    );
    const id = randomUUID();
    await get(owner, "attachment.upload", {
      id,
      name: "fixture.zip",
      data: zip.toString("base64"),
      size: zip.length,
      offset: 0,
    });
    return id;
  }
  const item = await get(owner, "plugin.add", {
    source: "package",
    uploadId: await pack(1),
  });
  const pluginId = item.id;
  assert.equal(item.runOn, "device");
  let offline = false,
    lostFinal = false;
  const manifests = [],
    recorded = new Set(),
    names = [];
  const proxy = createServer(async (req, res) => {
    if (offline) {
      res.writeHead(503, { "content-type": "application/json" }).end(
        JSON.stringify({
          error: { code: "unavailable", message: "Offline fixture" },
        }),
      );
      return;
    }
    const path = req.url;
    if (
      !path?.startsWith("/") ||
      path.startsWith("//") ||
      /[\\#\s]/.test(path)
    ) {
      res.writeHead(400).end();
      return;
    }
    const u = new URL(`http://127.0.0.1:${port}/`);
    const query = path.indexOf("?");
    u.pathname = query < 0 ? path : path.slice(0, query);
    if (query >= 0) u.search = path.slice(query);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const hdrs = { ...req.headers };
    delete hdrs.host;
    delete hdrs["x-forwarded-host"];
    delete hdrs.connection;
    const response = await fetch(u, {
      method: req.method,
      redirect: "error",
      headers: hdrs,
      ...(body.length ? { body } : {}),
    }).catch(() => null);
    if (!response) {
      res.writeHead(503).end();
      return;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const cmd = u.pathname.split("/").at(-1);
    names.push(cmd);
    if (body.length && cmd === "agentRun.update") {
      const p = JSON.parse(body);
      if (p.pendingResults) manifests.push(p.pendingResults);
      if (
        req.headers.authorization?.startsWith("Bearer wsrs_") &&
        !lostFinal &&
        response.ok
      ) {
        lostFinal = true;
        res.destroy();
        return;
      }
    }
    if (cmd === "pluginToolResult.create" && response.ok)
      recorded.add(JSON.parse(body).id);
    res
      .writeHead(response.status, {
        "content-type":
          response.headers.get("content-type") ?? "application/json",
      })
      .end(bytes);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const serverOrigin = `http://127.0.0.1:${proxy.address().port}`;
  const vault = new Map();
  const reg = async () => {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
    const rt = new Runtime(undefined, async (op, id, value) => {
      if (op === "save") vault.set(id, value);
      return vault.get(id) ?? null;
    });
    rtList.push(rt);
    await rt.parent({
      type: "bind",
      accountId: memberId,
      workspaceId,
      serverOrigin,
      sessionCookie: owner.cookie,
    });
    return rt;
  };
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Offline device calls",
  });
  const runDir = await mkdtemp(join(tmpdir(), "ws-dmcp-")),
    sock = join(runDir, "fixture.sock");
  const harness = netServer();
  await new Promise((resolve) => harness.listen(sock, resolve));
  t.after(async () => {
    harness.close();
    await rm(runDir, { recursive: true, force: true });
  });
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("../fixtures/codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_ISSUE_SOCKET = sock;
  let rt = await reg();
  const first = await rt.command("local.plugin.deviceStatus", { pluginId });
  assert.equal(first.allowed, false);
  await get(owner, "plugin.setMemberSecrets", {
    pluginId,
    env: { PERSONAL: "fixture-private-value" },
  });
  await rt.command("local.plugin.allow", {
    pluginId,
    releaseId: item.activeReleaseId,
  });
  const cache = rt.agents.store.db
    .prepare("SELECT data FROM device_plugin_offline WHERE plugin_id=?")
    .get(pluginId);
  assert.ok(cache && !cache.data.includes("fixture-private-value"));
  const online = await rt.agents.toolOffer();
  assert.equal(online.tools.filter((t) => t.runOn === "device").length, 2);
  await rt.shutdown();
  offline = true;
  rt = await reg();
  const cached = await rt.agents.toolOffer();
  assert.equal(cached.proof.toolCatalogId, online.proof.toolCatalogId);
  assert.ok(cached.tools.every((t) => t.runOn === "device"));
  const harnessConnection = once(harness, "connection"),
    connectionId = rt.agents.connection("codex");
  const { threadId, runId } = await rt.command("local.agent.start", {
    channelId,
    channelDisplay: { name: "Fixture", type: "project", folderPath: "" },
    harness: "codex",
    connectionId,
    prompt: "Use cached device panel",
  });
  const [socket] = await harnessConnection;
  const waiters = new Map();
  createInterface({ input: socket }).on("line", (line) => {
    const p = JSON.parse(line);
    waiters.get(p.serial)?.(p);
    waiters.delete(p.serial);
  });
  const send = async (method, id, params = {}) =>
    new Promise((resolve) => {
      const serial = randomUUID();
      waiters.set(serial, (p) => resolve(p.body?.result));
      socket.write(
        `${JSON.stringify({ serial, message: { jsonrpc: "2.0", method, id, params } })}\n`,
      );
    });
  const hello = await send("initialize", 1, { protocolVersion: "2025-11-25" });
  assert.equal(hello.serverInfo.name, "work_system");
  const listed = await send("tools/list", 2);
  // The local folder and Git tools and the run's location answer offline
  // too (04 7-8, 9-7).
  assert.deepEqual(listed.tools.map((t) => t.name).sort(), [
    "agent_add",
    "agent_list",
    "agent_remove",
    "agent_run_cancel_queued",
    "agent_run_edit_queued",
    "agent_run_retry",
    "agent_update",
    "ai_thread_send_prompt",
    "ai_thread_start",
    "context_get_location",
    "conversation_get",
    "conversation_sync_status",
    "data_discard_local_changes",
    "data_list_local_changes",
    "harness_list_actions",
    "harness_list_models",
    "harness_scan",
    "local_plugin_loadDev",
    "local_plugin_unloadDev",
    "local_repo_abort_base_merge",
    "local_repo_cleanup_merged",
    "local_repo_clear_current_issue",
    "local_repo_commit_and_push",
    "local_repo_complete_base_merge",
    "local_repo_get_diff",
    "local_repo_get_file_diff",
    "local_repo_get_status",
    "local_repo_link",
    "local_repo_set_current_issue",
    "local_repo_start_base_merge",
    "local_repo_unlink",
    "local_repo_write_resolution",
    "plugin_device_tools_change",
    "plugin_device_tools_peek",
    "project_sync_run",
    "project_sync_status",
    "run_compact",
    "run_interrupt",
    "run_invoke_action",
    "run_preview_restore",
    "run_resend_edited",
    "run_restore_files",
    "run_steer",
    "workspace_folder_get",
    "workspace_folder_set",
  ]);
  const refused = await send("tools/call", 5, {
    name: "thread_get",
    arguments: { threadId },
  });
  assert.equal(refused?.isError, true);
  assert.equal(JSON.parse(refused.content[0].text).error.code, "unavailable");
  for (const id of [3, 4]) {
    const result = await send("tools/call", id, {
      name: "plugin_device_tools_peek",
      arguments: { page: id },
    });
    assert.equal(result.structuredContent.hasValue, true);
    assert.equal(result._meta, undefined);
  }
  const repeated = await send("tools/call", 4, {
    name: "plugin_device_tools_peek",
    arguments: { page: 4 },
  });
  assert.equal(repeated.structuredContent.count, 2);
  socket.write(`${JSON.stringify({ finish: true })}\n`);
  const wait = async (fn) => {
    for (let i = 0; i < 120; i++) {
      const value = await fn();
      if (value) return value;
      await delay(80);
    }
    throw Error("Expected fixture state");
  };
  const r = await wait(async () => {
    const r = rt.agents.store.runs(threadId)[0];
    return r.state === "completed" && r;
  });
  const ids = rt.agents.store.db
    .prepare("SELECT id FROM run_widget_calls WHERE run_id=? ORDER BY ordinal")
    .all(runId)
    .map((r) => r.id);
  assert.equal(ids.length, 2);
  assert.ok(
    rt.agents.store.delivery
      .view(threadId, r.answerId, 0, 50)
      .run.body.includes(ids[1]),
  );
  assert.notEqual(
    (await another.call("thread.get", { threadId: r.answerId })).status,
    200,
  );
  await rt.shutdown();
  socket.destroy();
  offline = false;
  rt = await reg();
  await wait(async () => {
    await rt.sync.flush();
    return lostFinal && !rt.agents.store.delivery.ready().includes(runId);
  });
  const result = await get(another, "thread.get", { threadId: r.answerId });
  const body = result.body ?? result.thread?.body;
  assert.ok(
    body.includes("Fixture completed.") &&
      !body.includes(ids[0]) &&
      body.includes(ids[1]),
  );
  assert.deepEqual([...recorded], ids);
  assert.ok(manifests.length >= 2);
  for (const m of manifests) assert.deepEqual(m, manifests[0]);
  assert.ok(!names.includes("plugin.callRunTool"));
  assert.notEqual(
    (await second.call("thread.get", { threadId: r.answerId })).status,
    200,
  );
}
