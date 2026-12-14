import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { builtinRdbSettings } from "@work-system/db/schema/builtin-rdb";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { metricViewNames, metricViews } from "@work-system/db/schema/metrics";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import {
  githubApps,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { prepare } from "@work-system/plugin-runtime";
import { and, eq } from "drizzle-orm";
import { execute, makeRegistry } from "../src/commands.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { backfillThreadBodies } from "../src/thread-body-parts.ts";
import { signup } from "./directory-session.fixture.mjs";
import { openExternalRdbFixture } from "./external-rdb.fixture.mjs";

test("DP-12/PB-07 binds plugin.hostCommand SQL to the current installed File or Thread view", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plugin-product-sql-"));
  const saved = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(() => {
    if (saved === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = saved;
  });
  const host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db, userSql } = host;
  const ws = randomUUID(),
    otherWs = randomUUID(),
    secret = randomBytes(32).toString("hex");
  let runtime = new QueryRuntime(
    userSql,
    ws,
    "test-generation",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("test-generation");
  t.after(async () => {
    await runtime.drainForMaintenance();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  await db.insert(workspaces).values([
    { id: ws, name: "One" },
    { id: otherWs, name: "Two", singleton: false },
  ]);
  const a = await signup(host, "Alice", ws, secret),
    b = await signup(host, "Bob", ws, secret);
  await db.update(members).set({ role: "member" }).where(eq(members.id, b.id));
  await db.insert(models).values({
    workspaceId: ws,
    creatorId: a.id,
    modelId: "fixture",
    alias: "Test",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const registry = makeRegistry(userSql.available, () => runtime);
  const cmd = (who, name, input) =>
    execute(db, registry, name, input, who.state);
  const query = async (who, sql) =>
    (
      await cmd(who, "data.query", {
        rdb: "workspace",
        query_id: (await db.$client`select uuidv7() as id`)[0].id,
        sql,
      })
    ).rows;
  const pluginId = randomUUID(),
    releaseId = randomUUID();
  const screens = ["thread", "file", "preview", "global"].map((type) => ({
    type,
    resource: "screen.html",
    extensions: ["file", "preview"].includes(type) ? ["md"] : [],
  }));
  const bundle = prepare([
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "sql-view",
          version: "1",
          extensions: {
            "work-system": {
              screens,
              fileTypes: [{ kind: "file", name: "Markdown", extension: "md" }],
            },
          },
        }),
      ),
    },
    { path: "screen.html", bytes: Buffer.from("<p>Test</p>") },
  ]);
  await db.insert(plugins).values({
    id: pluginId,
    workspaceId: ws,
    name: "sql-view",
    path: "installed/sql-view",
    sourceType: "package",
    activeReleaseId: releaseId,
    latestReleaseId: releaseId,
    encryptedEnv: "",
  });
  await db.insert(pluginReleases).values({
    id: releaseId,
    pluginId,
    commitSha: "a".repeat(40),
    treeSha: "b".repeat(40),
    createdBy: a.id,
    files: { "screen.html": Buffer.from("<p>Test</p>").toString("base64") },
    catalog: { metadata: bundle.metadata, tools: [], skills: [] },
  });
  const projectId = randomUUID(),
    file = randomUUID(),
    self = randomUUID(),
    room = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: ws,
    identifier: "BOX",
    name: "Box",
    visibility: "private",
    repository: "qa/box",
    repositoryId: "11",
    defaultBranch: "main",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: a.id, role: "owner" });
  await db.insert(channels).values(
    [
      { id: room, type: "workspace", name: "General" },
      { id: self, type: "self", name: "Self" },
      { id: file, type: "file", name: "folder/note.md", projectId },
    ].map((row) => ({ ...row, workspaceId: ws, creatorId: a.id })),
  );
  await db
    .insert(fileChannels)
    .values({ projectId, path: "folder/note.md", channelId: file });
  await db
    .insert(channelMembers)
    .values([room, self].map((channelId) => ({ userId: a.id, channelId })));
  const post = async (channelId, body, isPrivate = false, path = []) => {
    const id = randomUUID();
    await db.insert(threads).values({
      id,
      channelId,
      rootId: path[0] ?? id,
      parentThreadId: path.at(-1),
      path,
      isPrivate,
      body,
      authorId: a.id,
    });
    return id;
  };
  const anchor = await post(self, "Anchor"),
    child = await post(self, "Child", false, [anchor]),
    sibling = await post(self, "Sibling");
  const note = await post(file, "File draft", true),
    privateRoom = await post(room, "Unrelated private", true);
  const shared = await post(
    room,
    `[Anchor label](thread://${anchor}) [File label](thread://${note})`,
  );
  await backfillThreadBodies(db);
  const open = (entrypoint, more) =>
    cmd(a, "plugin.open", { pluginId, entrypoint, ...more }).then(
      (v) => v.viewId,
    );
  const local = { projectId, filePath: "folder/note.md", fileSource: "local" };
  const threadView = await open("thread", { threadId: anchor }),
    fileView = await open("file", local),
    preview = await open("preview", local);
  const run = async (who, viewId, sql, extra = {}) =>
    cmd(who, "plugin.hostCommand", {
      viewId,
      name: "data.query",
      input: {
        rdb: "workspace",
        query_id: (await db.$client`select uuidv7() as id`)[0].id,
        sql,
        ...extra,
      },
    }).then((x) => x.rows);
  const ids = "select id from work_system.threads order by id";
  const expected = (...v) => v.sort().map((id) => [id]);
  assert.deepEqual(
    await query(a, ids),
    expected(anchor, child, sibling, note, privateRoom, shared),
  );
  assert.deepEqual(
    await run(a, threadView, ids),
    expected(anchor, child, shared),
  );
  assert.deepEqual(await run(a, fileView, ids), expected(note, shared));
  assert.deepEqual(await run(a, preview, ids), expected(shared));
  await assert.rejects(run(a, threadView, ids, { branch: anchor }), {
    code: "invalid_input",
  });
  await t.test(
    "EV-07/13 executes the saved revision inside its installed File and separates cached results",
    async (t) => {
      const ref = "8".repeat(40),
        root = "7".repeat(40),
        folder = "6".repeat(40);
      const doc = (sql) => ["```sql visible", sql, "```"].join("\n");
      const dropdown = (column) =>
        `{% dropdown id="visibleRows" data="work_system.threads" value_column="${column}" /%}`;
      const warehouse = await openExternalRdbFixture({ host, dir });
      t.after(warehouse.close);
      await warehouse.warehouse`create schema work_system_internal authorization qa_writer`;
      await warehouse.warehouse`create table work_system_internal.private_rows(id int)`;
      await warehouse.warehouse`alter table work_system_internal.private_rows owner to qa_writer`;
      const { rdbId: external } = await cmd(a, "rdb.connect", {
        name: "warehouse",
        display_name: "Warehouse",
        connection: warehouse.writer,
        visibility: "private",
        included_schemas: ["sales", "work_system_internal"],
      });
      await cmd(a, "rdb.addMembers", { rdbId: external, memberIds: [b.id] });
      const externalBlocks = [
        [
          "```sql warehouse_rows connection=warehouse",
          "select label from sales.orders order by id",
          "```",
        ].join("\n"),
        [
          "```sql warehouse_one connection=warehouse",
          "select label from sales.orders where id = 1",
          "```",
        ].join("\n"),
        [
          "```sql warehouse_filter connection=warehouse",
          "select label from sales.orders where 1 = 1 and (label = 'last' or label is null) order by id",
          "```",
        ].join("\n"),
        [
          "```sql warehouse_literal connection=warehouse",
          String.raw`select label from sales.orders where label = E'quote '' and \\ backslash' or id = 1`,
          "```",
        ].join("\n"),
        [
          "```sql warehouse_subquery connection=warehouse",
          "select label from sales.orders where exists (select label from sales.orders)",
          "```",
        ].join("\n"),
        [
          "```sql warehouse_write connection=warehouse",
          "update sales.orders set label = 'edited' where id = 1",
          "```",
        ].join("\n"),
        [
          "```sql private_rows connection=warehouse",
          "select id from work_system_internal.private_rows",
          "```",
        ].join("\n"),
      ].join("\n\n");
      const metricId = randomUUID();
      await db.insert(metricViews).values({
        id: metricId,
        workspaceId: ws,
        rdbId: ws,
        name: "Comments",
        yaml: "base: work_system.threads\nmetrics:\n  visible_total:\n    sql: count(*)\n    label: Comments\n",
      });
      await db.insert(metricViewNames).values({
        workspaceId: ws,
        viewId: metricId,
        name: "visible_total",
      });
      const metricBlock = '{% big_value metric="visible_total" /%}';
      let current = [
        doc(ids),
        dropdown("id"),
        metricBlock,
        externalBlocks,
      ].join("\n\n");
      const subquery = "select id from work_system.threads";
      const queries = "2".repeat(40);
      const sqlBlob = createHash("sha1")
        .update("blob " + Buffer.byteLength(subquery) + "\0" + subquery)
        .digest("hex");
      const sharedEntry = {
        type: "blob",
        mode: "100644",
        path: "rows.sql",
        sha: sqlBlob,
        size: Buffer.byteLength(subquery),
      };
      const pinned =
        doc('select count(*) from {{ "/queries/rows" }} q') +
        "\n\n" +
        dropdown("channel_id") +
        "\n\n" +
        metricBlock +
        "\n\n" +
        externalBlocks;
      const defaultHead = "3".repeat(40),
        defaultRoot = "4".repeat(40),
        defaultFolder = "5".repeat(40);
      await db
        .update(projects)
        .set({ filesCommitSha: defaultHead, filePathsIndexed: true })
        .where(eq(projects.id, projectId));
      const blob = createHash("sha1")
        .update("blob " + Buffer.byteLength(pinned) + "\0" + pinned)
        .digest("hex");
      const fileEntry = {
        type: "blob",
        mode: "100644",
        path: "note.md",
        size: Buffer.byteLength(pinned),
        sha: blob,
      };
      const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
      });
      await db.insert(githubApps).values({
        workspaceId: ws,
        appId: "1",
        clientId: "test",
        clientSecret: "fixture",
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
        organization: "qa",
        installationId: "1",
        callback: "https://example.test/callback",
      });
      const tree = [
        { path: "folder", mode: "040000", type: "tree", sha: folder },
        { path: "queries", mode: "040000", type: "tree", sha: queries },
      ];
      t.mock.method(globalThis, "fetch", async (address) => {
        const u = new URL(address);
        assert.equal(u.hostname, "api.github.com");
        const path = u.pathname;
        if (path === "/app/installations/1/access_tokens")
          return Response.json({ token: "fixture" });
        const currentBlob = createHash("sha1")
          .update("blob " + Buffer.byteLength(current) + "\0" + current)
          .digest("hex");
        const entries = ["note.md", "second.md"].map((name) => ({
          ...fileEntry,
          path: name,
          sha: currentBlob,
          size: Buffer.byteLength(current),
        }));
        if (path === "/repos/qa/box")
          return Response.json({ id: 11, default_branch: "main" });
        if (path.endsWith("/git/ref/heads/main"))
          return Response.json({
            object: { type: "commit", sha: defaultHead },
          });
        if (path.endsWith("/compare/" + ref + "..." + defaultHead))
          return Response.json({
            status: "ahead",
            merge_base_commit: { sha: ref },
          });
        if (path.endsWith("/git/trees/" + queries))
          return Response.json({
            sha: queries,
            truncated: false,
            tree: [sharedEntry],
          });
        if (path.endsWith("/git/blobs/" + sqlBlob))
          return Response.json({
            sha: sqlBlob,
            encoding: "base64",
            size: sharedEntry.size,
            content: Buffer.from(subquery).toString("base64"),
          });
        if (path.endsWith("/git/commits/" + defaultHead))
          return Response.json({
            sha: defaultHead,
            tree: { sha: defaultRoot },
          });
        if (
          path.endsWith("/git/trees/main") ||
          path.endsWith("/git/trees/" + defaultRoot)
        )
          return Response.json({
            truncated: false,
            sha: defaultRoot,
            tree: u.search
              ? entries.map((e) => ({ ...e, path: "folder/" + e.path }))
              : [{ ...tree[0], sha: defaultFolder }],
          });
        if (path.endsWith("/git/trees/" + defaultFolder))
          return Response.json({
            truncated: false,
            sha: defaultFolder,
            tree: entries,
          });
        if (path.endsWith("/git/blobs/" + currentBlob))
          return Response.json({
            sha: currentBlob,
            size: Buffer.byteLength(current),
            encoding: "base64",
            content: Buffer.from(current).toString("base64"),
          });
        if (path.endsWith("/git/commits/" + ref))
          return Response.json({ sha: ref, tree: { sha: root } });
        if (path.endsWith("/git/trees/" + root))
          return Response.json({
            truncated: false,
            sha: root,
            tree: u.search
              ? [...tree, { ...fileEntry, path: "folder/note.md" }]
              : tree,
          });
        if (path.endsWith("/git/trees/" + folder))
          return Response.json({
            truncated: false,
            sha: folder,
            tree: [fileEntry],
          });
        if (path.endsWith("/git/blobs/" + blob))
          return Response.json({
            sha: blob,
            encoding: "base64",
            size: fileEntry.size,
            content: Buffer.from(pinned).toString("base64"),
          });
        throw Error("Unexpected Git fixture request " + path);
      });
      const connect = async (path, extra = {}, who = a) => {
        const view = await cmd(who, "plugin.open", {
          pluginId,
          entrypoint: "file",
          projectId,
          filePath: path,
          fileSource: "remote",
          ...extra,
        });
        const {
          contents: [
            {
              _meta: { etag, revision },
            },
          ],
        } = await cmd(who, "plugin.readResource", {
          viewId: view.viewId,
          uri: view.hostContext.file.resourceUri,
        });
        return { id: view.viewId, revision: { etag, revision } };
      };
      const fetchBlock = (view, extra = {}, who = a) =>
        cmd(who, "plugin.hostCommand", {
          viewId: view.id,
          name: "docQuery.run",
          input: {
            query_id: "visible",
            revision: view.revision,
            variables: {},
            ...extra,
          },
        });
      const options = (view, who = a, extra = {}) =>
        cmd(who, "plugin.hostCommand", {
          viewId: view.id,
          name: "docQuery.listDropdownOptions",
          input: { inputId: "visibleRows", revision: view.revision, ...extra },
        });
      const metric = (view, who = a, extra = {}) =>
        cmd(who, "plugin.hostCommand", {
          viewId: view.id,
          name: "docQuery.runMetric",
          input: { metric: "visible_total", revision: view.revision, ...extra },
        });
      const choices = (...values) => ({
        options: values.sort().map((value) => ({ value, label: value })),
        truncated: false,
      });
      const deviceKey = randomBytes(32).toString("hex");
      await assert.rejects(
        cmd(a, "plugin.runLocalDocumentQuery", {
          deviceKey,
          deviceId: createHash("sha256").update(deviceKey).digest("hex"),
          viewId: fileView,
          uri: "ws-file://BOX/folder/note.md",
          query_id: (await db.$client`select uuidv7() as id`)[0].id,
          block: "visible",
          documentText: doc(ids),
          revision: { etag: "registered", revision: 0 },
          branch: "original",
          local_changes: [],
        }),
        { code: "forbidden" },
      );
      const docView = await connect("folder/note.md");
      const second = await connect("folder/second.md");
      await assert.rejects(
        cmd(a, "docQuery.run", {
          source: { kind: "file" },
          query_id: (await db.$client`select uuidv7() as id`)[0].id,
          block: "visible",
        }),
        { code: "forbidden" },
      );
      assert.deepEqual(await options(docView), choices(note, shared));
      const seen = await metric(docView);
      assert.deepEqual(
        [seen.value, seen.label, seen.branch, seen.rdbId],
        ["2", "Comments", "original", ws],
      );
      assert.equal((await metric(second)).value, "1");
      await assert.rejects(metric(docView, b), { code: "forbidden" });
      await assert.rejects(metric(docView, a, { branch: "original" }), {
        code: "invalid_input",
      });
      await assert.rejects(
        cmd(a, "docQuery.runMetric", {
          source: { kind: "file" },
          metric: "visible_total",
          query_id: (await db.$client`select uuidv7() as id`)[0].id,
        }),
        { code: "forbidden" },
      );
      await assert.rejects(
        cmd(a, "docQuery.listDropdownOptions", {
          inputId: "visibleRows",
          source: { kind: "file" },
        }),
        { code: "forbidden" },
      );
      await assert.rejects(options({ ...docView, id: fileView }), {
        code: "forbidden",
      });
      await assert.rejects(options(docView, b), { code: "forbidden" });
      await assert.rejects(options(docView, a, { documentText: current }), {
        code: "invalid_input",
      });
      const answer = await fetchBlock(docView);
      assert.deepEqual(answer.rows, expected(note, shared));
      assert.equal(answer.branch, "original");
      assert.deepEqual((await fetchBlock(second)).rows, expected(shared));
      assert.equal((await fetchBlock(docView)).resultAt, answer.resultAt);
      const fresh = await fetchBlock(docView, { fresh: true });
      assert.notEqual(fresh.resultAt, answer.resultAt);
      assert.equal((await fetchBlock(docView)).resultAt, fresh.resultAt);

      const beforeMaintenance = await metric(docView);
      await runtime.drainForMaintenance();
      await assert.rejects(options(docView), { code: "rdb_unavailable" });
      await assert.rejects(metric(docView), {
        code: "rdb_unavailable",
        status: 503,
      });
      runtime = new QueryRuntime(
        userSql,
        ws,
        "replacement-generation",
        new AbortController().signal,
      );
      runtime.activateVerifiedGeneration("replacement-generation");
      const replaced = await fetchBlock(docView);
      assert.deepEqual(replaced.rows, fresh.rows);
      assert.notEqual(replaced.resultAt, fresh.resultAt);
      assert.equal((await fetchBlock(docView)).resultAt, replaced.resultAt);
      assert.deepEqual(await options(docView), choices(note, shared));
      const reopenedMetric = await metric(docView);
      assert.equal(reopenedMetric.value, beforeMaintenance.value);
      assert.notEqual(reopenedMetric.resultAt, beforeMaintenance.resultAt);
      const pinnedView = await connect("folder/note.md", {
        ref,
        refOrigin: { kind: "project" },
      });
      const warehouseRows = [["first"], [null], ["last"]];
      const timestamps = [];
      for (const view of [docView, second, pinnedView]) {
        const answer = await fetchBlock(view, { query_id: "warehouse_rows" });
        assert.equal(answer.branch, "original");
        assert.deepEqual(answer.rows, warehouseRows);
        assert.equal(
          (await fetchBlock(view, { query_id: "warehouse_rows" })).resultAt,
          answer.resultAt,
        );
        timestamps.push(answer.resultAt);
        await assert.rejects(fetchBlock(view, { query_id: "private_rows" }), {
          code: "not_found",
        });
      }
      assert.equal(new Set(timestamps).size, 3);
      await assert.rejects(
        run(a, docView.id, "select label from sales.orders", {
          rdb: "warehouse",
        }),
        { code: "not_found" },
      );
      assert.deepEqual((await fetchBlock(pinnedView)).rows, [["2"]]);
      assert.deepEqual(await options(pinnedView), choices(file, room));
      assert.equal((await metric(pinnedView)).value, "2");
      await assert.rejects(
        metric(pinnedView, a, { revision: docView.revision }),
        { code: "conflict" },
      );
      await assert.rejects(
        options(pinnedView, a, { revision: docView.revision }),
        { code: "conflict" },
      );
      for (const view of [docView, pinnedView]) {
        const filtered = await fetchBlock(view, { query_id: "warehouse_one" });
        assert.equal(filtered.branch, "original");
        assert.deepEqual(filtered.rows, [["first"]]);
        assert.deepEqual(
          (await fetchBlock(view, { query_id: "warehouse_filter" })).rows,
          [[null], ["last"]],
        );
        assert.deepEqual(
          (await fetchBlock(view, { query_id: "warehouse_literal" })).rows,
          [["first"]],
        );
        await assert.rejects(
          fetchBlock(view, { query_id: "warehouse_subquery" }),
          { code: "invalid_input" },
        );
        await assert.rejects(
          fetchBlock(view, { query_id: "warehouse_write" }),
          { code: "read_only" },
        );
      }
      await assert.rejects(fetchBlock(docView, {}, b));
      await assert.rejects(fetchBlock(docView, { sql: "select 1" }));
      await assert.rejects(fetchBlock({ ...docView, id: fileView }), {
        code: "forbidden",
      });
      await assert.rejects(fetchBlock({ ...docView, id: threadView }), {
        code: "forbidden",
      });
      await db
        .insert(projectMembers)
        .values({ projectId, userId: b.id, role: "member" });
      const other = await connect("folder/note.md", {}, b);
      assert.deepEqual(await options(other, b), choices(shared));
      assert.equal((await metric(other, b)).value, "1");
      assert.deepEqual((await fetchBlock(other, {}, b)).rows, expected(shared));
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId: ws, private: true });
      await assert.rejects(options(other, b), { code: "not_found" });
      await assert.rejects(metric(other, b), { code: "not_found" });
      await assert.rejects(fetchBlock(other, {}, b), {
        code: "not_found",
        message: "Database not found or you don't have access.",
      });
      assert.deepEqual(
        (await fetchBlock(other, { query_id: "warehouse_rows" }, b)).rows,
        warehouseRows,
      );
      assert.deepEqual(
        (await fetchBlock(other, { query_id: "warehouse_one" }, b)).rows,
        [["first"]],
      );
      await cmd(a, "rdb.removeMember", { rdbId: external, memberId: b.id });
      for (const query_id of ["warehouse_rows", "warehouse_one"]) {
        await assert.rejects(fetchBlock(other, { query_id }, b), {
          code: "not_found",
        });
      }
      await db
        .delete(builtinRdbSettings)
        .where(eq(builtinRdbSettings.workspaceId, ws));
      await db
        .delete(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, b.id),
          ),
        );
      await assert.rejects(fetchBlock(other, {}, b), { code: "not_found" });
      await assert.rejects(options(other, b), { code: "not_found" });
      await assert.rejects(metric(other, b), { code: "not_found" });
      const added = await post(file, "New file draft", true);
      assert.deepEqual(
        (await fetchBlock(docView)).rows,
        expected(note, shared, added),
      );
      await db.delete(threads).where(eq(threads.id, added));
      const beforeEdit = current;
      const next = doc("select 1") + "\n\n" + dropdown("channel_id");
      for (const read of [fetchBlock, options, metric]) {
        current = beforeEdit;
        const completed = Promise.withResolvers(),
          deliver = Promise.withResolvers();
        const run = runtime.run.bind(runtime);
        const pending = t.mock.method(runtime, "run", async (...args) => {
          const result = await run(...args);
          completed.resolve();
          await deliver.promise;
          return result;
        });
        const late = read(docView);
        try {
          await Promise.race([completed.promise, late]);
          current = next;
        } finally {
          deliver.resolve();
          pending.mock.restore();
        }
        await assert.rejects(late, { code: "conflict" });
      }
      await assert.rejects(fetchBlock(docView), { code: "conflict" });
      assert.deepEqual(
        await options(await connect("folder/note.md")),
        choices(file, room),
      );
      await cmd(a, "plugin.closeView", { viewId: docView.id });
      await assert.rejects(fetchBlock(docView), { code: "forbidden" });
      await assert.rejects(options(docView), { code: "forbidden" });
      await assert.rejects(metric(docView), { code: "forbidden" });
    },
  );
  const aggregate =
    "select count(*) from work_system.threads t join work_system.channels c on c.id=t.channel_id";
  for (const [view, n] of [
    [threadView, 3],
    [fileView, 2],
    [preview, 1],
  ])
    assert.deepEqual(await run(a, view, aggregate), [[String(n)]]);
  // Each frame is opened by the host. The nested previews have distinct files,
  // including one with a private comment that does not belong to the outer File.
  const secondPath = "folder/embedded.md";
  const secondChannel = randomUUID();
  await db.insert(channels).values({
    id: secondChannel,
    type: "file",
    name: secondPath,
    projectId,
    workspaceId: ws,
    creatorId: a.id,
  });
  await db
    .insert(fileChannels)
    .values({ projectId, path: secondPath, channelId: secondChannel });
  const embeddedComment = await post(secondChannel, "Child file comment", true);
  const embed = (parentViewId, filePath) =>
    open("preview", { ...local, filePath, parentViewId });
  const embedded = await embed(fileView, secondPath);
  const deep = await embed(embedded, "folder/deeper.md");
  for (const view of [embedded, deep]) {
    assert.deepEqual(await run(a, view, ids), expected(note, shared));
    assert.deepEqual(await run(a, view, aggregate), [["2"]]);
  }
  assert.deepEqual(await run(a, preview, ids), expected(shared));
  const threadPreview = await embed(threadView, secondPath);
  const deeperThread = await embed(threadPreview, "folder/deeper.md");
  const grandchild = await post(self, "Grandchild", false, [anchor, child]);
  for (const view of [threadView, threadPreview, deeperThread]) {
    assert.deepEqual(
      await run(a, view, ids),
      expected(anchor, child, grandchild, shared),
    );
    assert.deepEqual(await run(a, view, aggregate), [["4"]]);
  }
  assert.ok((await query(a, ids)).some(([id]) => id === embeddedComment));
  const read = (viewId, name, input, who = a) =>
    cmd(who, "plugin.hostCommand", { viewId, name, input });
  const resolve = (viewId, targets) =>
    cmd(a, "plugin.resolveLinks", { viewId, targets }).then(({ items }) =>
      items.map((item) => item.found),
    );
  await t.test(
    "PB-14 ordinary conversation reads inherit the outer File or Thread",
    async () => {
      const candidates = [note, grandchild, embeddedComment, sibling];
      const targets = candidates.map((id) => ({ kind: "thread", id }));
      for (const [views, allowed] of [
        [[fileView, embedded, deep], [note]],
        [[threadView, threadPreview, deeperThread], [grandchild]],
        [[preview], []],
      ]) {
        for (const view of views) {
          assert.deepEqual(
            await resolve(view, targets),
            candidates.map((id) => allowed.includes(id)),
          );
          for (const id of candidates) {
            const get = read(view, "thread.get", { threadId: id });
            if (allowed.includes(id)) assert.equal((await get).thread.id, id);
            else await assert.rejects(get, { code: "not_found" });
          }
        }
      }
      for (const view of [fileView, deep]) {
        const page = await read(view, "thread.listInChannel", {
          channelId: file,
        });
        assert.deepEqual(
          page.threads.map((t) => t.id),
          [note],
        );
      }
      for (const view of [threadView, deeperThread]) {
        const page = await read(view, "thread.listReplies", {
          threadId: child,
        });
        assert.deepEqual(
          page.threads.map((t) => t.id),
          [grandchild],
        );
        assert.equal(
          (await read(view, "channel.get", { channelId: self })).id,
          self,
        );
        assert.deepEqual(
          (await read(view, "dm.list", {})).map((ch) => ch.id),
          [self],
        );
        const hits = await read(view, "search.threads", {
          channel: self,
          query: "Grandchild",
        });
        assert.deepEqual(
          hits.results.map((t) => t.id),
          [grandchild],
        );
        assert.equal(hits.count, 1);
      }
      await assert.rejects(read(deep, "thread.get", { threadId: note }, b), {
        code: "forbidden",
      });
    },
  );
  await cmd(a, "plugin.closeView", { viewId: embedded });
  await assert.rejects(run(a, deep, ids), { code: "forbidden" });
  await assert.rejects(read(deep, "thread.get", { threadId: note }), {
    code: "forbidden",
  });
  assert.deepEqual(await run(a, fileView, ids), expected(note, shared));
  const body = `select body from work_system.threads where id='${shared}'`;
  assert.match(
    (await run(a, threadView, body))[0][0],
    /Anchor label.*Private conversation/,
  );
  assert.match(
    (await run(a, fileView, body))[0][0],
    /Private conversation.*File label/,
  );
  assert.deepEqual(
    await run(a, preview, "select id from work_system.channels order by id"),
    expected(room),
  );
  await assert.rejects(run(a, fileView, ids, { threadId: anchor }), {
    code: "invalid_input",
  });
  await assert.rejects(run(b, threadView, ids), { code: "forbidden" });
  const attached = randomUUID();
  await cmd(a, "attachment.upload", {
    id: attached,
    name: "note.md",
    size: 3,
    offset: 0,
    data: "YWJj",
  });
  await cmd(a, "thread.update", {
    threadId: privateRoom,
    body: `[Attachment](attachment://${attached})`,
  });
  const attachmentView = await open("file", { attachmentId: attached });
  await assert.rejects(
    cmd(a, "plugin.hostCommand", {
      viewId: attachmentView,
      name: "docQuery.run",
      input: {
        query_id: "visible",
        revision: { etag: "attachment", revision: 0 },
      },
    }),
    { code: "forbidden" },
  );
  assert.deepEqual(await run(a, attachmentView, ids), expected(shared));
  const origin = await open("thread", { threadId: privateRoom });
  const originPreview = await embed(origin, secondPath);
  const attachedTarget = [{ kind: "attachment", id: attached }];
  assert.deepEqual(await resolve(origin, attachedTarget), [true]);
  assert.deepEqual(await resolve(originPreview, attachedTarget), [false]);
  assert.deepEqual(await resolve(attachmentView, attachedTarget), [true]);
  const privateProjectChannel = randomUUID();
  await db.insert(channels).values({
    id: privateProjectChannel,
    type: "project",
    name: "Work",
    workspaceId: ws,
    projectId,
    creatorId: a.id,
  });
  const issue = await post(privateProjectChannel, "Private issue", true);
  const pull = await post(privateProjectChannel, "Child pull", false, [issue]);
  await db
    .insert(projectIssues)
    .values({ threadId: issue, projectId, number: 1, title: "Private issue" });
  await db.insert(projectPulls).values({
    threadId: pull,
    issueId: issue,
    projectId,
    number: 1,
    nodeId: "test",
    title: "Child",
    url: "https://example.test/1",
    state: "draft",
    headSha: "a".repeat(40),
    headBranch: "topic",
    baseBranch: "main",
    mergeability: "unknown",
    reviewRequired: false,
    additions: 0,
    deletions: 0,
    changedFiles: 0,
  });
  const linked = await open("thread", { threadId: issue });
  const products =
    "select count(*) from work_system.issues i join work_system.pull_requests p on i.id=p.issue_id";
  assert.deepEqual(await query(a, products), [["1"]]);
  assert.deepEqual(await run(a, linked, products), [["1"]]);
  assert.deepEqual(await run(a, fileView, products), [["0"]]);
  assert.deepEqual(await run(a, threadView, products), [["0"]]);
  const childOnly = await open("thread", { threadId: pull });
  assert.deepEqual(
    await run(
      a,
      childOnly,
      `select parent_id from work_system.threads where id='${pull}'`,
    ),
    [[null]],
  );

  // Hold the SQL result until a second command has closed the verified view.
  const computed = Promise.withResolvers(),
    release = Promise.withResolvers();
  const originalRun = runtime.run.bind(runtime);
  const paused = t.mock.method(runtime, "run", async (...args) => {
    const result = await originalRun(...args);
    computed.resolve();
    await release.promise;
    return result;
  });
  const buffered = run(a, deeperThread, ids);
  try {
    await Promise.race([computed.promise, buffered]);
    await cmd(a, "plugin.closeView", { viewId: threadView });
  } finally {
    release.resolve();
    paused.mock.restore();
  }
  await assert.rejects(buffered, { code: "forbidden" });
  await assert.rejects(run(a, threadView, ids), { code: "forbidden" });
  const parentAlive = await open("thread", { threadId: anchor });
  const parentAliveChild = await embed(parentAlive, secondPath);
  assert.deepEqual(
    await run(a, parentAliveChild, ids),
    expected(anchor, child, grandchild, shared),
  );
  const beforeRevoke = await embed(fileView, secondPath);
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, a.id),
      ),
    );
  await assert.rejects(run(a, fileView, ids), { code: "not_found" });
  await assert.rejects(run(a, beforeRevoke, ids), { code: "not_found" });
  await assert.rejects(read(beforeRevoke, "thread.get", { threadId: note }), {
    code: "not_found",
  });
  // The outer self thread is still readable while the embedded project's
  // permission has gone away. A fresh parent grant isolates this from closure.
  await assert.rejects(run(a, parentAliveChild, ids), { code: "not_found" });
  assert.deepEqual(
    await run(a, parentAlive, ids),
    expected(anchor, child, grandchild, shared),
  );
  await assert.rejects(run(a, linked, products), { code: "not_found" });
  assert.deepEqual(
    await query(a, ids),
    expected(anchor, child, grandchild, sibling, privateRoom, shared),
  );
  const global = await cmd(b, "plugin.open", {
    pluginId,
    entrypoint: "global",
  });
  assert.deepEqual(await query(b, ids), expected(shared));
  assert.deepEqual(await run(b, global.viewId, ids), expected(shared));
  await db
    .insert(builtinRdbSettings)
    .values({ workspaceId: ws, private: true });
  await assert.rejects(run(b, global.viewId, ids), { code: "not_found" });
  await assert.rejects(query(b, ids), { code: "not_found" });
  t.diagnostic(
    "Standalone Preview and attachment: 1 shared row. Nested previews at depths 1 and 2: File 2; Thread with grandchild 4. Closed ancestor and revoked child project refused.",
  );
});
