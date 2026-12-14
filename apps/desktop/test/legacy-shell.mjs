import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { legacyShell } from "../native/legacy-shell.mjs";
import {
  removeShell,
  restoreShell,
  saveShell,
} from "../native/shell-state.mjs";

test("f27 imports only the signed-in account's last loopback layout, once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "desktop-layout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
  process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = join(root, "saved");
  t.after(() => {
    if (previous === undefined)
      delete process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
    else process.env.WORK_SYSTEM_DESKTOP_STATE_DIR = previous;
  });
  const storage = join(root, "WebsiteData");
  const origin = "https://test.invalid";
  const key = 'work-system:shell:v1:["workspace","member"]';
  const other = 'work-system:shell:v1:["workspace","other"]';
  const layout = (id) =>
    JSON.stringify({ focus: id, frames: { [id]: {} }, tabs: [{ id }] });
  async function writeOrigin(name, port, time, rowKey, value, loopback = true) {
    const folder = join(storage, name, name);
    await mkdir(join(folder, "LocalStorage"), { recursive: true });
    const prefix = Buffer.from(
      "04000000016874747009000000013132372e302e302e3101",
      "hex",
    );
    const endpoint = Buffer.concat([prefix, Buffer.from([port, 50])]);
    if (!loopback) endpoint[5] = 0;
    await writeFile(
      join(folder, "origin"),
      Buffer.concat([endpoint, endpoint]),
    );
    const file = join(folder, "LocalStorage/localstorage.sqlite3");
    const db = new DatabaseSync(file);
    try {
      db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
      db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
        rowKey,
        Buffer.from(value, "utf16le"),
      );
    } finally {
      db.close();
    }
    await utimes(file, time, time);
  }
  await writeOrigin("first", 1, 1, key, layout("old"));
  await writeOrigin("latest", 2, 2, key, layout("selected"));
  await writeOrigin("other", 3, 3, other, layout("hidden"));
  await writeOrigin("unrelated-origin", 4, 4, key, layout("wrong"), false);
  assert.deepEqual(await legacyShell(key, storage), {
    key,
    value: layout("selected"),
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, origin + "/api/commands/me.get");
    return init.headers.cookie === "signed-in"
      ? Response.json({
          workspace: { id: "workspace" },
          member: { id: "member" },
        })
      : new Response(null, { status: 401 });
  });
  const restore = (cookie = "signed-in", slot = "legacy") =>
    restoreShell(origin, slot, cookie, storage);
  assert.equal(await restore("signed-out"), null);
  assert.equal(await restore("signed-in", "new-slot"), null);
  assert.deepEqual(await restore(), { key, value: layout("selected") });
  await writeOrigin("late", 5, 5, key, layout("stale"));
  assert.deepEqual(await restore(), { key, value: layout("selected") });
  await saveShell(origin, "legacy", "signed-in", { [key]: layout("new") });
  assert.deepEqual(await restore(), { key, value: layout("new") });
  const peerSlot = "second-slot";
  const peerLayout = JSON.stringify({
    tabs: [{ id: "b1" }, { id: "b2" }],
    focus: "b2",
    frames: {
      b2: {
        entries: [
          { kind: "channel", id: "b" },
          { kind: "thread", id: "r" },
        ],
        index: 1,
      },
    },
  });
  await saveShell(
    origin,
    peerSlot,
    "signed-in",
    { [other]: "unrelated", [key]: peerLayout },
    undefined,
    true,
  );
  await assert.rejects(
    saveShell(
      origin,
      "legacy",
      "signed-out",
      { [key]: peerLayout },
      undefined,
      true,
    ),
  );
  await assert.rejects(
    saveShell(
      origin,
      "legacy",
      "signed-in",
      { [other]: peerLayout },
      undefined,
      true,
    ),
  );
  assert.deepEqual(await restore(), { key, value: layout("new") });
  assert.deepEqual(await restore("signed-in", peerSlot), {
    key,
    value: peerLayout,
  });
  await removeShell(origin, "legacy");
  assert.equal(await restore(), null);
});
