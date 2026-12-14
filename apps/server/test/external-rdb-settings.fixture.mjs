import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { makeRegistry } from "../src/commands.ts";
import { signup } from "./directory-session.fixture.mjs";
import { subscribe } from "./external-rdb-members.fixture.mjs";

export async function exerciseExternalSettings(
  t,
  {
    host,
    secret,
    invoke,
    workspaceId,
    rdbId,
    reader,
    doc,
    owner,
    visitor,
    foreign,
  },
) {
  const pg = host.db.$client;
  const workspaceAdmin = await signup(
    host,
    "WorkspaceAdmin",
    workspaceId,
    secret,
  );
  const admin = await signup(host, "DbAdmin", workspaceId, secret);
  const member = await signup(host, "DbMember", workspaceId, secret);
  await pg`update work_system_internal.ws_member set role='member' where id in (${admin.id},${member.id})`;
  const update = (actor, patch) =>
    invoke(actor, "rdb.update", { rdbId, ...patch });
  const get = (who) => invoke(who, "rdb.get", { rdbId });
  const list = async () =>
    (await invoke(visitor, "rdb.list", { includeExternal: true })).rdbs.find(
      (r) => r.id === rdbId,
    );
  const role = (value) =>
    invoke(owner, "rdb.setMemberRole", {
      rdbId,
      memberId: admin.id,
      role: value,
    });
  const stored = async () =>
    (
      await pg`select md5(connection) as seal, included_schemas, name, checked_at, can_write, require_review from work_system_internal.external_rdb where id=${rdbId}`
    )[0];
  const initial = await stored();
  const forbidden = { code: "forbidden", status: 403 };
  const missing = { code: "not_found", status: 404 };
  const change = {
    visibility: "private",
    display_name: "Restricted inventory",
  };
  await invoke(owner, "rdb.addMembers", {
    rdbId,
    memberIds: [admin.id, member.id],
  });
  await role("admin");
  await assert.rejects(update(foreign, change), missing);
  // A workspace owner without a database role is still a public reader.
  for (const who of [visitor, workspaceAdmin, member])
    await assert.rejects(update(who, change), forbidden);
  assert.equal(
    (await update(owner, { display_name: " Inventory " })).changed,
    true,
  );
  assert.equal((await list()).display_name, "Inventory");
  assert.equal(
    (await update(owner, { display_name: "Inventory", visibility: "public" }))
      .changed,
    false,
  );
  const registry = makeRegistry();
  const agent = {
    db: host.db,
    actor: {
      workspaceId,
      memberId: admin.id,
      agentId: "fixture",
      role: "member",
    },
  };
  const preview = registry.agentActions.get("rdb.update");
  const input = { rdbId, ...change };
  assert.deepEqual(await preview(input, agent), {
    requiresApproval: true,
    effect: { command: "rdb.update", input },
  });
  for (const handle of [preview, registry.commands.get("rdb.update").run])
    await assert.rejects(
      handle({ ...input, connection: reader }, agent),
      forbidden,
    );
  const target = { rdb: rdbId, schema: "sales", table: "orders" };
  const post = await invoke(owner, "thread.create", {
    data_channel: target,
    body: `InventoryCheck [@Visitor](member://${visitor.id}) [@Member](member://${member.id})`,
  });
  const channel = { channelId: post.channelId };
  const thread = { threadId: post.id };
  const mentioned = async (who) =>
    (await invoke(who, "notification.list", {})).some(
      (n) => n.thread.id === post.id,
    );
  const search = async () =>
    (await invoke(visitor, "search.threads", { query: "InventoryCheck" }))
      .results.length;
  assert.ok(await mentioned(visitor));
  assert.equal(await search(), 1);
  const query = async () =>
    invoke(visitor, "data.query", {
      rdb: rdbId,
      sql: "select id from sales.orders order by id",
      query_id: (await pg`select uuidv7() as id`)[0].id,
      limit: 10,
    });
  assert.equal((await query()).rows.length, 3);
  const cached = await doc.read(visitor);
  assert.equal((await doc.read(visitor)).resultAt, cached.resultAt);
  const [lost, retained] = await subscribe(t, host, secret, [visitor, member]);
  assert.equal((await update(admin, change)).changed, true);
  assert.equal((await update(admin, change)).changed, false);
  assert.equal(await list(), undefined);
  const revoked =
    await pg`select audience->>'id' as id from work_system_internal.ws_event
    where type='rdb.accessRevoked' and payload->>'rdbId'=${rdbId}`;
  assert.deepEqual(
    revoked.map((row) => row.id).sort(),
    [visitor.id, workspaceAdmin.id].sort(),
  );
  assert.equal(await search(), 0);
  assert.equal(await mentioned(visitor), false);
  assert.ok(await mentioned(member));
  for (const [cmd, args] of [
    ["rdb.get", { rdbId }],
    ["rdb.update", input],
    ["rdb.listMembers", { rdbId }],
    ["table.rows", target],
    ["table.describe", target],
    ["dataChannel.get", target],
    ["channel.get", channel],
    ["thread.listInChannel", channel],
    ["thread.get", thread],
    ["channel.markRead", channel],
    ["thread.markRead", thread],
  ])
    await assert.rejects(invoke(visitor, cmd, args), missing, cmd);
  await assert.rejects(doc.read(visitor), missing);
  await assert.rejects(query(), missing);
  await assert.rejects(get(workspaceAdmin), missing);
  const unread = await invoke(visitor, "unread.getSummary", {});
  assert.ok(!unread.unreadChannelIds.includes(post.channelId));
  assert.ok(!unread.unreadThreadIds.includes(post.id));
  assert.ok(
    !unread.channels.some((entry) => entry.channelId === post.channelId),
  );
  for (const who of [owner, admin, member]) {
    const summary = await get(who);
    assert.equal(summary.display_name, change.display_name);
    assert.equal(summary.visibility, "private");
    assert.ok(!("connection" in summary));
    assert.equal((await invoke(who, "table.rows", target)).rows.length, 3);
  }
  await update(owner, { display_name: "Hidden stock" });
  // Bound both streams with an independent public event before restoring access.
  await invoke(visitor, "rdb.update", {
    rdbId: workspaceId,
    display_name: "Public marker",
  });
  await until(async () =>
    [lost, retained].every((messages) =>
      messages.some((e) => e.payload?.display_name === "Public marker"),
    ),
  );
  const events = (messages) =>
    messages
      .filter((e) => e.payload?.rdbId === rdbId)
      .map((e) => [e.type, e.payload]);
  assert.deepEqual(events(lost), [["rdb.accessRevoked", { rdbId }]]);
  assert.deepEqual(events(retained), [
    ["rdb.updated", input],
    ["rdb.updated", { rdbId, display_name: "Hidden stock" }],
  ]);
  assert.equal(
    (await update(owner, { visibility: "public", display_name: "Warehouse" }))
      .changed,
    true,
  );
  await until(async () =>
    events(lost).some(
      ([type, payload]) =>
        type === "rdb.updated" && payload.visibility === "public",
    ),
  );
  assert.equal((await list()).my_role, null);
  assert.equal(await search(), 1);
  assert.equal(await mentioned(visitor), false);
  assert.equal((await doc.read(visitor)).rows.length, 3);
  assert.equal((await query()).rows.length, 3);
  await invoke(visitor, "channel.markRead", channel);
  assert.ok((await invoke(visitor, "channel.get", channel)).lastReadAt);
  assert.deepEqual(await stored(), initial);

  // Queue a role loss and then a settings change on the same registration.
  // The second request must recheck the roster after taking the lock.
  let demotion, pending;
  await pg.begin(async (tx) => {
    await tx`select id from work_system_internal.external_rdb where id=${rdbId} for update`;
    const waiting = async () =>
      (
        await tx`select count(distinct pid)::int n from pg_locks
      where not granted and pid in (select pid from pg_locks
        where relation='work_system_internal.external_rdb'::regclass)`
      )[0].n;
    demotion = role("member");
    await until(async () => (await waiting()) === 1);
    pending = assert.rejects(update(admin, change), forbidden);
    await until(async () => (await waiting()) === 2);
  });
  await Promise.all([demotion, pending]);
  await assert.rejects(preview(input, agent), forbidden);
  assert.equal((await list()).display_name, "Warehouse");
  // Visibility, schema selection and review policy can also be saved together.
  const combined = { ...change, require_review: false, included_schemas: [] };
  assert.equal((await update(owner, combined)).require_review, false);
  assert.deepEqual((await get(member)).included_schemas, []);
  await assert.rejects(get(visitor), missing);
  await update(owner, {
    display_name: "Warehouse",
    visibility: "public",
    require_review: true,
    included_schemas: ["sales"],
  });
  assert.equal((await stored()).seal, initial.seal);
}
async function until(condition) {
  const end = Date.now() + 5000;
  while (!(await condition())) {
    assert.ok(Date.now() < end, "expected event or lock did not arrive");
    await delay(15);
  }
}
