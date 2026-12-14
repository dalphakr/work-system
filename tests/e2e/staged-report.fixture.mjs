import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postId } from "../../apps/local/src/post-id.ts";
import {
  builtinMarkdown,
  desktop,
  prepareHost,
} from "./builtin-document.fixture.mjs";
import { repositoryName } from "./project-flow/repository.ts";
import { createReviewedCustomers } from "./reviewed-customers.fixture.mjs";

export async function checkStagedReport(t, ctx, { repo, git }) {
  const { a, b, base, db, projectId, invoke, scope } = ctx;
  const previousBare = process.env.WORK_SYSTEM_E2E_BARE_REPO;
  process.env.WORK_SYSTEM_E2E_BARE_REPO = repo.bare;
  t.after(() => {
    if (previousBare === undefined)
      delete process.env.WORK_SYSTEM_E2E_BARE_REPO;
    else process.env.WORK_SYSTEM_E2E_BARE_REPO = previousBare;
  });
  await git(
    repo.worktree,
    "config",
    "core.sshCommand",
    JSON.stringify(repo.transport),
  );
  const dir = await mkdtemp(join(tmpdir(), "staged-report-host-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await prepareHost(dir);
  const host = await desktop(t, dir, ctx.transport.origin, "author");
  const cookie = await a.signInDesktop(host);
  const session = await host.session(
    cookie,
    repo.worktree,
    projectId,
    repositoryName,
  );
  const command = session.local,
    snapshot = () => command("local.data.getChanges", scope);
  const {
    thread: { channelId },
  } = await invoke(a, "thread.get", { threadId: base.branch });
  const { threadId: setup } = await invoke(a, "projects.issue.create", {
    channelId,
    title: "Create customers",
    body: "Create customers",
  });
  const sourceScope = { ...scope, branch: setup };
  const { addr, relationOid, rows, original } = await createReviewedCustomers({
    ...ctx,
    command,
    base: { ...base, branch: setup },
    scope: sourceScope,
    snapshot: () => command("local.data.getChanges", sourceScope),
  });
  const record = async (changes) =>
    command("local.data.record", {
      ...scope,
      baseHash: (await snapshot()).hash,
      requestId: postId(),
      changes,
    });
  const input = async () => ({
    ...addr,
    branch: base.branch,
    local_changes: (await snapshot()).changes,
  });
  const row = { ...(await input()), relationOid, row_key: rows[1].rowKey };
  const observed = await invoke(a, "row.beginEdit", row);
  await record(
    (
      await invoke(a, "row.update", {
        ...row,
        ...observed,
        values: { status: "inactive" },
      })
    ).changes,
  );
  await record(
    (
      await invoke(a, "table.alter", {
        ...(await input()),
        addColumn: { name: "segment", type: "text" },
      })
    ).changes,
  );
  const sql = async (statement) =>
    invoke(a, "data.execute", {
      rdb: base.rdb,
      branch: base.branch,
      query_id: postId(),
      sql: statement,
      local_changes: (await snapshot()).changes,
    });
  const firstUpdate = "update customers set segment='smb'";
  const query = async (statement) =>
    invoke(a, "data.query", {
      rdb: base.rdb,
      branch: base.branch,
      query_id: postId(),
      sql: statement,
      local_changes: (await snapshot()).changes,
    });
  const originalQuery = (sql) =>
    invoke(b, "data.query", {
      rdb: base.rdb,
      branch: "original",
      local_changes: [],
      query_id: postId(),
      sql,
    });
  for (const [prefix, line] of [
    ["", 1],
    ["select 1;\n", 2],
  ]) {
    await assert.rejects(
      originalQuery(prefix + "select segment from customers"),
      {
        status: 400,
        code: "sql_error",
        message: 'column "segment" does not exist',
        details: { statement_index: line, line, sqlstate: "42703" },
      },
    );
  }
  for (const statement of [
    "select segment from work_system.members",
    "select segment from work_system_internal.ws_member",
    "select segment from customers where fixture_label(name) = 'x'",
    "select xmin from customers",
  ])
    await assert.rejects(originalQuery(statement), { code: "invalid_input" });
  await db.$client`revoke select on public.customers from ws_sql_reader`;
  try {
    await db.$client`grant select (id) on public.customers to ws_sql_reader`;
    for (const column of ["segment", "name"])
      await assert.rejects(
        originalQuery("select " + column + " from customers"),
        { code: "invalid_input" },
      );
  } finally {
    await db.$client`revoke select (id) on public.customers from ws_sql_reader`;
    await db.$client`grant select on public.customers to ws_sql_reader`;
  }
  await assert.rejects(query(firstUpdate), { code: "read_only" });
  await assert.rejects(query(firstUpdate + ";commit"), {
    code: "invalid_input",
  });
  await record((await sql(firstUpdate)).changes);
  const path = "docs/report.md",
    uri = "ws-file://FLOW/" + path;
  const all = "select * from public.customers order by id",
    segment = "select segment from public.customers order by id";
  const body = [
    "```sql rows",
    all,
    "```",
    "",
    "```sql segment",
    segment,
    "```",
  ].join("\n");
  await mkdir(join(repo.worktree, "docs"), { recursive: true });
  await writeFile(join(repo.worktree, path), body);
  const plugin = await builtinMarkdown({ db, rdb: base.rdb, a, invoke });
  const { viewId } = await session.post("plugin.open", {
    pluginId: plugin.id,
    entrypoint: "file",
    fileSource: "local",
    projectId,
    filePath: path,
  });
  const {
    contents: [file],
  } = await command("local.plugin.read", { viewId, uri });
  assert.equal(file.text, body);
  const local = (block) =>
    command("local.plugin.runDocumentQuery", {
      viewId,
      uri,
      block,
      etag: file._meta.etag,
      revision: file._meta.revision,
    });
  const localRows = await local("rows");
  assert.equal(localRows.branch, base.branch);
  assert.equal(localRows.rows.length, 5);
  assert.equal(localRows.columns.at(-1).name, "segment");
  assert.deepEqual(
    (await local("segment")).rows,
    Array.from({ length: 5 }, () => ["smb"]),
  );
  const published = await snapshot(),
    id = postId();
  const binding = { projectId, expectedMemberId: a.id, threadId: id };
  const prepared = await command("local.preparePullCommit", {
    ...binding,
    branch: "flow-1",
    paths: [path],
    message: "Report on current customers",
  });
  const { sha: headSha } = await command("local.pushPullCommit", binding);
  assert.equal(headSha, prepared.sha);
  await command("local.data.upload", {
    ...scope,
    baseHash: published.hash,
    targetIds: [...new Set(published.changes.map((c) => c.targetId))],
    destination: "create_mixed_pull_request",
    projectId,
    attemptId: id,
    headSha,
    body,
    draft: false,
  });
  assert.deepEqual((await snapshot()).changes, []);
  const pullRead = (who) =>
    invoke(who, "docQuery.run", {
      source: { kind: "thread", threadId: id },
      query_id: postId(),
      sql: segment,
      block: "segment",
    });
  assert.deepEqual((await pullRead(b)).rows, (await local("segment")).rows);
  const pinned = await invoke(b, "plugin.open", {
    pluginId: plugin.id,
    entrypoint: "file",
    fileSource: "remote",
    projectId,
    filePath: path,
    ref: headSha,
    refOrigin: { kind: "pull", pullId: id },
  });
  const {
    contents: [remote],
  } = await invoke(b, "plugin.readResource", {
    viewId: pinned.viewId,
    uri: pinned.hostContext.file.resourceUri,
  });
  assert.equal(remote.text, body);
  const originalFile = await invoke(b, "plugin.hostCommand", {
    viewId: pinned.viewId,
    name: "docQuery.run",
    input: {
      query_id: "rows",
      revision: { etag: remote._meta.etag, revision: remote._meta.revision },
    },
  });
  assert.equal(originalFile.branch, "original");
  assert.ok(!originalFile.columns.some((c) => c.name === "segment"));
  assert.deepEqual(
    originalFile.rows,
    rows.map((r) => originalFile.columns.map((c) => r.values[c.name])),
  );
  await record(
    (await sql("update customers set segment='large' where id=2")).changes,
  );
  const deviceValues = await local("segment");
  assert.deepEqual(deviceValues.rows, [
    ["smb"],
    ["large"],
    ["smb"],
    ["smb"],
    ["smb"],
  ]);
  for (const who of [a, b])
    assert.deepEqual(
      (await pullRead(who)).rows,
      Array.from({ length: 5 }, () => ["smb"]),
    );
  assert.deepEqual(await original(), rows);
}
