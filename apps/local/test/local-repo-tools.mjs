import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as listenSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("a run that starts without the server or a plugin still answers the local folder and Git tools", {
  timeout: 20000,
}, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-repo-tools-")));
  const projectId = randomUUID(),
    workspaceId = randomUUID(),
    repository = "fixture/repotools";
  const root = join(dir, "repo");
  await mkdir(root);
  await git(root, "init", "-b", "qa");
  await git(
    root,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
  await writeFile(join(root, "README.md"), "Fixture\n");
  const prev = new Map(
    [
      "WORK_SYSTEM_LOCAL_DATA_DIR",
      "WORK_SYSTEM_CODEX_PATH",
      "WS_FIXTURE_ISSUE_SOCKET",
    ].map((k) => [k, process.env[k]]),
  );
  // The server answers only the account and project checks, so the run gets
  // no server MCP and no ruling. Offline, it answers nothing.
  let online = true;
  const service = createServer(async (req, res) => {
    for await (const _ of req);
    const name = req.url.split("/").at(-1);
    let value;
    if (online && name === "projects.files.verifyAccess")
      value = { workspaceId, memberId: "alice", id: projectId, repository };
    if (online && name === "me.get")
      value = {
        member: { id: "alice", name: "alice", email: "alice@example.test" },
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
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  t.after(async () => {
    await rt.shutdown();
    harness.close();
    service.closeAllConnections();
    await new Promise((ok) => service.close(ok));
    for (const [k, v] of prev)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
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
  const next = once(harness, "connection");
  const { threadId } = await rt.command("local.agent.start", {
    channelId: randomUUID(),
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "Check the folder.",
  });
  const [socket] = await next;
  const waiters = new Map();
  createInterface({ input: socket }).on("line", (line) => {
    const p = JSON.parse(line);
    waiters.get(p.serial)?.(p);
    waiters.delete(p.serial);
  });
  const rpc = (id, method, params = {}) =>
    new Promise((ok) => {
      const serial = randomUUID();
      waiters.set(serial, (p) => ok(p.body.result));
      socket.write(
        `${JSON.stringify({ serial, message: { jsonrpc: "2.0", id, method, params } })}\n`,
      );
    });
  const call = async (id, name, args) => {
    const result = await rpc(id, "tools/call", { name, arguments: args });
    return { isError: result.isError, ...JSON.parse(result.content[0].text) };
  };

  const listed = (await rpc(1, "tools/list")).tools.map((tool) => tool.name);
  assert.deepEqual(listed.sort(), [
    "agent_add",
    "agent_list",
    "agent_remove",
    "agent_run_cancel_queued",
    "agent_run_edit_queued",
    "agent_run_retry",
    "agent_update",
    "ai_thread_send_prompt",
    "ai_thread_start",
    "attachment_upload",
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
  for (const [id, name] of [
    [40, "thread_get"],
    [41, "thread_create"],
  ]) {
    const refused = await call(id, name, { threadId });
    assert.equal(refused.isError, true);
    assert.equal(refused.error.code, "unavailable");
  }
  const snapshot = await call(42, "conversation_get", { threadId });
  assert.equal(snapshot.thread.id, threadId);
  assert.equal(snapshot.runs[0].prompt, "Check the folder.");
  // 04 7-8: a run outside a project works in the workspace folder and finds
  // the linked project folders through context_get_location.
  const thread = rt.agents.store.thread(threadId);
  const located = await call(20, "context_get_location", {});
  assert.equal(located.isError, undefined);
  assert.equal(located.workspace.id, workspaceId);
  assert.equal(located.project, null);
  assert.equal(located.aiThread.id, threadId);
  assert.equal(located.workFolder, thread.cwd);
  assert.equal(located.branch, null);
  assert.equal(located.currentIssue, null);
  assert.deepEqual(located.linkedProjects, [
    { projectId, name: repository, localFolder: root },
  ]);
  assert.equal(located.sessionCache, rt.agents.cache.dir);
  // A read runs this device's command.
  const status = await call(2, "local_repo_get_status", { projectId });
  assert.equal(status.isError, undefined);
  assert.equal(status.branch, "qa");
  // A path the local command refuses fails as bad input.
  const outside = await call(3, "local_repo_get_file_diff", {
    projectId,
    path: "../secret",
  });
  assert.equal(outside.error.code, "invalid_input");
  // A change needs the server's ruling, so it is unavailable without it.
  await git(root, "add", "README.md");
  const unborn = await call(29, "local_repo_get_diff", {
    projectId,
    paths: ["README.md"],
  });
  assert.deepEqual(unborn.aheadCommitMessages, []);
  assert.match(unborn.files[0].diff, /Fixture/);
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.test");
  await git(root, "commit", "--allow-empty", "-m", "Base");
  await git(root, "update-ref", "refs/remotes/origin/qa", "HEAD");
  await git(root, "commit", "--allow-empty", "-m", "Earlier change");
  await writeFile(join(root, "README.md"), "Fixture update\n");
  await writeFile(join(root, "unselected.md"), "Other change\n");
  const selection = await call(30, "local_repo_get_diff", {
    projectId,
    paths: ["README.md"],
  });
  assert.deepEqual(selection.aheadCommitMessages, ["Earlier change"]);
  assert.deepEqual(
    selection.files.map((file) => file.path),
    ["README.md"],
  );
  assert.match(selection.files[0].diff, /Fixture update/);
  const outsideSelection = await call(31, "local_repo_get_diff", {
    projectId,
    paths: ["../secret"],
  });
  assert.equal(outsideSelection.error.code, "invalid_input");
  const pluginFixture = new URL(
    "../skills/work-system-plugin/examples/crm/",
    import.meta.url,
  );
  await cp(pluginFixture, join(root, "my crm"), { recursive: true });
  const loaded = await call(32, "local_plugin_loadDev", {
    projectId,
    path: "my crm",
  });
  assert.equal(loaded.status, "enabled", JSON.stringify(loaded));
  assert.ok(loaded.id);
  const unloaded = await call(33, "local_plugin_unloadDev", {
    pluginId: loaded.id,
  });
  assert.equal(unloaded.ok, true);
  assert.deepEqual((await rt.command("local.plugin.listDev", {})).plugins, []);
  const invalidDev = await call(34, "local_plugin_loadDev", {
    projectId,
    path: "../other",
  });
  assert.equal(invalidDev.error.code, "invalid_input");
  const unlink = await call(4, "local_repo_unlink", { projectId });
  assert.equal(unlink.error.code, "unavailable");
  // A read that checks the owner's file access with the server is
  // unavailable when the server can't be reached.
  online = false;
  const diff = await call(5, "local_repo_get_file_diff", {
    projectId,
    path: "README.md",
  });
  assert.equal(diff.error.code, "unavailable");
  // The location comes from this device, so it answers offline (9-10).
  const offline = await call(21, "context_get_location", {});
  assert.equal(offline.isError, undefined);
  assert.deepEqual(offline, located);
  assert.ok(
    (await rt.command("local.getStatus", { projectId })).branch === "qa",
  );
  socket.write('{"finish":true}\n');
  for (let i = 0; i < 200; i++) {
    if (rt.agents.store.runs(threadId)[0].state === "completed") break;
    await delay(25);
  }
  socket.destroy();
});
