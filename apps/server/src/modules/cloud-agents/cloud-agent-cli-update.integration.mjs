import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { models, workspaces } from "@work-system/db/schema/account";
import { channelMembers, channels } from "@work-system/db/schema/conversations";

// The public address is read when the server modules load, so they load after it.
process.env.WORK_SYSTEM_PUBLIC_URL = "https://work.example.test";
const { openDatabase } = await import("@work-system/db/connection");
const { listenToCommands } = await import(
  "../../../test/command-http.fixture.mjs"
);
const { signup } = await import("../../../test/directory-session.fixture.mjs");
const { makeRegistry } = await import("../../commands.ts");
const { cliPath, cliScript } = await import("./cli.ts");

const run = promisify(execFile);
// The CLI a Dot downloaded from 0.1.1552, the first server with Cloud Agents.
const phaseOneCli = new URL(
  "../../../test/cloud-agent-cli-0.1.1552.py",
  import.meta.url,
);

// P-249: a Dot connected to an earlier server picks up the new CLI and
// instructions without its member choosing Reconnect…
test("04 9-17: a connected Cloud Agent updates its CLI and instructions from the server", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-cloud-agent-update-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const a = await signup(host, "Owner", workspaceId, secret);
  await db.insert(models).values({
    workspaceId,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: a.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values({ channelId: general, userId: a.id });
  const registry = makeRegistry();
  const { invoke, origin, server } = await listenToCommands(
    t,
    db,
    registry,
    secret,
  );

  function computer(name) {
    const home = join(dir, name);
    const cli = join(dir, name + "-work-system");
    async function agent(args) {
      try {
        return JSON.parse(
          (
            await run("python3", [cli, ...args], {
              env: { PATH: process.env.PATH, HOME: home },
            })
          ).stdout,
        );
      } catch (error) {
        if (!error.stderr) throw error;
        throw Object.assign(new Error(error.stderr), {
          code: JSON.parse(error.stderr).error.code,
        });
      }
    }
    return { cli, home, agent };
  }

  // A Dot connected with the phase-1 CLI, which prints mentions as the
  // server sends them, reads the notice and how to update.
  const created = await invoke(a, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  assert.match(created.connection.instructions, /connect https:\/\/work/);
  assert.match(created.connection.instructions, /work-system done <requestId>/);
  assert.match(created.connection.instructions, /work-system react <threadId>/);
  const old = computer("old");
  await writeFile(old.cli, await readFile(phaseOneCli), { mode: 0o755 });
  await old.agent(["connect", origin, created.connection.code]);
  const before = await old.agent(["mentions"]);
  assert.deepEqual(before.mentions, []);
  assert.match(before.notice, /newer CLI and new instructions/);
  assert.ok(
    before.notice.includes(
      "curl -fsSL https://work.example.test" +
        cliPath +
        " -o ~/.local/bin/work-system",
    ),
  );
  assert.match(before.notice, /work-system instructions/);

  // Following the notice replaces the file with the server's CLI. Its first
  // mentions asks for the new instructions, once.
  const served = await fetch(origin + cliPath);
  assert.equal(await served.text(), cliScript);
  await writeFile(old.cli, cliScript, { mode: 0o755 });
  const updated = await old.agent(["mentions"]);
  assert.equal(updated.notice, undefined);
  assert.equal(updated.updated, undefined);
  assert.match(updated.instructionsChanged, /work-system instructions/);
  assert.equal(updated.cli, undefined);
  const read = await old.agent(["instructions"]);
  assert.match(read.instructions, /You are already connected/);
  assert.match(read.instructions, /followUp/);
  assert.match(read.instructions, /work-system done <requestId>/);
  assert.match(read.instructions, /request-merge/);
  assert.doesNotMatch(read.instructions, /connect https/);
  assert.equal((await old.agent(["mentions"])).instructionsChanged, undefined);

  // Renaming the Agent changes its instructions, and mentions says so.
  await invoke(a, "cloudAgent.update", {
    id: created.agent.id,
    alias: "Dotty",
  });
  assert.ok((await old.agent(["mentions"])).instructionsChanged);
  assert.match((await old.agent(["instructions"])).instructions, /"Dotty"/);
  assert.equal((await old.agent(["mentions"])).instructionsChanged, undefined);

  // A CLI that differs from the server's replaces itself and drops the notice.
  const requests = new Map();
  server.on("request", ({ url, headers }) => {
    requests.set(url, {
      userAgent: headers["user-agent"],
      authenticated: !!headers.authorization,
    });
  });
  await writeFile(old.cli, cliScript + "\n# older copy\n", { mode: 0o755 });
  const refreshed = await old.agent(["mentions"]);
  assert.ok(refreshed.updated);
  assert.equal(refreshed.notice, undefined);
  assert.equal(await readFile(old.cli, "utf8"), cliScript);
  assert.equal((await old.agent(["mentions"])).updated, undefined);

  // A Dot connected with the new CLI already has the pasted instructions.
  const second = await invoke(a, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Nova",
  });
  const fresh = computer("fresh");
  await writeFile(fresh.cli, cliScript, { mode: 0o755 });
  await fresh.agent(["connect", origin, second.connection.code]);
  assert.deepEqual(await fresh.agent(["status"]), {
    workspace: { id: workspaceId, name: "Cloud" },
    agent: { id: second.agent.id, alias: "Nova" },
    mcpUrl: "https://work.example.test/api/cloud-agents/mcp",
    authorized: false,
    subscriptions: [],
  });
  const quiet = await fresh.agent(["mentions"]);
  assert.deepEqual(Object.keys(quiet), ["mentions"]);

  // Proxies can reject the default Python-urllib signature before the
  // workspace receives the request. Only signed-in commands need a token.
  const userAgent = "Work-System-CLI/0.1";
  assert.deepEqual(requests.get("/api/commands/cloudAgent.connect"), {
    userAgent,
    authenticated: false,
  });
  assert.deepEqual(requests.get("/api/commands/cloudAgent.listMentions"), {
    userAgent,
    authenticated: true,
  });
  assert.deepEqual(requests.get(cliPath), { userAgent, authenticated: false });

  // The new CLI against a server without these fields keeps working.
  const older = makeRegistry();
  const list = older.commands.get("cloudAgent.listMentions");
  older.commands.set("cloudAgent.listMentions", {
    ...list,
    run: async (input, ctx) => ({
      mentions: (await list.run(input, ctx)).mentions,
    }),
  });
  older.commands.delete("cloudAgent.getInstructions");
  older.commands.delete("cloudAgent.deliveryStatus");
  const previous = await listenToCommands(t, db, older, secret);
  const config = JSON.parse(
    await readFile(join(fresh.home, ".work-system", "agent.json"), "utf8"),
  );
  await writeFile(
    join(fresh.home, ".work-system", "agent.json"),
    JSON.stringify({ ...config, server: previous.origin }),
  );
  assert.deepEqual(await fresh.agent(["mentions"]), { mentions: [] });
  await assert.rejects(fresh.agent(["instructions"]), { code: "unsupported" });
  await assert.rejects(fresh.agent(["status"]), { code: "unsupported" });
  assert.equal(await readFile(fresh.cli, "utf8"), cliScript);
});
