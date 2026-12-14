import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";

export async function checkPhysicalRowEdit({
  a,
  b,
  base,
  scope,
  db,
  invoke,
  command,
  restart,
  relationOid,
  transport,
}) {
  const addr = { rdb: base.rdb, schema: base.schema, table: base.table };
  const original = { ...addr, branch: "original", local_changes: [] };
  const localScope = { ...scope, branch: "original" };
  const pending = () => command("local.data.getChanges", localScope);
  const page = (who, input) =>
    invoke(who, "table.rows", { ...input, includeEditSource: true });
  const select = (input, p, n = "1") => {
    const row = p.rows.find((r) => r.values.id === n);
    assert.ok(row.editStamp);
    return {
      ...input,
      relationOid: p.relationOid,
      row_key: row.rowKey,
      editStamp: row.editStamp,
    };
  };
  await db.$client`insert into public.people(id,name) values(2,'Another')`;
  const old = await invoke(a, "table.rows", original);
  assert(!("relationOid" in old));
  assert(old.rows.every((r) => !("editStamp" in r)));
  const first = await page(a, original);
  assert.equal(first.relationOid, relationOid);
  const selection = select(original, first);
  await assert.rejects(invoke(a, "row.beginEdit", selection), {
    code: "review_required",
  });
  await invoke(a, "rdb.update", { rdbId: base.rdb, require_review: false });
  await assert.rejects(invoke(b, "row.beginEdit", selection), {
    code: "conflict",
  });
  await assert.rejects(
    invoke(a, "row.beginEdit", { ...selection, branch: base.branch }),
    { code: "conflict" },
  );
  const obs = await invoke(a, "row.beginEdit", selection);
  const { editStamp, ...edit } = selection;
  const result = await invoke(a, "row.update", {
    ...edit,
    ...obs,
    values: { name: "Local only" },
  });
  await command("local.data.record", {
    ...localScope,
    requestId: postId(),
    baseHash: (await pending()).hash,
    changes: result.changes,
  });
  await restart();
  const snapshot = await pending();
  const staged = { ...original, local_changes: snapshot.changes };
  const replay = await page(a, staged);
  assert.equal(replay.relationOid, relationOid);
  const row = replay.rows.find((r) => r.values.id === "1");
  assert.equal(row.branch_status, "modified");
  assert.deepEqual(row.original_values, { name: "Existing" });
  assert.equal(row.values.name, "Local only");
  const again = await invoke(a, "row.beginEdit", select(staged, replay));
  assert.equal(again.originalRowId, obs.originalRowId);
  assert.equal(again.before.name.text, "Local only");
  const other = select(staged, replay, "2");
  assert.equal(
    (await invoke(a, "row.beginEdit", other)).before.name.text,
    "Another",
  );
  await assert.rejects(
    invoke(a, "row.beginEdit", { ...other, local_changes: [] }),
    { code: "conflict" },
  );
  for (const who of [a, b])
    assert.equal(
      (await page(who, original)).rows.find((r) => r.values.id === "1").values
        .name,
      "Existing",
    );
  const issue = { ...base, local_changes: [] };
  const prior = select(issue, await page(a, issue), "2");
  await db.$client.begin(async (c) => {
    await c`delete from public.people where id=2`;
    await c`insert into public.people(id,name) values(2,'Another')`;
  });
  for (const stale of [prior, other])
    await assert.rejects(invoke(a, "row.beginEdit", stale), {
      code: "conflict",
    });
  const fresh = await invoke(
    a,
    "row.beginEdit",
    select(issue, await page(a, issue), "2"),
  );
  assert.ok(fresh.originalRowId);
  const member = select(original, await page(b, original));
  await invoke(b, "rdb.leave", { rdbId: base.rdb });
  await assert.rejects(invoke(b, "row.beginEdit", member), {
    code: "forbidden",
  });
  await invoke(b, "rdb.join", { rdbId: base.rdb });
  assert.equal((await pending()).hash, snapshot.hash);
  const session = await a.signInAgain(transport.origin);
  await assert.rejects(invoke(session, "row.beginEdit", selection), {
    code: "conflict",
  });
  const originalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const dir = await mkdtemp(join(tmpdir(), "physical-row-second-device-"));
  const otherDevice = new Runtime();
  try {
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
    await otherDevice.parent({
      type: "bind",
      accountId: a.id,
      workspaceId: base.rdb,
      serverOrigin: transport.origin,
      sessionCookie: session.state.headers.get("cookie"),
    });
    const clean = await otherDevice.command(
      "local.data.getChanges",
      localScope,
    );
    assert.deepEqual(clean.changes, []);
    const otherInput = { ...original, local_changes: clean.changes };
    const otherPage = await page(session, otherInput);
    assert.equal(
      otherPage.rows.find((r) => r.values.id === "1").values.name,
      "Existing",
    );
    assert.equal(
      (await invoke(session, "row.beginEdit", select(otherInput, otherPage)))
        .before.name.text,
      "Existing",
    );
  } finally {
    otherDevice.close();
    process.env.WORK_SYSTEM_LOCAL_DATA_DIR = originalDir;
    await rm(dir, { recursive: true, force: true });
  }
  assert.equal((await pending()).hash, snapshot.hash);
  const oldOidPage = select(original, await page(a, original), "2");
  await db.$client`alter table public.people rename to moved_people`;
  try {
    await db.$client`create table public.people (like public.moved_people including all)`;
    await db.$client`insert into public.people(id,name) values(2,'Another')`;
    await assert.rejects(invoke(a, "row.beginEdit", oldOidPage), {
      code: "conflict",
    });
  } finally {
    await db.$client`drop table public.people`;
    await db.$client`alter table public.moved_people rename to people`;
  }
}
