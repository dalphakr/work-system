import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../../src/runtime.ts";

// Run against the server owner's isolated project fixture, with a real member session and event counts.
export async function exerciseLocalActions({
  origin,
  owner,
  second,
  get,
  memberId,
  workspaceId,
  channelId,
  countUpdates,
  setAccess,
}) {
  const dir = await mkdtemp(join(tmpdir(), "ws-oa-"));
  const socketPath = join(dir, "mcp.sock"),
    server = createServer();
  const before = new Map();
  for (const [key, value] of Object.entries({
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_ISSUE_SOCKET: socketPath,
  })) {
    before.set(key, process.env[key]);
    process.env[key] = value;
  }
  const rt = new Runtime();
  let socket,
    other,
    revoked = false;
  try {
    server.listen(socketPath);
    await once(server, "listening");
    const connected = once(server, "connection");
    const target = (
      await get(second, "thread.create", {
        channelId,
        body: "Local MCP approval fixture",
      })
    ).id;
    const scope = {
      type: "bind",
      serverOrigin: origin,
      accountId: memberId,
      workspaceId,
      sessionCookie: owner.cookie,
    };
    await rt.parent(scope);
    // Only the transport boundary is delayed; every decision and change still reaches the actual server.
    const real = rt.agents.actionAccess;
    let beforeWrite,
      loseAck = false;
    rt.agents.actionAccess = {
      ...real,
      async call(...args) {
        if (args[1] === "projects.issue.update" && beforeWrite) {
          const intervene = beforeWrite;
          beforeWrite = undefined;
          await intervene();
        }
        const result = await real.call(...args);
        if (args[1] === "projects.issue.update" && loseAck) {
          loseAck = false;
          throw Error("Lost response");
        }
        return result;
      },
    };
    const connectionId = rt.agents.connection("codex");
    const { token: mcpToken } = await get(owner, "auth.delegate", {
      agentId: connectionId,
    });
    const { threadId, runId } = await rt.command("local.agent.start", {
      channelId,
      channelDisplay: { name: "Fixture", type: "project", folderPath: "" },
      harness: "codex",
      connectionId,
      prompt: "Use the fixture Issue tool.",
      mcpToken,
    });
    [socket] = await connected;
    const waiters = new Map();
    createInterface({ input: socket }).on("line", (line) => {
      const m = JSON.parse(line);
      waiters.get(m.serial)?.(m);
      waiters.delete(m.serial);
    });
    const send = (message) =>
      new Promise((resolve) => {
        const serial = randomUUID();
        waiters.set(serial, resolve);
        socket.write(
          JSON.stringify({ serial, message: { jsonrpc: "2.0", ...message } }) +
            "\n",
        );
      });
    const invoke = async (id, name, input) => {
      const packet = await send({
        method: "tools/call",
        id,
        params: { name, arguments: input },
      });
      assert.equal(packet.status, 200);
      assert.equal(packet.body.id, id);
      return JSON.parse(packet.body.result.content[0].text);
    };
    const list = await send({ method: "tools/list", id: 100, params: {} });
    assert.ok(list.body.result.tools.some((x) => x.name === "issue_update"));
    assert.ok(
      !list.body.result.tools.find((x) => x.name === "issue_update").inputSchema
        .properties.callId,
    );
    assert.ok(
      !list.body.result.tools.some(
        (x) => x.name === "agent_run_preview_action",
      ),
    );
    const card = async () => {
      const until = Date.now() + 6000;
      do {
        const view = await rt.command("local.agent.read", { threadId });
        const [found] = view.requests.filter(
          (x) => x.method === "workSystem/action/requestApproval",
        );
        if (found) {
          assert.equal(view.runs.at(-1).state, "waiting_approval");
          return found;
        }
        await delay(20);
      } while (Date.now() < until);
      throw Error("Original tool callback did not expose a pending action.");
    };
    const respond = (
      request,
      decision,
      device = rt,
      responseId = randomUUID(),
    ) =>
      device.command("local.agent.respond", {
        threadId,
        runId,
        requestId: request.requestId,
        responseId,
        result: { decision },
        expectedMemberId: memberId,
      });
    const fields = {
      threadId: target,
      title: "Local MCP fixture",
      status: "todo",
      priority: "none",
      dueDate: null,
    };
    const call = (id) => invoke(id, "issue_create_from_thread", fields);
    const updates = () => countUpdates(target);
    const pending = call(1);
    const first = await card();
    assert.deepEqual(first.choices, ["allow", "deny"]);
    assert.equal(first.params.effect.before, null);
    assert.equal(first.params.effect.after.title, fields.title);
    assert.equal(first.params.callId, first.requestId);
    assert.match(first.params.inputHash, /^[a-f0-9]{64}$/);
    assert.equal(await updates(), 0);
    await respond(first, "deny");
    assert.equal((await pending).error.code, "approval_denied");
    assert.equal(await updates(), 0);
    const canceled = call(2),
      withdrawn = await card();
    await send({ method: "notifications/cancelled", params: { requestId: 2 } });
    assert.equal((await canceled).error.code, "request_expired");
    await assert.rejects(respond(withdrawn, "allow"));
    assert.equal(await updates(), 0);
    const apply = call(3),
      duplicate = call(3),
      allowed = await card();
    assert.notEqual(allowed.params.callId, first.params.callId);
    assert.equal(
      (
        await invoke(3, "issue_create_from_thread", {
          ...fields,
          title: "Changed",
        })
      ).error.code,
      "conflict",
    );
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "other");
    other = new Runtime();
    await other.parent(scope);
    await assert.rejects(respond(allowed, "allow", other));
    assert.equal(await updates(), 0);
    const ack = randomUUID();
    await respond(allowed, "allow", rt, ack);
    await respond(allowed, "allow", rt, ack);
    const initial = await apply;
    assert.equal(initial.title, fields.title);
    assert.deepEqual(await duplicate, initial);
    assert.deepEqual(await call(3), initial);
    assert.equal(await updates(), 1);
    const update = (id, priority) =>
      invoke(id, "issue_update", { threadId: target, priority });
    const stale = update(4, "high"),
      preview = await card();
    await get(second, "projects.issue.update", {
      threadId: target,
      priority: "low",
    });
    await assert.rejects(respond(preview, "allow"), { code: "conflict" });
    assert.equal((await stale).error.code, "conflict");
    assert.equal(await updates(), 2);
    const outcome = update(5, "high"),
      confirmed = await card();
    assert.equal(confirmed.params.effect.before.priority, "low");
    assert.equal(confirmed.params.effect.after.priority, "high");
    loseAck = true;
    await respond(confirmed, "allow");
    assert.equal((await outcome).error.code, "action_unavailable");
    assert.equal((await update(5, "high")).priority, "high");
    assert.equal(await updates(), 3);
    const afterApproval = update(6, "medium"),
      changed = await card();
    beforeWrite = () =>
      get(second, "projects.issue.update", {
        threadId: target,
        priority: "none",
      });
    await respond(changed, "allow");
    assert.equal((await afterApproval).error.code, "conflict");
    assert.equal(await updates(), 4);
    const lost = update(7, "medium"),
      last = await card();
    beforeWrite = async () => {
      await setAccess(false);
      revoked = true;
    };
    await respond(last, "allow");
    assert.ok((await lost).error);
    assert.ok((await update(5, "high")).error);
    assert.equal(await updates(), 4);
    assert.equal(
      (await get(second, "projects.issue.get", { threadId: target })).priority,
      "none",
    );
  } finally {
    if (revoked) await setAccess(true);
    socket?.destroy();
    server.close();
    other?.close();
    rt.close();
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  }
}
