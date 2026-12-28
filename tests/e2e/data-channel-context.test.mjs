import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ConversationCache } from "../../apps/local/src/conversation-cache.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { makeRegistry } from "../../apps/server/src/commands.ts";
import { listenToCommands } from "../../apps/server/test/command-http.fixture.mjs";
import { signup } from "../../apps/server/test/directory-session.fixture.mjs";
import { sendAgentPrompt } from "../../apps/web/src/features/local/composer.ts";
import { openDatabase } from "../../packages/db/src/connection.ts";

test("DC-07 and 04 identify the current data channel and readable shared origin in Agent context and cache", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-channel-context-"));
  const trace = join(dir, "harness.jsonl");
  const environment = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL(
        "../../apps/local/test/fixtures/side-harness.mjs",
        import.meta.url,
      ),
    ),
    WS_SIDE_TRACE: trace,
    // Do not publish the input context as a new answer before revoking access.
    WS_SIDE_FIXED_ANSWER: "Discussion reviewed.",
  };
  const previous = new Map(
    Object.keys(environment).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, environment);
  const host = await openDatabase(join(dir, "db"), undefined, {
    release: "c".repeat(40),
  });
  const runtime = new Runtime();
  t.after(async () => {
    try {
      await runtime.shutdown();
      await host.close();
    } finally {
      for (const [key, value] of previous)
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      await rm(dir, { recursive: true, force: true });
    }
  });
  const pg = host.db.$client;
  const secret = randomBytes(32).toString("hex");
  const workspace = { id: randomUUID(), name: "Data context fixture" };
  const rdb = workspace.id;
  await pg`insert into work_system_internal.ws_workspace(id,name) values (${rdb},${workspace.name})`;
  const a = await signup(host, "ContextOwner", rdb, secret);
  const b = await signup(host, "ContextReader", rdb, secret);
  const c = await signup(host, "DestinationOnly", rdb, secret);
  await pg`update work_system_internal.ws_member set role='owner' where id=${a.id}`;
  await pg`update work_system_internal.ws_member set role='member' where id=${b.id}`;
  await pg`
    insert into work_system_internal.ws_model
      (workspace_id, creator_id, model_id, alias, base_url, secret, key_last_4)
    values (${rdb}, ${a.id}, 'fixture', 'Fixture', 'https://unused.invalid/v1', '', '')
  `;
  await pg`insert into work_system_internal.builtin_rdb_settings(workspace_id, display_name) values (${rdb}, 'Records & ledgers')`;
  const privateRow = "STORED-ROW-ONLY-63C7";
  await pg`create table public.orders(id integer primary key, memo text)`;
  await pg`insert into public.orders values (1,${privateRow})`;
  const metricName = "Total & count";
  await pg`
    insert into work_system_internal.metric_views (id, workspace_id, rdb_id, name, yaml, updated_by)
    values (${randomUUID()}::uuid, ${rdb}::uuid, ${rdb}::uuid, ${metricName},
      'base: public.orders
metrics:
  order_count:
    sql: count(*)
', ${a.id})
  `;
  const { invoke, origin } = await listenToCommands(
    t,
    host.db,
    makeRegistry(host.userSql.available),
    secret,
  );
  await invoke(b, "rdb.join", { rdbId: rdb });
  const tablePost = await invoke(a, "thread.create", {
    data_channel: { rdb, schema: "public", table: "orders" },
    row_anchor: { columns: [{ name: "id", type: "int4" }], values: ["1"] },
    body: "Public note about order intake",
  });
  const metricPost = await invoke(a, "thread.create", {
    data_channel: { rdb, metric_view: metricName },
    body: "Public note about the order metric",
  });
  const destination = await invoke(a, "channel.create", {
    name: "Order discussion",
  });
  await invoke(b, "channel.join", { channelId: destination.id });
  await invoke(c, "channel.join", { channelId: destination.id });
  const summary = "Intake discussion summary";
  await invoke(a, "context.editChannel", {
    channelId: tablePost.channelId,
    summary,
  });
  const shared = await invoke(a, "thread.share", {
    threadId: tablePost.id,
    channelId: destination.id,
    shareId: randomUUID(),
    body: "Review note for the workspace",
  });
  const channel = (who, channelId) =>
    invoke(who, "context.getChannel", { channelId });
  const thread = (who, threadId) =>
    invoke(who, "context.getThread", { threadId, parts: ["body"] });
  const assembled = (who, threadId) =>
    invoke(who, "context.assemble", { threadId });
  const location = (
    type,
    channelId,
    names = {},
    rdbName = "Records & ledgers",
  ) => ({ channelId, type, rdbId: rdb, rdbName, ...names });
  async function expectLocation(who, post, expected) {
    const found = await channel(who, post.channelId);
    assert.deepEqual(found.location, expected);
    const one = await thread(who, post.id);
    assert.deepEqual(one.location, expected);
    assert.match(one.body, new RegExp(post.id));
    const input = await assembled(who, post.id);
    assert.deepEqual(input.location, expected);
    assert.doesNotMatch(
      JSON.stringify([found, one, input]),
      new RegExp(privateRow),
    );
    return input;
  }

  function expectSharedOrigin(content, table, xmlRdb) {
    const lines = content.split("\n");
    const opening = `<shared_from thread="${tablePost.id}" shared_into="current" via="${shared.id}">`;
    assert.deepEqual(
      lines.filter((line) => line.startsWith("<shared_from")),
      [opening],
    );
    const start = lines.indexOf(opening);
    const end = lines.indexOf("</shared_from>");
    assert.ok(end > start);
    const original = lines.slice(start + 1, end);
    const location = original.find((line) => line.startsWith("<location "));
    assert.ok(location);
    assert.ok(location.includes(`channel_id="${tablePost.channelId}"`));
    assert.ok(location.includes('channel_type="table"'));
    assert.ok(location.includes(`rdb_id="${rdb}"`));
    assert.ok(location.includes(`rdb="${xmlRdb}"`));
    assert.ok(location.includes('schema="public"'));
    assert.ok(location.includes(`table="${table}"`));
    const header = original.indexOf(
      `<channel_context channel="${table}" status="ready">`,
    );
    assert.ok(header >= 0);
    assert.equal(original[header + 1], summary);
    assert.equal(original[header + 2], "</channel_context>");
    assert.ok(original.includes(tablePost.body));
  }

  async function sharedContext(who, { table, xmlRdb }) {
    const direct = await invoke(who, "context.getThread", {
      threadId: shared.id,
      parts: ["preceding", "body"],
    });
    const input = await assembled(who, shared.id);
    for (const content of [direct.preceding, input.context]) {
      assert.doesNotMatch(content, new RegExp(privateRow));
      if (!table) {
        assert.doesNotMatch(content, /<shared_from|Intake discussion summary/);
        assert.ok(!content.includes(tablePost.id));
        assert.ok(!content.includes(tablePost.channelId));
        continue;
      }
      expectSharedOrigin(content, table, xmlRdb);
    }
    assert.match(direct.body, /Review note for the workspace/);
  }

  // Use the real Composer function. Rewrite relative HTTP URLs to the isolated
  // server and route only the desktop bridge to this test's Runtime.
  const localBase = "http://127.0.0.1:43210";
  const fetchServer = globalThis.fetch;
  let modelCalls = 0;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = String(input);
    if (url.startsWith("https://unused.invalid/")) {
      modelCalls++;
      throw new Error("The model must not be called by this fixture.");
    }
    if (url.startsWith(`${localBase}/api/commands/`)) {
      const command = decodeURIComponent(url.split("/").at(-1));
      const result = await runtime.command(command, JSON.parse(options.body));
      return Response.json(result);
    }
    if (url.startsWith("/api/commands/")) {
      const headers = new Headers(options.headers);
      headers.set("Cookie", b.state.headers.get("cookie"));
      return fetchServer(origin + url, { ...options, headers });
    }
    return fetchServer(input, options);
  });
  const bindings = {
    window: {
      workSystemLocal: {
        discovery: async () => ({ baseUrl: localBase, token: "fixture" }),
      },
    },
    location: new URL(origin),
    localStorage: { getItem: () => null },
  };
  const descriptors = new Map();
  for (const [key, value] of Object.entries(bindings)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    for (const [key, original] of descriptors)
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
  });
  await runtime.parent({
    type: "bind",
    accountId: b.id,
    workspaceId: rdb,
    serverOrigin: origin,
    sessionCookie: b.state.headers.get("cookie"),
  });
  const scope = { expectedMemberId: b.id, expectedWorkspaceId: rdb };
  const agent = {
    harness: "codex",
    model: "fixture-model",
    connectionId: runtime.agents.connection("codex"),
  };
  await runtime.command("local.agent.registrations.add", {
    ...scope,
    agent: { ...agent, alias: "Fixture", prefix: "Codex", efforts: ["high"] },
  });
  const cache = runtime.agents.cache;
  async function cachedLocations(expected) {
    await cache.refresh([tablePost.channelId, destination.id]);
    const sharedHistory = await cache.history(shared.id);
    const message = sharedHistory.find(
      (item) => item.metadata.thread_id === shared.id,
    );
    assert.equal(message.metadata.shared_from, expected ? tablePost.id : null);
    assert.deepEqual(message.metadata.shared_from_location, expected);
    assert.match(message.content[0].text, /Review note for the workspace/);
    const line = (await readFile(cache.file(shared.id), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse)
      .find((post) => post.id === shared.id);
    assert.deepEqual(Object.keys(line), [
      "id",
      "parent_id",
      "channel_id",
      "author",
      "agent",
      "ai_thread_id",
      "posted_at",
      "edited_at",
      "visibility",
      "type",
      "issue",
      "shared_from",
      "deleted",
      "body",
    ]);
    assert.equal(line.shared_from, message.metadata.shared_from);
    const source = await cache.history(tablePost.id);
    if (expected)
      assert.deepEqual(source[0].metadata.channel_location, expected);
    else {
      assert.equal(source.length, 0);
      await assert.rejects(readFile(cache.file(tablePost.id)), {
        code: "ENOENT",
      });
      const saved = await readFile(cache.file(shared.id), "utf8");
      const meta = await readFile(
        join(await cache.channelDirPath(destination.id), "channel.json"),
        "utf8",
      );
      for (const value of [
        tablePost.id,
        tablePost.channelId,
        "order_log",
        "Current records",
        privateRow,
      ]) {
        assert.ok(!saved.includes(value));
        assert.ok(!meta.includes(value));
      }
    }
    assert.ok(
      !JSON.stringify([...sharedHistory, ...source]).includes(privateRow),
    );
  }
  async function agentInput(post, room, prompt) {
    const { threadId, runId } = await sendAgentPrompt(
      { workspace, member: { id: b.id } },
      {
        ...agent,
        effort: "high",
        channelId: post.channelId,
        channelDisplay: {
          name: room.name,
          type: room.type,
          folderPath: room.folderPath,
        },
        parentThreadId: post.id,
        projectId: null,
        prompt,
      },
    );
    for (let i = 0; i < 200; i++) {
      const { runs } = await runtime.command("local.agent.read", {
        ...scope,
        threadId,
      });
      const run = runs.find((candidate) => candidate.id === runId);
      if (run?.endedAt) {
        assert.equal(run.state, "completed");
        const entries = (await readFile(trace, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map(JSON.parse);
        const turn = entries.find(
          (entry) =>
            entry.method === "turn/start" &&
            entry.params.input.some((item) => item.text?.includes(prompt)),
        );
        assert.ok(turn, "the request reached the fixture harness");
        return turn.params.input.map((item) => item.text).join("\n");
      }
      await delay(20);
    }
    assert.fail("fixture harness did not finish");
  }

  for (const reader of [a, b]) {
    await expectLocation(
      reader,
      tablePost,
      location("table", tablePost.channelId, {
        schema: "public",
        table: "orders",
      }),
    );
    await expectLocation(
      reader,
      metricPost,
      location("metric_view", metricPost.channelId, {
        metricView: metricName,
      }),
    );
    const metricChannel = await invoke(reader, "dataChannel.get", {
      rdb,
      metric_view: metricName,
    });
    const rdbParent = metricChannel.parents[0].channelId;
    assert.deepEqual(
      (await channel(reader, rdbParent)).location,
      location("rdb", rdbParent),
    );
    const tableChannel = await invoke(reader, "dataChannel.get", {
      rdb,
      schema: "public",
      table: "orders",
    });
    const schemaParent = tableChannel.parents[0].channelId;
    assert.deepEqual(
      (await channel(reader, schemaParent)).location,
      location("schema", schemaParent, { schema: "public" }),
    );
    await sharedContext(reader, {
      table: "orders",
      xmlRdb: "Records &amp; ledgers",
    });
  }
  await cachedLocations(
    location("table", tablePost.channelId, {
      schema: "public",
      table: "orders",
    }),
  );
  // The source need not be synced on this device. Reopen from disk without a server.
  const third = new ConversationCache(
    cache.baseDir,
    c.id,
    (name, input) => invoke(c, name, input),
    rdb,
  );
  await third.cacheThread(shared.id);
  assert.deepEqual(await third.history(tablePost.id), []);
  const offline = new ConversationCache(
    cache.baseDir,
    c.id,
    () => assert.fail("offline"),
    rdb,
  );
  assert.equal(
    (await offline.history(shared.id))[0].metadata.shared_from_location.table,
    "orders",
  );
  await third.refresh([destination.id]);
  const room = () =>
    invoke(b, "channel.get", { channelId: tablePost.channelId });
  const before = await agentInput(
    tablePost,
    await room(),
    "Check location before rename",
  );
  assert.match(
    before,
    /<location [^>]*channel_type="table"[^>]*rdb="Records &amp; ledgers"[^>]*schema="public"[^>]*table="orders"\s*\/>/,
  );
  assert.match(before, new RegExp(`channel_id="${tablePost.channelId}"`));
  assert.doesNotMatch(before, new RegExp(privateRow));

  const metric = await agentInput(
    metricPost,
    await invoke(b, "channel.get", { channelId: metricPost.channelId }),
    "Check Metric View location",
  );
  assert.match(
    metric,
    /<location [^>]*channel_type="metric_view"[^>]*metric_view="Total &amp; count"\s*\/>/,
  );
  assert.doesNotMatch(metric, new RegExp(privateRow));

  await pg`alter table public.orders rename to order_log`;
  await pg`update work_system_internal.builtin_rdb_settings set display_name='Current records' where workspace_id=${rdb}`;
  await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
  const renamed = location(
    "table",
    tablePost.channelId,
    { schema: "public", table: "order_log" },
    "Current records",
  );
  for (const reader of [a, b]) await expectLocation(reader, tablePost, renamed);
  for (const reader of [a, b])
    await sharedContext(reader, {
      table: "order_log",
      xmlRdb: "Current records",
    });
  await cachedLocations(renamed);
  await third.refresh([destination.id]);
  assert.deepEqual(
    (await offline.history(shared.id))[0].metadata.shared_from_location,
    renamed,
  );
  const after = await agentInput(
    tablePost,
    await room(),
    "Check location after rename",
  );
  assert.match(
    after,
    /<location [^>]*rdb="Current records"[^>]*table="order_log"\s*\/>/,
  );
  const current = after
    .split("\n")
    .find((line) => line.startsWith("<location "));
  assert.ok(current);
  assert.doesNotMatch(current, /table="orders"/);
  assert.doesNotMatch(after, /STORED-ROW-ONLY/);

  await pg`update work_system_internal.builtin_rdb_settings set private=true where workspace_id=${rdb}`;
  await invoke(b, "rdb.leave", { rdbId: rdb });
  for (const post of [tablePost, metricPost]) {
    await assert.rejects(channel(b, post.channelId), { status: 404 });
    await assert.rejects(thread(b, post.id), { status: 404 });
    await assert.rejects(assembled(b, post.id), { status: 404 });
  }
  const traceBeforeRefusal = await readFile(trace, "utf8");
  await assert.rejects(
    agentInput(
      tablePost,
      { type: "table", name: "public.order_log", folderPath: "" },
      "This revoked request must not run",
    ),
    { status: 404 },
  );
  assert.equal(await readFile(trace, "utf8"), traceBeforeRefusal);
  await expectLocation(a, tablePost, renamed);
  await sharedContext(a, { table: "order_log", xmlRdb: "Current records" });
  await sharedContext(b, {});
  await cachedLocations(undefined);
  const sharedRoom = await invoke(b, "channel.get", {
    channelId: destination.id,
  });
  const denied = await agentInput(
    shared,
    sharedRoom,
    "Explain the visible discussion only",
  );
  assert.match(denied, /Review note for the workspace/);
  for (const hidden of [
    "<shared_from ",
    tablePost.id,
    tablePost.channelId,
    "order_log",
    summary,
    privateRow,
  ])
    assert.ok(!denied.includes(hidden), hidden);
  await invoke(a, "rdb.addMembers", { rdbId: rdb, memberIds: [b.id] });
  await cachedLocations(renamed);
  await third.refresh([destination.id]);
  const restricted = (await offline.history(shared.id))[0].metadata;
  assert.equal(restricted.shared_from, null);
  assert.equal(restricted.shared_from_location, undefined);
  await sharedContext(c, {});
  const allowed = await agentInput(
    shared,
    sharedRoom,
    "Explain the discussion after invitation",
  );
  expectSharedOrigin(allowed, "order_log", "Current records");
  assert.ok(allowed.includes(shared.body));
  assert.match(allowed, /<location [^>]*table="order_log"/);
  assert.ok(!allowed.includes(privateRow));
  await invoke(b, "rdb.leave", { rdbId: rdb });
  await cachedLocations(undefined);
  await pg`update work_system_internal.builtin_rdb_settings set private=false where workspace_id=${rdb}`;
  await sharedContext(b, { table: "order_log", xmlRdb: "Current records" });
  await cachedLocations(renamed);
  assert.equal(modelCalls, 0);
});
