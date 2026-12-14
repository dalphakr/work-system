import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models } from "@work-system/db/schema/account";
import { openWriteOverlay } from "@work-system/db/write-overlay";
import { makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { listenToCommands } from "./command-http.fixture.mjs";
import { signup } from "./directory-session.fixture.mjs";

const yaml = `base: public.orders
date: placed
dimensions:
  day: placed
metrics:
  revenue:
    sql: sum(amount)
    label: Revenue
    description: Paid orders
`;
const rev = (sql) => yaml.replace("sum(amount)", sql);

async function metricFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "metric-views-"));
  const host = await openDatabase(dir, undefined, { release: "b".repeat(40) });
  const overlay = await openWriteOverlay();
  const { db } = host;
  const pg = db.$client;
  const secret = randomBytes(32).toString("hex");
  const [{ id: rdb }] = await pg`
    insert into work_system_internal.ws_workspace(name) values ('Metric QA') returning id
  `;
  const runtime = new QueryRuntime(
    host.userSql,
    rdb,
    "qa",
    new AbortController().signal,
  );
  t.after(async () => {
    try {
      await runtime.drainForMaintenance();
      await overlay.close();
      await host.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  runtime.activateVerifiedGeneration("qa");
  const a = await signup(host, "MetricsOwner", rdb, secret);
  const b = await signup(host, "MetricsMember", rdb, secret);
  await db.insert(models).values({
    workspaceId: rdb,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Local",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  await pg`update work_system_internal.ws_member set role='owner' where id=${a.id}`;
  await pg`update work_system_internal.ws_member set role='member' where id=${b.id}`;
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`create table public.orders (id bigint primary key, placed date, amount numeric)`;
    await tx`insert into public.orders values (1, '2026-11-30', 9)`;
  });
  let available = false;
  const registry = makeRegistry(host.userSql.available, () => available ? runtime : undefined, overlay);
  const setAvailable = (value) => { available = value; };
  setAvailable(true);
  const transport = await listenToCommands(t, db, registry, secret);
  const { invoke } = transport;
  const owner = await a.signInAgain(transport.origin);
  const member = await b.signInAgain(transport.origin);
  const input = { rdb, branch: "original", local_changes: [], name: "Orders" };
  return { a: owner, b: member, invoke, transport, pg, rdb, input, setAvailable };
}

test("MT-02/07 calculates on-device and persists the definition only in an authorized apply", async (t) => {
  const { a, b, invoke, transport, pg, rdb, input } = await metricFixture(t);
  const save = (who, source = yaml, extras) =>
    invoke(who, "metricView.save", { ...input, ...extras, yaml: source });
  await assert.rejects(save(a), { code: "review_required", status: 409 });
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  await assert.rejects(save(b), { code: "forbidden", status: 403 });
  await invoke(b, "rdb.join", { rdbId: rdb });
  const invalid = await fetch(
    `${transport.origin}/api/commands/metricView.save`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: b.state.headers.get("cookie"),
      },
      body: JSON.stringify({ ...input, yaml: rev("sum(missing)") }),
    },
  );
  assert.equal(invalid.status, 400);
  const { error } = await invalid.json();
  assert.equal(error.code, "invalid_input");
  assert.match(error.details.validationErrors[0], /metrics\.revenue\.sql/);
  await assert.rejects(
    save(b, rev('"{revenue}"')),
    /Circular metric reference/,
  );
  const preview = await save(b);
  assert.deepEqual(preview.changes, [
    {
      op: "metric_view",
      targetKind: "metric_view",
      rdbId: rdb,
      branch: "original",
      name: "Orders",
      before: null,
      after: { yaml },
    },
  ]);
  const stored = () => pg`
    select name, yaml, updated_by from work_system_internal.metric_views order by name
  `;
  assert.deepEqual(Array.from(await stored()), []);
  async function applyInput(who, ...changes) {
    const [{ id }] = await pg`select uuidv7() id`;
    const targets =
      await pg`select uuidv7() id from generate_series(1, ${changes.length}::int)`;
    return {
      rdb,
      requestId: id,
      dataChanges: changes.map(({ branch, ...c }, seq) => ({
        ...c,
        id: randomUUID(),
        seq,
        targetId: targets[seq].id,
        version: 1,
        recordedBy: who.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
      })),
    };
  }
  const apply = (who, request) => invoke(who, "data.apply", request);
  const invalidChange = {
    ...preview.changes[0],
    after: { yaml: rev("sum(missing)") },
  };
  await assert.rejects(apply(b, await applyInput(b, invalidChange)), {
    code: "invalid_input",
    status: 400,
  });
  assert.equal((await stored()).length, 0);
  const request = await applyInput(b, preview.changes[0]);
  const [result, duplicateRequest] = await Promise.all([
    apply(b, request),
    apply(b, request),
  ]);
  assert.deepEqual(duplicateRequest, result);
  assert.equal(result.state, "applied");
  assert.deepEqual(result.accepted, [
    { id: request.dataChanges[0].id, version: 1 },
  ]);
  assert.deepEqual(await apply(b, request), result);
  assert.deepEqual(await invoke(b, "data.getApplyReceipt", request), {
    receipt: result,
  });
  assert.deepEqual(Array.from(await stored()), [
    { name: "Orders", yaml, updated_by: b.id },
  ]);
  assert.deepEqual((await invoke(a, "dataHistory.list", { rdb })).items, [
    result.history,
  ]);
  await assert.rejects(
    save(a, yaml, { name: "Copy" }),
    /A metric named revenue already exists/,
  );
  const validFirst = {
    ...preview.changes[0],
    name: "Other",
    after: { yaml: yaml.replace("revenue:", "other:") },
  };
  const stale = await applyInput(a, validFirst, {
    ...preview.changes[0],
    name: "Copy",
  });
  const conflict = await apply(a, stale);
  assert.equal(conflict.state, "conflicts");
  assert.match(
    conflict.conflicts[0].reason,
    /A metric named revenue already exists/,
  );
  assert.equal((await stored()).length, 1);
  const [{ n }] =
    await pg`select count(*)::int as n from work_system_internal.ws_event where type='metricView.updated'`;
  assert.equal(n, 1);

  const deletion = await invoke(a, "metricView.delete", input);
  assert.equal(deletion.changes[0].after, null);
  assert.equal(
    (await apply(a, await applyInput(a, deletion.changes[0]))).state,
    "applied",
  );
  assert.equal((await stored()).length, 0);
  assert.deepEqual(await invoke(a, "metricView.delete", input), {
    changes: [],
  });
  await invoke(b, "rdb.leave", { rdbId: rdb });
  await pg`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  await assert.rejects(save(b), { code: "not_found", status: 404 });
  await assert.rejects(apply(b, request), { code: "not_found", status: 404 });
  for (const role of ["ws_sql_reader", "ws_sql_writer"]) {
    await assert.rejects(
      pg.begin(async (tx) => {
        await tx`set local role ${tx(role)}`;
        await tx`select * from work_system_internal.metric_views`;
      }),
      { code: "42501" },
    );
  }
});

test("Integrated Table comments and Metric View proposals follow the active SQL generation", async (t) => {
  const { a, rdb, input, invoke, setAvailable, pg } = await metricFixture(t);
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  const comment = () => invoke(a, "comment.set", {
    rdb, branch: "original", schema: "public", table: "orders",
    local_changes: [], description: "Proposed orders description",
  });
  const metric = () => invoke(a, "metricView.save", { ...input, yaml });
  const table = {
    rdb, branch: "original", schema: "public", table: "orders", local_changes: [],
  };
  const renameTable = () => invoke(a, "table.rename", { ...table, newName: "sales" });
  const renameColumn = () => invoke(a, "table.alter", {
    ...table, column: "amount", newName: "total",
  });
  const addColumn = () => invoke(a, "table.alter", {
    ...table, addColumn: { name: "segment", type: "text" },
  });
  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.orders add column note text default 'kept'`;
  });
  const dropColumn = () => invoke(a, "table.alter", { ...table, dropColumn: "note" });
  for (const active of [false, true, false]) {
    setAvailable(active);
    if (active) {
      assert.equal((await comment()).changes[0].after.description, "Proposed orders description");
      assert.equal((await metric()).changes[0].after.yaml, yaml);
      assert.equal((await renameTable()).changes[0].after.name, "sales");
      assert.equal((await renameColumn()).changes[0].after.name, "total");
      assert.equal((await addColumn()).changes[0].after.column.name, "segment");
      assert.equal((await dropColumn()).changes[0].keptValues.rows[0].values.note, "kept");
    } else {
      await assert.rejects(comment(), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(metric(), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(renameTable(), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(renameColumn(), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(addColumn(), { code: "rdb_unavailable", status: 503 });
      await assert.rejects(dropColumn(), { code: "rdb_unavailable", status: 503 });
    }
  }
  assert.deepEqual((await pg`select note from public.orders order by id`).map((r) => r.note), ["kept"]);
  const [row] = await pg`select obj_description('public.orders'::regclass, 'pg_class') as description`;
  assert.equal(row.description, null);
  assert.equal((await pg`select to_regclass('public.sales') is null as absent`)[0].absent, true);
  assert.equal((await pg`select amount::text as amount from public.orders where id = 1`)[0].amount, "9");
  const [original] = await pg`select exists(select from pg_attribute
    where attrelid='public.orders'::regclass and attname='segment' and not attisdropped) as has_segment`;
  assert.equal(original.has_segment, false);
  assert.equal((await pg`select id from work_system_internal.metric_views`).length, 0);
});

test("MT-06/08 lists and reads only the current RDB's visible definitions", async (t) => {
  const { a, b, invoke, pg, rdb, input, setAvailable } = await metricFixture(t);
  const list = (who, scope = {}) => invoke(who, "metric.list", scope);
  const get = (who, scope = {}) =>
    invoke(who, "metricView.get", { ...input, ...scope });
  const missing = { code: "not_found", status: 404 };
  assert.deepEqual(await list(a), { metrics: [] });
  assert.deepEqual(await list(b, { rdb }), { metrics: [] });
  await assert.rejects(get(a), missing);
  await assert.rejects(get(b), missing);
  const [{ id: foreign }] = await pg`
    insert into work_system_internal.ws_workspace(name, singleton) values ('Other RDB', false) returning id
  `;
  await pg`insert into work_system_internal.metric_views (id, workspace_id, rdb_id, name, yaml)
    values (${randomUUID()}::uuid, ${foreign}::uuid, ${foreign}::uuid, 'Hidden orders', ${yaml})`;
  await assert.rejects(list(b, { rdb: foreign }), missing);
  await assert.rejects(
    get(a, { rdb: foreign, name: "Hidden orders" }),
    missing,
  );

  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  const {
    changes: [draft],
  } = await invoke(a, "metricView.save", { ...input, yaml });
  const { branch, ...fields } = draft;
  const [{ request, target }] =
    await pg`select uuidv7() request, uuidv7() target`;
  const change = {
    ...fields,
    id: randomUUID(),
    seq: 1,
    targetId: target,
    version: 1,
    recordedBy: a.id,
    recordedAgent: null,
    recordedAt: new Date().toISOString(),
  };
  setAvailable(false);
  assert.equal((await get(a, { local_changes: [change] })).validation, "unavailable");
  setAvailable(true);
  const local = await get(a, { local_changes: [change] });
  assert.equal(local.yaml, yaml);
  assert.equal(local.validation, "valid");
  assert.equal(local.definition.metrics[0].sql, "sum(amount)");
  const inline = yaml.replace(
    "base: public.orders",
    "base_sql: SELECT amount, placed FROM public.orders",
  );
  const alternate = await get(a, {
    local_changes: [{ ...change, after: { yaml: inline } }],
  });
  assert.equal(alternate.validation, "valid");
  assert.equal(
    alternate.definition.baseSql,
    "SELECT amount, placed FROM public.orders",
  );
  assert.deepEqual(await list(a), { metrics: [] });
  await assert.rejects(get(b), missing);
  await assert.rejects(get(b, { local_changes: [change] }), {
    code: "forbidden",
    status: 403,
  });
  const saved = await invoke(a, "data.apply", {
    rdb,
    requestId: request,
    dataChanges: [change],
  });
  assert.equal(saved.state, "applied");
  const expected = {
    metrics: [
      {
        rdbId: rdb,
        viewName: "Orders",
        name: "revenue",
        label: "Revenue",
        description: "Paid orders",
      },
    ],
  };
  for (const who of [a, b]) {
    assert.deepEqual(await list(who), expected);
    assert.deepEqual(await list(who, { rdb: "workspace" }), expected);
    assert.deepEqual(await get(who), local);
    assert.deepEqual(await get(who), { ...local, errors: [] });
  }
  const query = async (who, extra = {}) => {
    const [{ id }] = await pg`select uuidv7() id`;
    return invoke(who, "metric.query", {
      rdb,
      query_id: id,
      metrics: ["revenue"],
      branch: "original",
      local_changes: [],
      ...extra,
    });
  };
  setAvailable(false);
  await assert.rejects(query(a), { code: "rdb_unavailable", status: 503 });
  setAvailable(true);
  for (const who of [a, b]) {
    const read = await query(who, { dimensions: ["day"] });
    assert.deepEqual(read.rows, [["2026-11-30", "9"]]);
    assert.deepEqual(
      read.columns.map((c) => c.name),
      ["day", "revenue"],
    );
    const bucket = await query(who, {
      date_grain: "month",
      period: { from: "2026-11-01", to: "2026-12-01" },
      filters: [{ dimension: "day", op: "eq", value: "2026-11-30" }],
    });
    assert.deepEqual(bucket.rows, [["2026-11-01 00:00:00", "9"]]);
    const empty = await query(who, {
      period: { from: "2026-11-01", to: "2026-11-30" },
    });
    assert.deepEqual(empty.rows, [[null]]);
  }
  await pg`update work_system_internal.ws_session set last_used_at=now()-interval '2 minutes' where user_id=${a.id}`;
  const [{ id: running }] = await pg`select uuidv7() id`;
  await pg.begin(async (tx) => {
    await tx`lock table public.orders in access exclusive mode`;
    const result = query(a, { query_id: running }).then(
      () => null,
      (error) => error,
    );
    let waiting = false;
    for (let i = 0; i < 150; i++) {
      const [lock] =
        await tx`select exists(select from pg_locks where relation='public.orders'::regclass and not granted) as waiting`;
      if (lock.waiting) {
        waiting = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    const cancelled = invoke(a, "data.cancel", { query_id: running });
    let timer;
    try {
      await Promise.race([
        cancelled,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Cancellation waited for the session row")),
            3000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const error = await result;
    assert.equal(error?.code, "query_cancelled");
    assert.ok(waiting, "the reader reached the locked relation");
  });
  assert.deepEqual(await get(a, { local_changes: [change] }), local);

  await invoke(b, "rdb.join", { rdbId: rdb });
  await pg`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  assert.deepEqual(await list(b, { rdb }), expected);
  await invoke(b, "rdb.leave", { rdbId: rdb });
  assert.deepEqual(await list(b), { metrics: [] });
  await assert.rejects(list(b, { rdb }), missing);
  await assert.rejects(get(b), missing);
  await assert.rejects(query(b), missing);
  assert.deepEqual(await list(a), expected);

  await pg.begin(async (tx) => {
    await tx`set local role ws_sql_writer`;
    await tx`alter table public.orders drop column amount`;
  });
  const broken = await get(a);
  assert.equal(broken.validation, "invalid");
  await assert.rejects(query(a), { code: "invalid_input", status: 400 });
  assert.match(broken.errors[0], /metrics\.revenue\.sql/);
  assert.equal(broken.yaml, yaml);
  assert.deepEqual(await list(a), expected);
});

test("DC-01/02/03 and MT-04 resolve one original Metric View channel without creating it on read", async (t) => {
  const { a, b, invoke, pg, rdb, input } = await metricFixture(t);
  const address = { rdb, metric_view: input.name };
  const missing = { code: "not_found", status: 404 };
  const get = (who, target = address) => invoke(who, "dataChannel.get", target);
  const post = (who, data_channel, body, extra = {}) =>
    invoke(who, "thread.create", { data_channel, body, ...extra });
  const channels = () => pg`
    select id, name, metric_view_id
    from work_system_internal.channels where type = 'metric_view'
  `;
  const definitionId = async () => {
    const [view] = await pg`
      select id from work_system_internal.metric_views
      where workspace_id = ${rdb} and name = ${input.name}
    `;
    return view?.id;
  };
  const applyDefinition = async (operation) => {
    const {
      changes: [change],
    } = await invoke(
      a,
      operation,
      operation === "metricView.save" ? { ...input, yaml } : input,
    );
    const { branch, ...payload } = change;
    const [{ request, target }] =
      await pg`select uuidv7() request, uuidv7() target`;
    const result = await invoke(a, "data.apply", {
      rdb,
      requestId: request,
      dataChanges: [
        {
          ...payload,
          id: randomUUID(),
          targetId: target,
          seq: 0,
          version: 1,
          recordedBy: a.id,
          recordedAgent: null,
          recordedAt: new Date().toISOString(),
        },
      ],
    });
    assert.equal(result.state, "applied");
  };

  await assert.rejects(get(b), missing);
  await assert.rejects(post(a, address, "Before a definition exists"), missing);
  await assert.rejects(get(a, { ...address, schema: "public" }), {
    status: 400,
  });
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  await applyDefinition("metricView.save");
  const originalDefinition = await definitionId();
  assert.ok(originalDefinition);
  for (const who of [a, b]) {
    const empty = await get(who);
    assert.equal(empty.channelId, null);
    assert.equal(empty.canPost, who === a);
    assert.equal(empty.threadCount, 0);
    assert.deepEqual(
      empty.parents.map(({ kind, channelId }) => [kind, channelId]),
      [["rdb", null]],
    );
  }
  assert.equal((await channels()).length, 0);
  await assert.rejects(post(b, address, "A non-member cannot post"), {
    status: 403,
  });
  assert.equal((await channels()).length, 0);

  const firstId = randomUUID();
  const [first, replay] = await Promise.all([
    post(a, address, "Published metric comment", { id: firstId }),
    post(a, { ...address, rdb: "workspace" }, "Published metric comment", {
      id: firstId,
    }),
  ]);
  assert.equal(first.id, firstId);
  assert.equal(replay.channelId, first.channelId);
  const [channel] = await channels();
  assert.deepEqual(channel, {
    id: first.channelId,
    name: input.name,
    metric_view_id: originalDefinition,
  });
  const parent = (await get(b)).parents[0].channelId;
  assert.ok(parent);
  const parentPage = (who, subChannels) =>
    invoke(who, "thread.listInChannel", { channelId: parent, subChannels });
  const room = (who, channelId) => invoke(who, "channel.get", { channelId });
  const thread = (who, id) => invoke(who, "thread.get", { threadId: id });
  assert.equal((await room(b, first.channelId)).type, "metric_view");
  assert.equal((await room(b, parent)).unreadCount, 0);
  assert.deepEqual(
    (await parentPage(b, "events")).events.map((e) => [
      e.threadId,
      e.sourceChannelName,
    ]),
    [[firstId, input.name]],
  );
  assert.deepEqual((await parentPage(b, "threads")).threads[0].subChannel, {
    name: input.name,
    type: "metric_view",
    canPost: false,
  });
  assert.deepEqual((await parentPage(b, "hidden")).threads, []);

  await invoke(b, "rdb.join", { rdbId: rdb });
  const reply = await invoke(b, "thread.create", {
    channelId: first.channelId,
    parentThreadId: firstId,
    body: "A member can reply",
  });
  assert.equal(reply.channelId, first.channelId);
  assert.equal(
    (await parentPage(b, "threads")).threads[0].subChannel.canPost,
    true,
  );
  const privatePost = await post(a, address, "Private Metric View comment", {
    visibility: "private",
  });
  assert.equal((await get(a)).threadCount, 2);
  assert.equal((await get(b)).threadCount, 1);
  await assert.rejects(thread(b, privatePost.id), missing);
  assert.deepEqual(
    (await parentPage(b, "events")).events.map((e) => e.threadId),
    [firstId],
  );

  await applyDefinition("metricView.delete");
  assert.equal(await definitionId(), undefined);
  assert.equal((await get(b)).channelId, first.channelId);
  assert.equal((await thread(b, firstId)).thread.channelId, first.channelId);
  await applyDefinition("metricView.save");
  const newDefinition = await definitionId();
  assert.ok(newDefinition && newDefinition !== originalDefinition);
  assert.equal((await get(b)).threadCount, 1);
  const reopened = await post(
    b,
    address,
    "Original discussion after recreation",
  );
  assert.equal(reopened.channelId, first.channelId);
  assert.deepEqual(Array.from(await channels()), [
    { ...channel, metric_view_id: newDefinition },
  ]);

  await pg`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  await invoke(b, "rdb.leave", { rdbId: rdb });
  await assert.rejects(get(b), missing);
  await assert.rejects(room(b, first.channelId), missing);
  await assert.rejects(thread(b, firstId), missing);
  await assert.rejects(parentPage(b, "events"), missing);
  assert.equal((await get(a)).threadCount, 3);
  assert.equal(
    (await thread(a, firstId)).thread.body,
    "Published metric comment",
  );
});

test("10.5 posted Metrics bind stored declarations, current readers and late results", async (t) => {
  const { a, b, pg, rdb, input, invoke } = await metricFixture(t);
  const nextId = async () => (await pg`select uuidv7() as id`)[0].id;
  await invoke(a, "rdb.update", { rdbId: rdb, require_review: false });
  const {
    changes: [draft],
  } = await invoke(a, "metricView.save", { ...input, yaml });
  const { branch, ...definition } = draft;
  assert.equal(
    (
      await invoke(a, "data.apply", {
        rdb,
        requestId: await nextId(),
        dataChanges: [
          {
            ...definition,
            id: randomUUID(),
            targetId: await nextId(),
            version: 1,
            seq: 1,
            recordedAt: new Date().toISOString(),
            recordedAgent: null,
            recordedBy: a.id,
          },
        ],
      })
    ).state,
    "applied",
  );

  const channel = await invoke(a, "channel.create", { name: "metrics" });
  const threadId = await nextId();
  const body = '{% big_value metric="revenue" /%}';
  await invoke(a, "thread.create", {
    id: threadId,
    channelId: channel.id,
    body,
  });
  const run = async (who, extra = {}) =>
    invoke(who, "docQuery.runMetric", {
      source: { kind: "thread", threadId },
      metric: "revenue",
      query_id: await nextId(),
      ...extra,
    });
  const revenue = async (who) => {
    const { resultAt, ...value } = await run(who);
    assert.ok(Number.isFinite(Date.parse(resultAt)));
    assert.deepEqual(value, {
      label: "Revenue",
      value: "9",
      branch: "original",
      rdbId: rdb,
    });
  };
  await invoke(b, "rdb.join", { rdbId: rdb });
  await pg`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  for (const who of [a, b]) await revenue(who);
  for (const extra of [
    { sql: "select 9" },
    { branch: rdb },
    { local_changes: [] },
  ])
    await assert.rejects(run(b, extra), { code: "invalid_input" });
  await assert.rejects(run(b, { metric: "other" }), { code: "conflict" });

  async function changeWhileReading(change) {
    let pending;
    await pg.begin(async (tx) => {
      await tx`lock table public.orders in access exclusive mode`;
      pending = run(b, { fresh: true }).then(
        (result) => ({ result }),
        (error) => ({ error }),
      );
      const end = Date.now() + 5000;
      for (;;) {
        const [{ waiting }] =
          await tx`select exists(select from pg_locks where relation='public.orders'::regclass and not granted) as waiting`;
        if (waiting) break;
        assert.ok(Date.now() < end, "the authenticated read reached orders");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await change();
    });
    return (await pending).error;
  }
  const edited = await changeWhileReading(() =>
    invoke(a, "thread.update", { threadId, body: "Metric removed" }),
  );
  assert.equal(edited?.code, "conflict");
  await invoke(a, "thread.update", { threadId, body });
  const revoked = await changeWhileReading(() =>
    invoke(b, "rdb.leave", { rdbId: rdb }),
  );
  assert.equal(revoked?.code, "not_found");
  await assert.rejects(run(b), { code: "not_found" });
  await revenue(a);
});
