import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { legacyAgents } from "../native/legacy-agents.mjs";

test(".510 imports only agreeing snapshots for the bound registration and device", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "agent import "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = {
    origin: "https://one.invalid",
    workspaceId: "workspace",
    memberId: "member",
  };
  const other = { ...key, origin: "https://two.invalid" };
  const hash = (a) =>
    createHash("sha256").update(JSON.stringify(a)).digest("hex");
  // bindDirectory keys the directory by registration. Agents.connection also incorporates the device's directory.
  function connections(k, device = "a") {
    const path = join(
      root,
      device,
      hash([k.origin, k.workspaceId, k.memberId]),
    );
    return { codex: hash([path, "codex"]), claude: hash([path, "claude"]) };
  }
  const ids = connections(key);
  const agent = {
    connectionId: ids.codex,
    harness: "codex",
    model: "fixture",
    alias: "Fixture",
    prefix: "Code",
    efforts: ["low", "high"],
    defaultEffort: "low",
  };
  const selection = {
    connectionId: ids.codex,
    model: "fixture",
    effort: "high",
  };
  const storage = join(root, "WebsiteData");
  async function store(port, k, agents, choice) {
    const dir = join(storage, String(port), String(port));
    await mkdir(join(dir, "LocalStorage"), { recursive: true });
    const prefix = Buffer.from(
      "04000000016874747009000000013132372e302e302e3101",
      "hex",
    );
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16LE(port);
    const endpoint = Buffer.concat([prefix, bytes]);
    await writeFile(join(dir, "origin"), Buffer.concat([endpoint, endpoint]));
    const db = new DatabaseSync(
      join(dir, "LocalStorage", "localstorage.sqlite3"),
    );
    try {
      db.exec(
        "CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value BLOB)",
      );
      const set = db.prepare("INSERT OR REPLACE INTO ItemTable VALUES (?,?)");
      const list = JSON.stringify([
        "work-system",
        "local-agents",
        `http://127.0.0.1:${port}`,
        k.workspaceId,
        k.memberId,
      ]);
      set.run(list, Buffer.from(JSON.stringify(agents), "utf16le"));
      if (choice)
        set.run(
          list + ".selection",
          Buffer.from(JSON.stringify(choice), "utf16le"),
        );
    } finally {
      db.close();
    }
  }
  await store(32001, key, [agent], selection);
  const foreign = {
    ...agent,
    connectionId: connections(other).codex,
    alias: "Other remote",
  };
  await store(32002, other, [foreign]);
  assert.deepEqual(await legacyAgents(storage, key, ids), {
    agents: [agent],
    selection,
  });
  assert.deepEqual(await legacyAgents(storage, other, connections(other)), {
    agents: [foreign],
  });
  const otherMember = { ...key, memberId: "another member" };
  assert.equal(
    await legacyAgents(storage, otherMember, connections(otherMember)),
    null,
  );
  assert.equal(await legacyAgents(storage, key, connections(key, "b")), null);
  await store(32003, key, [agent], selection);
  assert.deepEqual(await legacyAgents(storage, key, ids), {
    agents: [agent],
    selection,
  });
  await store(32003, key, [agent], { ...selection, effort: "low" });
  assert.deepEqual(await legacyAgents(storage, key, ids), { agents: [agent] });
  await store(32003, key, [{ ...agent, alias: "Renamed" }]);
  assert.equal(await legacyAgents(storage, key, ids), null);
  await store(32003, key, []);
  assert.equal(await legacyAgents(storage, key, ids), null);
});
