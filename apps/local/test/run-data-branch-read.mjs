import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError } from "../src/http.ts";
import { PrivateStore } from "../src/private-store.ts";
import { branchReadTools, readRunBranch } from "../src/run-data-branch-read.ts";
import { listRunChanges } from "../src/run-data-read.ts";

// 04 9-12, 08 DA-05: the runtime sends the run branch's device changes with
// the Agent's data reads and drops the answer if they changed meanwhile.
test("data branch reads carry this device's changes on the run's branch", async () => {
  const rdb = randomUUID();
  const issue = randomUUID();
  const change = { op: "insert" };
  for (const tool of branchReadTools)
    assert.equal(tool.inputSchema.properties.local_changes, undefined);
  let snapshots = [];
  const scopes = [];
  const read = async (scope) => {
    scopes.push(scope);
    return snapshots.shift();
  };
  const sent = [];
  const post = async (name, input) => {
    sent.push([name, input]);
    return { ok: true };
  };
  const signal = new AbortController().signal;
  const run = (name, input, ...pair) => {
    snapshots = pair;
    return readRunBranch(name, input, read, post, signal);
  };
  const issueSnapshot = { branch: issue, changes: [change], hash: "h1" };
  const originalWith = { branch: "original", changes: [change], hash: "h2" };
  const originalEmpty = { branch: "original", changes: [], hash: "h3" };
  const rows = { rdb, schema: "public", table: "sales" };

  await run("table_rows", rows, issueSnapshot, issueSnapshot);
  await run("table_rows", rows, originalWith, originalWith);
  await run("table_rows", rows, originalEmpty, originalEmpty);
  await run(
    "data_query",
    {
      rdb,
      branch: "original",
      query_id: "019b0000-0000-7000-8000-000000000000",
      sql: "select 1",
    },
    originalWith,
    originalWith,
  );
  await run(
    "entity_get",
    { rdb, entity: "customer", key: ["1"] },
    issueSnapshot,
    issueSnapshot,
  );
  await run("schema_list", { rdb }, issueSnapshot, issueSnapshot);
  await run(
    "table_list",
    { rdb, schema: "public" },
    originalWith,
    originalWith,
  );
  await run(
    "table_describe",
    { rdb, schema: "public", table: "orders" },
    issueSnapshot,
    issueSnapshot,
  );
  assert.deepEqual(scopes, [
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb, branch: "original" },
    { rdb, branch: "original" },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
    { rdb },
  ]);
  assert.deepEqual(sent, [
    [
      "table.rows",
      { ...rows, limit: 100, branch: issue, local_changes: [change] },
    ],
    [
      "table.rows",
      {
        ...rows,
        limit: 100,
        branch: "original",
        includeEditSource: true,
        local_changes: [change],
      },
    ],
    ["table.rows", { ...rows, limit: 100, branch: "original" }],
    [
      "data.query",
      {
        rdb,
        branch: "original",
        query_id: "019b0000-0000-7000-8000-000000000000",
        sql: "select 1",
        limit: 100,
        local_changes: [change],
      },
    ],
    [
      "entity.get",
      {
        rdb,
        entity: "customer",
        key: ["1"],
        branch: issue,
        local_changes: [change],
      },
    ],
    ["schema.list", { rdb, branch: issue, local_changes: [change] }],
    [
      "table.list",
      {
        rdb,
        schema: "public",
        branch: "original",
        local_changes: [change],
      },
    ],
    [
      "table.describe",
      {
        rdb,
        schema: "public",
        table: "orders",
        branch: issue,
        local_changes: [change],
      },
    ],
  ]);

  // Changes the Agent invents are refused before the server is asked.
  sent.length = 0;
  for (const [name, input] of [
    ["table_rows", rows],
    ["schema_list", { rdb }],
    ["table_list", { rdb, schema: "public" }],
    ["table_describe", { rdb, schema: "public", table: "orders" }],
  ])
    await assert.rejects(
      run(name, { ...input, local_changes: [change] }),
      (error) => error instanceof LocalError && error.code === "invalid_input",
    );
  // An answer read with changes that moved meanwhile is dropped.
  await assert.rejects(
    run("table_rows", rows, issueSnapshot, { ...issueSnapshot, hash: "h9" }),
    (error) => error instanceof LocalError && error.code === "conflict",
  );
  assert.equal(sent.length, 1);
});

// 08 DA-05: without a branch, a run in a project channel (or a file's
// comments) asks the project checkout for its Issue and a run anywhere else
// reads Original without looking at a project.
test("the default branch follows the project checkout only in project channels", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "run branch default "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const member = randomUUID();
  const rdb = randomUUID();
  const project = randomUUID();
  const post = async (name) => {
    if (name === "me.get")
      return { member: { id: member }, workspace: { id: rdb } };
    if (name === "rdb.list")
      return {
        rdbs: [
          {
            id: rdb,
            name: "workspace",
            display_name: "Workspace",
            kind: "builtin",
            visibility: "public",
            status: "available",
            my_role: "member",
            can_write: true,
            require_review: false,
          },
        ],
      };
    throw new Error(`Unexpected request ${name}`);
  };
  const resolved = [];
  const projects = {
    resolve: async (id) => {
      resolved.push(id);
      throw new LocalError("not_connected", "No local folder.", 409);
    },
  };
  const signal = new AbortController().signal;
  const read = (type) =>
    listRunChanges(
      store,
      projects,
      member,
      rdb,
      { channelDisplay: type ? { type } : undefined, projectId: project },
      { rdb: "workspace" },
      post,
      signal,
    );

  for (const type of ["workspace", "dm", "self", "table"]) {
    const snapshot = await read(type);
    assert.equal(snapshot.branch, "original");
    assert.deepEqual(snapshot.changes, []);
  }
  assert.deepEqual(resolved, []);
  for (const type of ["project", "file", undefined])
    assert.equal((await read(type)).branch, "original");
  assert.deepEqual(resolved, [project, project, project]);
});
