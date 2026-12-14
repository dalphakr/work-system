import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as listenSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { listen } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

function connectRpc(socket) {
  const waiters = new Map();
  createInterface({ input: socket }).on("line", (line) => {
    const packet = JSON.parse(line);
    waiters.get(packet.serial)?.(packet);
    waiters.delete(packet.serial);
  });
  const rpc = (id, method, params = {}) =>
    new Promise((ok) => {
      const serial = randomUUID();
      waiters.set(serial, (packet) => ok(packet.body.result));
      socket.write(
        `${JSON.stringify({ serial, message: { jsonrpc: "2.0", id, method, params } })}\n`,
      );
    });
  return async (id, name, args) => {
    const result = await rpc(id, "tools/call", { name, arguments: args });
    return { isError: result.isError, ...JSON.parse(result.content[0].text) };
  };
}

test(
  "local.setCurrentIssue and clearCurrentIssue block with agent_run_in_progress, exclude the calling run, and succeed after stopProject",
  { timeout: 25000 },
  async (t) => {
    const dir = await realpath(
      await mkdtemp(join(tmpdir(), "ws-agent-in-progress-")),
    );
    const projectId = randomUUID();
    const workspaceId = randomUUID();
    const repository = "fixture/agent-switch";
    const remote = join(dir, "bare.git");
    const root = join(dir, "repo");
    await git(dir, "init", "--bare", remote);
    await mkdir(root);
    await git(root, "init", "-b", "main");
    await git(root, "config", "user.name", "Local fixture");
    await git(root, "config", "user.email", "local@example.invalid");
    await git(root, "config", "commit.gpgsign", "false");
    const transport = join(dir, "fixture-ssh");
    await writeFile(
      transport,
      `#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "$FIXTURE_REMOTE";; *git-receive-pack*) exec git-receive-pack "$FIXTURE_REMOTE";; *) exit 1;; esac\n`,
      { mode: 0o700 },
    );
    await git(root, "config", "core.sshCommand", `"${transport}"`);
    await git(
      root,
      "remote",
      "add",
      "origin",
      `git@github.com:${repository}.git`,
    );
    await writeFile(join(root, "README.md"), "Fixture\n");
    await git(root, "add", ".");
    await git(root, "commit", "-m", "Initial");
    await git(
      root,
      "push",
      "origin",
      "HEAD:main",
      "HEAD:refs/heads/demo-001-add-retry",
    );

    const prev = new Map(
      [
        "FIXTURE_REMOTE",
        "WORK_SYSTEM_LOCAL_DATA_DIR",
        "WORK_SYSTEM_CODEX_PATH",
        "WS_FIXTURE_ISSUE_SOCKET",
      ].map((k) => [k, process.env[k]]),
    );

    const service = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString())
        : {};
      const name = req.url.split("/").at(-1);
      let value;
      if (name === "me.get")
        value = {
          member: { id: "alice", name: "alice", email: "alice@example.test" },
          workspace: { id: workspaceId, name: "Fixture Workspace" },
        };
      else if (name === "projects.get")
        value = {
          id: projectId,
          repository,
          role: "member",
          access: "granted",
          archived: false,
        };
      else if (name === "thread.syncPrivate")
        value = { id: body.id, revision: body.revision };
      else if (name === "agentRun.bind" || name === "agentRun.update")
        value = {
          runId: body.runId,
          updateSeq: body.updateSeq ?? 0,
          lastSeq: body.events?.at(-1)?.seq ?? 0,
          cursor: body.cursor ?? 0,
          state: body.state ?? "running",
        };
      else if (name === "auth.delegate") value = { token: "fixture-run-token" };
      else if (name === "agentRun.previewAction")
        value = {
          requiresApproval: false,
          inputHash: createHash("sha256")
            .update(JSON.stringify(body.input))
            .digest("hex"),
          effect: { command: body.command, input: body.input },
          group: "local_git",
          ...(body.includeApproval ? { approval: "not-needed" } : {}),
        };
      res
        .writeHead(value ? 200 : 503, { "Content-Type": "application/json" })
        .end(
          JSON.stringify(
            value ?? { error: { code: "unavailable", message: "unknown" } },
          ),
        );
    });
    await new Promise((ok) => service.listen(0, "127.0.0.1", ok));

    const harness = listenSocket();
    const sock = join(dir, "c.sock");
    await new Promise((ok) => harness.listen(sock, ok));
    const sockets = [];
    process.env.FIXTURE_REMOTE = remote;
    process.env.WS_FIXTURE_ISSUE_SOCKET = sock;
    process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
      new URL("fixtures/codex.mjs", import.meta.url),
    );
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");

    const origin = "https://workspace.example.test";
    const rt = new Runtime(origin);
    const localHttp = await listen(origin, (name, input) =>
      rt.command(name, input),
    );
    t.after(async () => {
      for (const s of sockets) s.destroy();
      localHttp.server.close();
      localHttp.server.closeAllConnections();
      await rt.shutdown();
      harness.close();
      service.closeAllConnections();
      await new Promise((ok) => service.close(ok));
      for (const [k, v] of prev)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      await rm(dir, { recursive: true, force: true });
    });

    const postLocal = async (name, body) => {
      const response = await fetch(
        `${localHttp.discovery.baseUrl}/api/commands/${name}`,
        {
          method: "POST",
          headers: {
            Origin: origin,
            "Content-Type": "application/json",
            Authorization: `Bearer ${localHttp.discovery.token}`,
          },
          body: JSON.stringify(body),
        },
      );
      return { status: response.status, body: await response.json() };
    };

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
      defaultBranch: "main",
      ...(await rt.projects.grant(root)),
    });

    // A run outside this project does not block switching and is not stopped by stopProject.
    const nextOther = once(harness, "connection");
    const otherRun = await rt.command("local.agent.start", {
      channelId: randomUUID(),
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      prompt: "Workspace run outside the project.",
    });
    const [otherSocket] = await nextOther;
    sockets.push(otherSocket);

    // Start Run 1 in this project.
    const next1 = once(harness, "connection");
    const run1 = await rt.command("local.agent.start", {
      channelId: randomUUID(),
      projectId,
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      prompt: "First run working in project.",
    });
    const [socket1] = await next1;
    sockets.push(socket1);
    const call1 = connectRpc(socket1);

    // Even with a dirty working tree and no `changes` option, agent_run_in_progress
    // takes precedence over local_changes_present (03 BR-04, 04 7-5).
    await writeFile(join(root, "README.md"), "Dirty before switch\n");
    const blockedSet = await postLocal("local.setCurrentIssue", {
      projectId,
      issueKey: "DEMO-001",
      branch: "demo-001-add-retry",
    });
    assert.equal(blockedSet.status, 409);
    assert.equal(blockedSet.body.error.code, "agent_run_in_progress");
    assert.equal(blockedSet.body.error.count, 1);

    const blockedClear = await postLocal("local.clearCurrentIssue", {
      projectId,
    });
    assert.equal(blockedClear.status, 409);
    assert.equal(blockedClear.body.error.code, "agent_run_in_progress");
    assert.equal(blockedClear.body.error.count, 1);

    // 04 9-7 & D-47: the calling run excludes itself, so Run 1 can switch branches.
    const selfSwitch = await call1(1, "local_repo_set_current_issue", {
      projectId,
      issueKey: "DEMO-001",
      branch: "demo-001-add-retry",
      changes: "bring",
    });
    assert.equal(selfSwitch.isError, undefined, JSON.stringify(selfSwitch));
    assert.equal(selfSwitch.branch, "demo-001-add-retry");

    // Start Run 2 in the same project so two runs are active.
    const next2 = once(harness, "connection");
    const run2 = await rt.command("local.agent.start", {
      channelId: randomUUID(),
      projectId,
      harness: "codex",
      connectionId: rt.agents.connection("codex"),
      prompt: "Second run working in project.",
    });
    const [socket2] = await next2;
    sockets.push(socket2);

    // UI switch sees 2 active runs.
    const blockedTwo = await postLocal("local.clearCurrentIssue", {
      projectId,
      changes: "bring",
    });
    assert.equal(blockedTwo.status, 409);
    assert.equal(blockedTwo.body.error.code, "agent_run_in_progress");
    assert.equal(blockedTwo.body.error.count, 2);

    // 03 MG-08.5, 04 7-9: a merged Issue's local cleanup waits for the runs.
    const mergedHead = (await git(root, "rev-parse", "main")).trim();
    await git(root, "branch", "demo-002-done", mergedHead);
    const deferredCleanup = await postLocal("local.cleanupMerged", {
      projectId,
      branch: "demo-002-done",
      headSha: mergedHead,
      issueKey: "DEMO-002",
    });
    assert.equal(deferredCleanup.status, 200);
    assert.equal(deferredCleanup.body.outcome, "deferred");
    assert.equal(
      (await git(root, "branch", "--list", "demo-002-done")).trim(),
      "demo-002-done",
    );

    // Quitting counts every unfinished run on this device, in or out of a project (04 3-11).
    const quitCount = await postLocal("local.agent.unfinishedRuns", {});
    assert.equal(quitCount.status, 200);
    assert.equal(quitCount.body.count, 3);
    // 03 BR-04: a branch switch counts only this project's runs.
    const projectCount = await postLocal("local.agent.unfinishedRuns", {
      projectId,
    });
    assert.equal(projectCount.status, 200);
    assert.equal(projectCount.body.count, 2);

    // Run 1 excludes itself, so it still sees Run 2 (count: 1).
    const otherBlocked = await call1(2, "local_repo_clear_current_issue", {
      projectId,
      changes: "bring",
    });
    assert.equal(otherBlocked.isError, true);
    assert.equal(otherBlocked.error.code, "agent_run_in_progress");
    assert.equal(otherBlocked.error.count, 1);

    // Stop all unfinished runs for this project, then retry clearing current issue.
    const stopped = await postLocal("local.agent.stopProject", { projectId });
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.ok, true);

    for (let i = 0; i < 100; i++) {
      const s1 = rt.agents.store.runs(run1.threadId)[0]?.state;
      const s2 = rt.agents.store.runs(run2.threadId)[0]?.state;
      if (s1 === "interrupted" && s2 === "interrupted") break;
      await delay(20);
    }
    assert.equal(rt.agents.store.runs(run1.threadId)[0].state, "interrupted");
    assert.equal(rt.agents.store.runs(run2.threadId)[0].state, "interrupted");
    // With no unfinished run left in the project, the cleanup ran.
    for (let i = 0; i < 100; i++) {
      if (!(await git(root, "branch", "--list", "demo-002-done")).trim()) break;
      await delay(20);
    }
    assert.equal((await git(root, "branch", "--list", "demo-002-done")).trim(), "");
    // The workspace run outside this project stays running.
    assert.equal(rt.agents.store.runs(otherRun.threadId)[0].state, "running");
    assert.equal(
      (await postLocal("local.agent.unfinishedRuns", {})).body.count,
      1,
    );

    const cleared = await postLocal("local.clearCurrentIssue", {
      projectId,
      changes: "bring",
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.branch, "main");

    // Quit stops the remaining run outside the project (04 3-11).
    const quit = await postLocal("local.agent.stopAll", {});
    assert.equal(quit.status, 200);
    assert.equal(quit.body.ok, true);
    for (let i = 0; i < 100; i++) {
      if (rt.agents.store.runs(otherRun.threadId)[0]?.state === "interrupted")
        break;
      await delay(20);
    }
    assert.equal(
      rt.agents.store.runs(otherRun.threadId)[0].state,
      "interrupted",
    );
    assert.equal(
      (await postLocal("local.agent.unfinishedRuns", {})).body.count,
      0,
    );
    // Signing out counts AI threads whose posts aren't on the server yet (04 13-9).
    const unsynced = await postLocal("local.agent.unsyncedThreads", {});
    assert.equal(unsynced.status, 200);
    assert.equal(
      unsynced.body.count,
      rt.agents.store
        .list()
        .filter((t) => rt.agents.store.syncState(t.id).state !== "synced")
        .length,
    );
    assert.ok(unsynced.body.count > 0, JSON.stringify(unsynced.body));
  },
);
