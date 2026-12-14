import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

test("only the verified native registration imports once, including a deliberately empty old list", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws parent import "));
  let peer;
  async function close() {
    if (!peer) return;
    const exited = once(peer.child, "exit");
    peer.child.stdin.end();
    await exited;
    peer = undefined;
  }
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const key = {
    origin: "https://workspace.example.test",
    workspaceId: "workspace",
    memberId: "owner",
  };
  async function open(k) {
    await close();
    const child = spawn(process.execPath, ["src/main.ts"], {
      env: {
        ...process.env,
        WORK_SYSTEM_LOCAL_ORIGIN: "tauri://localhost",
        WORK_SYSTEM_LOCAL_DATA_DIR: dir,
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    peer = { child };
    const next = async () => JSON.parse((await lines.next()).value);
    const ready = await next();
    let seq = 0;
    const call = async (input) => {
      const requestId = String(++seq);
      child.stdin.write(JSON.stringify({ ...input, requestId }) + "\n");
      const out = await next();
      assert.equal(out.requestId, requestId);
      return out;
    };
    const bind = await call({
      type: "bind",
      serverOrigin: k.origin,
      workspaceId: k.workspaceId,
      accountId: k.memberId,
    });
    const web = async (name, body = {}) => {
      const response = await fetch(ready.baseUrl + "/api/commands/" + name, {
        method: "POST",
        headers: {
          Origin: "tauri://localhost",
          Authorization: "Bearer " + ready.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expectedWorkspaceId: k.workspaceId,
          expectedMemberId: k.memberId,
          ...body,
        }),
      });
      return { status: response.status, data: await response.json() };
    };
    return {
      hint: bind.result.legacyAgentImport,
      call,
      web,
      port: new URL(ready.baseUrl).port,
    };
  }
  const old = await open(key),
    p = {
      type: "importLegacyAgentRegistrations",
      key,
      legacyAgentImport: old.hint,
      agents: [],
    };
  const agent = {
      connectionId: old.hint.codex,
      model: "model",
      harness: "codex",
      alias: "QA",
      prefix: "QA",
      efforts: ["high"],
    },
    selection = {
      connectionId: agent.connectionId,
      model: agent.model,
      effort: "high",
    };
  for (const other of [
    { ...key, memberId: "other" },
    { ...key, workspaceId: "other" },
    { ...key, origin: "https://other.example.test" },
  ])
    assert.equal(
      (await old.call({ ...p, key: other })).error.code,
      "wrong_registration",
    );
  assert.equal(
    (
      await old.call({
        ...p,
        legacyAgentImport: { ...old.hint, codex: "foreign" },
      })
    ).error.code,
    "invalid_connection",
  );
  assert.equal(
    (
      await old.call({
        ...p,
        agents: [agent, { ...agent, connectionId: "foreign" }],
      })
    ).error.code,
    "invalid_connection",
  );
  assert.equal(
    (await old.web("local.agent.registrations.get")).data.agents.length,
    0,
  );
  assert.notEqual(
    (await old.web("importLegacyAgentRegistrations", p)).status,
    200,
  );
  assert.deepEqual(
    (await old.call({ ...p, agents: [agent], selection })).result,
    { status: "imported" },
  );
  assert.deepEqual((await old.call(p)).result, {
    status: "already_initialized",
  });
  const again = await open(key);
  assert.equal(again.hint, undefined);
  assert.deepEqual((await again.web("local.agent.registrations.get")).data, {
    agents: [agent],
    selected: selection,
  });
  const other = { ...key, workspaceId: "empty" };
  const empty = await open(other);
  const q = { ...p, key: other, legacyAgentImport: empty.hint };
  assert.equal((await empty.call(q)).result.status, "imported");
  assert.equal(
    (
      await empty.call({
        ...q,
        agents: [{ ...agent, connectionId: empty.hint.codex }],
      })
    ).result.status,
    "already_initialized",
  );
  const restarted = await open(other);
  assert.equal(restarted.hint, undefined);
  assert.deepEqual(
    (await restarted.web("local.agent.registrations.get")).data,
    { agents: [], selected: null },
  );
});
