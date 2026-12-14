import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git } from "../../apps/local/src/lifetime.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { openExternalRdbFixture } from "../../apps/server/test/external-rdb.fixture.mjs";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { builtinRdbSettings } from "../../packages/db/src/schema/builtin-rdb.ts";
import { channelMembers } from "../../packages/db/src/schema/conversations.ts";
import {
  pluginReleases,
  plugins,
} from "../../packages/db/src/schema/plugins.ts";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
import { prepare } from "../../packages/plugin-runtime/src/index.ts";

const { eq } = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
)("drizzle-orm");

test("an installed File query reads only its current document and registration", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "file-query-")));
  const oldServer = process.env.WORK_SYSTEM_DATA_DIR,
    oldLocal = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const runtimes = [];
  t.after(async () => {
    for (const r of runtimes) await r.shutdown();
    if (oldServer === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = oldServer;
    if (oldLocal === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldLocal;
    await rm(dir, { recursive: true, force: true });
  });
  await exerciseRowPreview(
    t,
    undefined,
    async ({
      a,
      b,
      db,
      host,
      databaseDir,
      projectId,
      channelId,
      rdb,
      branch,
      transport,
      invoke,
    }) => {
      const warehouse = await openExternalRdbFixture({
        host,
        dir: databaseDir,
      });
      t.after(warehouse.close);
      const { rdbId: external } = await invoke(a, "rdb.connect", {
        name: "warehouse",
        display_name: "Warehouse",
        connection: warehouse.writer,
        visibility: "public",
        included_schemas: ["sales"],
      });
      await invoke(b, "rdb.join", { rdbId: external });
      const id = randomUUID(),
        release = randomUUID(),
        path = "reports/report.md",
        uri = "ws-file://FLOW/reports/report.md";
      await db.insert(channelMembers).values({ channelId, userId: b.id });
      await db
        .insert(projectMembers)
        .values({ projectId, userId: b.id, role: "member" });
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: b.id,
        login: "reader",
        state: "granted",
      });
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));
      const program = (
        await readFile(
          new URL(
            "../../apps/local/test/fixtures/device-plugin.mjs",
            import.meta.url,
          ),
          "utf8",
        )
      ).replace('extensions: ["note"]', 'extensions: ["md"]');
      const bundleFiles = [
        [
          "plugin.json",
          JSON.stringify({
            name: "report-reader",
            version: "1",
            extensions: {
              "work-system": {
                runOn: "device",
                fileTypes: [
                  { name: "Markdown", extension: "md", kind: "file" },
                ],
              },
            },
          }),
        ],
        [
          "mcp.json",
          JSON.stringify({
            mcpServers: {
              fixture: { command: "node", args: ["server.mjs", "--file-only"] },
            },
          }),
        ],
        ["server.mjs", program],
      ];
      const files = bundleFiles.map(([path, text]) => ({
        path,
        bytes: Buffer.from(text),
      }));
      const encoded = files.map(({ path, bytes }) => ({
        path,
        data: bytes.toString("base64"),
      }));
      const bundle = prepare(files);
      await db.insert(plugins).values({
        id,
        workspaceId: rdb,
        name: "report-reader",
        path: "installed/report-reader",
        sourceType: "package",
        executionLocation: "device",
        activeReleaseId: release,
        latestReleaseId: release,
        encryptedEnv: "",
      });
      await db.insert(pluginReleases).values({
        id: release,
        pluginId: id,
        commitSha: "a".repeat(40),
        treeSha: "b".repeat(40),
        createdBy: a.id,
        files: Object.fromEntries(encoded.map((f) => [f.path, f.data])),
        catalog: { metadata: bundle.metadata, tools: [], skills: [] },
      });
      const root = join(dir, "project");
      await mkdir(root);
      await git(root, "init", "-b", "main");
      await git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/test/flow.git",
      );
      const body = (sql) => ["```sql rows", sql, "```"].join("\n");
      const sql = "select name from public.people order by name";
      const report = [
        body(sql),
        "",
        '{% dropdown id="person" data="public.people" value_column="name" /%}',
        "",
        "```sql shared",
        'select q.label from {{ "/queries/shared" }} q',
        "```",
        "",
        "```sql unused",
        'select q.label from {{ "/queries/unused" }} q',
        "```",
        "",
        "```sql warehouse_orders connection=warehouse",
        "select label from sales.orders order by id",
        "```",
      ].join("\n");
      const shared = join(root, "queries/shared.sql");
      await mkdir(join(root, "reports"));
      await mkdir(join(root, "queries"));
      await writeFile(shared, "select 'commit' as label");
      await writeFile(join(root, path), report);
      await git(root, "add", path, "queries/shared.sql");
      await git(
        root,
        "-c",
        "user.name=QA",
        "-c",
        "user.email=qa@example.test",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "Report",
      );
      await git(root, "switch", "-c", "flow-1");
      await writeFile(shared, "select 'working' as label");
      async function registration(label, login = b) {
        process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, label);
        const vault = new Map();
        const rt = new Runtime(undefined, async (op, k, v) => {
          if (op === "save") vault.set(k, v);
          return vault.get(k) ?? null;
        });
        runtimes.push(rt);
        await rt.parent({
          type: "bind",
          serverOrigin: transport.origin,
          sessionCookie: login.state.headers.get("cookie"),
          accountId: login.id ?? b.id,
          workspaceId: rdb,
        });
        await rt.command("local.connectFolder", {
          projectId,
          repository: "test/flow",
          defaultBranch: "main",
          method: "existing",
          ...(await rt.projects.grant(root)),
        });
        // The command-only HTTP fixture has no package download route. Supply the
        // installed package bytes; consent, catalog and view binding use the product.
        rt.agents.store.db
          .prepare(
            "INSERT INTO device_plugin_packages(plugin_id,release_id,files) VALUES(?,?,?)",
          )
          .run(id, release, JSON.stringify(encoded));
        await rt.command("local.plugin.allow", {
          pluginId: id,
          releaseId: release,
        });
        return rt;
      }
      const ref = (await git(root, "rev-parse", "HEAD")).trim();
      const pull = postId();
      await invoke(b, "thread.create", {
        id: pull,
        channelId,
        parentThreadId: branch,
        body: "Pinned Git",
      });
      await db.insert(projectPulls).values({
        threadId: pull,
        issueId: branch,
        projectId,
        number: 1,
        nodeId: "fixture",
        title: "Pinned",
        url: "https://example.invalid/1",
        state: "draft",
        headSha: ref,
        headBranch: "flow-1",
        baseBranch: "main",
        mergeability: "unknown",
        reviewRequired: false,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
      });
      const rt = await registration("first");
      const open = async (r, extra = {}) =>
        (
          await r.command("local.plugin.open", {
            pluginId: id,
            releaseId: release,
            entrypoint: "file",
            fileSource: "local",
            projectId,
            filePath: path,
            ...extra,
          })
        ).viewId;
      const viewId = await open(rt);
      const read = async (r, id, uri) =>
        (await r.command("local.plugin.read", { viewId: id, uri })).contents[0];
      await assert.rejects(
        rt.command("local.plugin.noteDocumentEdit", {
          viewId,
          uri,
          etag: "unobserved",
          revision: 0,
        }),
        { code: "conflict" },
      );
      const file = await read(rt, viewId, uri);
      assert.equal(file.text, report);
      const request = {
        viewId,
        uri,
        etag: file._meta.etag,
        revision: file._meta.revision,
        block: "rows",
      };
      const run = (r, q) => r.command("local.plugin.runDocumentQuery", q);
      const first = await run(rt, request);
      assert.equal(first.branch, branch);
      assert.equal(first.issueIdentifier, "FLOW-001");
      assert.deepEqual(first.rows, [["Existing"]]);
      const secondLogin = await b.signInAgain(transport.origin);
      const other = await registration("second", secondLogin);
      await assert.rejects(run(other, request), { code: "forbidden" });
      const otherId = await open(other);
      const second = await read(other, otherId, uri);
      const otherRequest = {
        ...request,
        viewId: otherId,
        etag: second._meta.etag,
      };
      const externalScope = {
        rdb: external,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const beforeOrder = await rt.command(
        "local.data.getChanges",
        externalScope,
      );
      const order = await invoke(b, "row.insert", {
        rdb: external,
        branch,
        schema: "sales",
        table: "orders",
        local_changes: beforeOrder.changes,
        values: { id: "4", label: "Only on this device" },
      });
      await rt.command("local.data.record", {
        ...externalScope,
        requestId: postId(),
        baseHash: beforeOrder.hash,
        changes: order.changes,
      });
      const originalOrders = [["first"], [null], ["last"]];
      const externalResult = await run(rt, {
        ...request,
        block: "warehouse_orders",
      });
      assert.notEqual(
        (await run(rt, { ...request, block: "warehouse_orders" })).resultAt,
        externalResult.resultAt,
      );
      assert.equal(externalResult.branch, branch);
      assert.equal(externalResult.issueIdentifier, "FLOW-001");
      assert.equal(externalResult.rdbId, external);
      assert.deepEqual(externalResult.rows, [
        ...originalOrders,
        ["Only on this device"],
      ]);
      assert.deepEqual(
        (await run(other, { ...otherRequest, block: "warehouse_orders" })).rows,
        originalOrders,
      );
      const scope = {
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: b.id,
      };
      const current = await rt.command("local.data.getChanges", scope);
      const edit = await invoke(b, "row.insert", {
        rdb,
        branch,
        schema: "public",
        table: "people",
        local_changes: current.changes,
        values: { name: "Device" },
      });
      await rt.command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: current.hash,
        changes: edit.changes,
      });
      assert.deepEqual((await run(rt, request)).rows, [
        ["Device"],
        ["Existing"],
      ]);
      assert.deepEqual((await run(other, otherRequest)).rows, [["Existing"]]);
      const options = (
        runtime,
        { block, ...frame },
        inputId = "person",
        query,
      ) =>
        runtime.command("local.plugin.listDocumentDropdownOptions", {
          ...frame,
          inputId,
          query,
        });
      const choices = (...names) => ({
        options: names.map((value) => ({ value, label: value })),
        truncated: false,
      });
      const postIdForOptions = postId();
      await invoke(b, "thread.create", {
        id: postIdForOptions,
        channelId,
        body: report,
      });
      assert.deepEqual(
        await invoke(b, "docQuery.listDropdownOptions", {
          source: { kind: "thread", threadId: postIdForOptions },
          inputId: "person",
        }),
        choices("Existing"),
      );
      assert.deepEqual(
        await options(rt, request),
        choices("Device", "Existing"),
      );
      assert.deepEqual(
        await options(rt, request, "person", "vic"),
        choices("Device"),
      );
      assert.deepEqual(await options(other, otherRequest), choices("Existing"));
      await assert.rejects(options(other, request), { code: "forbidden" });
      const pinnedId = await open(rt, {
        ref,
        refOrigin: { kind: "pull", pullId: pull },
      });
      const pinnedUri = uri + "?ref=" + ref;
      const pinned = await read(rt, pinnedId, pinnedUri);
      // Pinned Metrics use the host-read Git blob, even for an authenticated device.
      await assert.rejects(
        rt.sync.post("plugin.runLocalDocumentMetric", {
          ...rt.agents.store.sessions.delivery.catalogDevice(),
          viewId: pinnedId,
          uri: pinnedUri,
          query_id: postId(),
          revision: { etag: pinned._meta.etag, revision: 0 },
          metric: "revenue",
          documentText: '{% big_value metric="revenue" /%}',
          branch: "original",
          local_changes: [],
        }),
        { code: "forbidden" },
      );
      const pinnedRequest = {
        ...request,
        viewId: pinnedId,
        uri: pinnedUri,
        etag: pinned._meta.etag,
      };
      const pinnedOrders = await run(rt, {
        ...pinnedRequest,
        block: "warehouse_orders",
      });
      assert.equal(pinnedOrders.branch, "original");
      assert.equal(pinnedOrders.issueIdentifier, undefined);
      assert.deepEqual(pinnedOrders.rows, originalOrders);
      assert.deepEqual(await options(rt, pinnedRequest), choices("Existing"));
      // The same pinned file reads Original for a participant and a public reader.
      await db
        .insert(channelMembers)
        .values({ channelId, userId: a.id })
        .onConflictDoNothing();
      await db
        .insert(projectMembers)
        .values({ projectId, userId: a.id, role: "owner" })
        .onConflictDoNothing();
      await db
        .insert(repositoryGrants)
        .values({
          projectId,
          memberId: a.id,
          login: "author",
          state: "granted",
        })
        .onConflictDoNothing();
      await invoke(a, "rdb.join", { rdbId: rdb });
      const participant = await registration("participant", a);
      const participantId = await open(participant, {
        ref,
        refOrigin: { kind: "pull", pullId: pull },
      });
      const participantFile = await read(participant, participantId, pinnedUri);
      const participantFrame = {
        ...pinnedRequest,
        viewId: participantId,
        etag: participantFile._meta.etag,
        revision: participantFile._meta.revision,
      };
      await invoke(b, "rdb.leave", { rdbId: rdb });
      assert.equal((await invoke(b, "rdb.get", { rdbId: rdb })).my_role, null);
      assert.deepEqual((await run(rt, pinnedRequest)).rows, [["Existing"]]);
      assert.deepEqual(await options(rt, pinnedRequest), choices("Existing"));
      assert.deepEqual((await run(participant, participantFrame)).rows, [
        ["Existing"],
      ]);
      assert.deepEqual(
        await options(participant, participantFrame),
        choices("Existing"),
      );
      const visibility = (value) =>
        db
          .insert(builtinRdbSettings)
          .values({ workspaceId: rdb, private: value })
          .onConflictDoUpdate({
            target: builtinRdbSettings.workspaceId,
            set: { private: value },
          });
      const pinnedPost = rt.sync.post.bind(rt.sync);
      let hiddenAfterRead = 0;
      rt.sync.post = async (name, ...args) => {
        const value = await pinnedPost(name, ...args);
        if (
          name === "plugin.listLocalDocumentDropdownOptions" ||
          name === "plugin.runLocalDocumentQuery"
        ) {
          await visibility(true);
          hiddenAfterRead++;
        }
        return value;
      };
      await assert.rejects(options(rt, pinnedRequest), { code: "forbidden" });
      await assert.rejects(run(rt, pinnedRequest), { code: "forbidden" });
      assert.equal(hiddenAfterRead, 1);
      assert.deepEqual(
        await options(participant, participantFrame),
        choices("Existing"),
      );
      await visibility(false);
      await assert.rejects(run(rt, pinnedRequest), { code: "forbidden" });
      assert.equal(hiddenAfterRead, 2);
      rt.sync.post = pinnedPost;
      await visibility(false);
      await invoke(b, "rdb.join", { rdbId: rdb });
      const immutable = await run(rt, pinnedRequest);
      assert.deepEqual(immutable.rows, [["Existing"]]);
      assert.equal(immutable.issueIdentifier, undefined);
      assert.equal(immutable.branch, "original");
      await assert.rejects(
        rt.command("local.plugin.noteDocumentEdit", {
          viewId: pinnedId,
          uri: pinnedUri,
          etag: pinned._meta.etag,
          revision: 1,
          digest: createHash("sha256").update("changed").digest("hex"),
        }),
        { code: "forbidden" },
      );
      const sharedRequest = { ...request, block: "shared" };
      await assert.rejects(run(rt, { ...request, block: "unused" }), {
        code: "invalid_input",
        message: "Shared query not found: /queries/unused",
      });
      assert.deepEqual((await run(rt, sharedRequest)).rows, [["working"]]);
      assert.deepEqual(
        (await run(rt, { ...pinnedRequest, block: "shared" })).rows,
        [["commit"]],
      );
      const dispatch = rt.sync.post.bind(rt.sync);
      let replaced = 0;
      rt.sync.post = async (name, ...args) => {
        const value = await dispatch(name, ...args);
        if (name === "plugin.runLocalDocumentQuery") {
          assert.deepEqual(args[0].sharedFiles, [
            { path: "queries/shared.sql", text: "select 'working' as label" },
          ]);
          assert.deepEqual(value.rows, [["working"]]);
          const [used] = args[0].sharedFiles;
          const rejectedFiles = [
            [used, used],
            [used, { path: "queries/unused.sql", text: "select 0" }],
            [{ ...used, text: "x".repeat(65537) }],
            Array.from({ length: 65 }, (_, i) => ({
              path: `queries/q${i}.sql`,
              text: "select 0",
            })),
            Array.from({ length: 11 }, (_, i) => ({
              path: `queries/q${i}.sql`,
              text: "한".repeat(65536),
            })),
          ];
          for (const sharedFiles of rejectedFiles) {
            await assert.rejects(
              dispatch(name, { ...args[0], query_id: postId(), sharedFiles }),
              { code: "invalid_input" },
            );
          }
          await writeFile(shared, "select 'updated' as label");
          replaced++;
        }
        return value;
      };
      await assert.rejects(run(rt, sharedRequest), { code: "conflict" });
      assert.equal(replaced, 1);
      rt.sync.post = dispatch;
      assert.deepEqual((await run(rt, sharedRequest)).rows, [["updated"]]);
      await assert.rejects(
        run(other, {
          ...otherRequest,
          revision: 1,
          documentText: "unobserved",
        }),
        { code: "conflict" },
      );
      const otherPinned = await open(other, {
        ref,
        refOrigin: { kind: "pull", pullId: pull },
      });
      const otherPinnedFile = await read(other, otherPinned, pinnedUri);
      const otherPost = other.sync.post.bind(other.sync);
      const otherFrame = {
        ...pinnedRequest,
        viewId: otherPinned,
        etag: otherPinnedFile._meta.etag,
      };
      const sessionEnded = (error) => [401, 403, 404].includes(error.status);
      let ended = 0;
      other.sync.post = async (name, ...args) => {
        const result = await otherPost(name, ...args);
        if (name === "plugin.runLocalDocumentQuery") {
          assert.deepEqual(result.rows, [["commit"]]);
          // Both server replies succeed before logout. Neither result may reach the File.
          await assert.rejects(options(other, otherFrame), sessionEnded);
        } else if (name === "plugin.listLocalDocumentDropdownOptions") {
          assert.deepEqual(result, choices("Existing"));
          await invoke(secondLogin, "auth.signOut", {});
          ended++;
        }
        return result;
      };
      await assert.rejects(
        run(other, { ...otherFrame, block: "shared" }),
        sessionEnded,
      );
      assert.equal(ended, 1);
      other.sync.post = otherPost;
      const draft = [
        body("select 'unsaved' as label"),
        "",
        '{% dropdown id="edited" data="public.people" value_column="name" /%}',
      ].join("\n");
      const draftRequest = { ...request, revision: 1, documentText: draft };
      await assert.rejects(run(rt, draftRequest), { code: "conflict" });
      const note = {
        viewId,
        uri,
        etag: request.etag,
        revision: 1,
        digest: createHash("sha256").update(draft).digest("hex"),
      };
      let lateOptions = 0;
      const sendOptions = rt.sync.post.bind(rt.sync);
      rt.sync.post = async (name, ...args) => {
        const result = await sendOptions(name, ...args);
        if (name === "plugin.listLocalDocumentDropdownOptions") {
          assert.deepEqual(result, choices("Device", "Existing"));
          await rt.command("local.plugin.noteDocumentEdit", note);
          lateOptions++;
        }
        return result;
      };
      await assert.rejects(options(rt, request), { code: "conflict" });
      assert.equal(lateOptions, 1);
      rt.sync.post = sendOptions;
      await assert.rejects(options(rt, draftRequest), { code: "conflict" });
      assert.deepEqual(
        await options(rt, draftRequest, "edited"),
        choices("Device", "Existing"),
      );
      rt.sync.post = async (name, ...args) => {
        const result = await sendOptions(name, ...args);
        if (name === "plugin.listLocalDocumentDropdownOptions") {
          assert.deepEqual(result, choices("Device", "Existing"));
          await invoke(b, "rdb.leave", { rdbId: rdb });
          lateOptions++;
        }
        return result;
      };
      await assert.rejects(options(rt, draftRequest, "edited"), {
        code: "forbidden",
      });
      assert.equal(lateOptions, 2);
      rt.sync.post = sendOptions;
      await invoke(b, "rdb.join", { rdbId: rdb });
      assert.deepEqual((await run(rt, draftRequest)).rows, [["unsaved"]]);
      assert.equal(await readFile(join(root, path), "utf8"), report);
      await assert.rejects(
        run(rt, { ...draftRequest, documentText: body("select 2") }),
        { code: "conflict" },
      );
      await assert.rejects(
        rt.command("local.plugin.noteDocumentEdit", {
          ...note,
          digest: "f".repeat(64),
        }),
        { code: "conflict" },
      );

      const clean = { viewId, uri, etag: request.etag, revision: 2 };
      await rt.command("local.plugin.noteDocumentEdit", clean);
      assert.deepEqual((await run(rt, { ...request, revision: 2 })).rows, [
        ["Device"],
        ["Existing"],
      ]);
      await assert.rejects(run(rt, draftRequest), { code: "conflict" });
      await assert.rejects(rt.command("local.plugin.noteDocumentEdit", note), {
        code: "conflict",
      });
      await rt.command("local.plugin.noteDocumentEdit", {
        ...note,
        revision: 3,
      });
      const saved = await rt.command("local.plugin.write", {
        viewId,
        uri,
        ifMatch: request.etag,
        text: draft,
        revision: 3,
      });
      assert.equal(await readFile(join(root, path), "utf8"), draft);
      await assert.rejects(
        rt.command("local.plugin.noteDocumentEdit", { ...clean, revision: 3 }),
        { code: "conflict" },
      );
      await rt.command("local.plugin.noteDocumentEdit", {
        viewId,
        uri,
        etag: saved.etag,
        revision: 3,
      });
      const latest = { ...request, etag: saved.etag, revision: 3 };
      assert.deepEqual((await run(rt, latest)).rows, [["unsaved"]]);
      assert.deepEqual((await run(rt, pinnedRequest)).rows, [["Existing"]]);
      // Stop dispatch with a completed result, then edit the same frame before delivery.
      const send = rt.sync.post.bind(rt.sync);
      let lateEdits = 0;
      rt.sync.post = async (name, ...args) => {
        const value = await send(name, ...args);
        if (name === "plugin.runLocalDocumentQuery" && !lateEdits++) {
          await rt.command("local.plugin.noteDocumentEdit", {
            ...note,
            etag: saved.etag,
            revision: 4,
            digest: createHash("sha256")
              .update(body('select q.label from {{ "/queries/shared" }} q'))
              .digest("hex"),
          });
        }
        return value;
      };
      await assert.rejects(run(rt, latest), { code: "conflict" });
      assert.equal(lateEdits, 1);
      rt.sync.post = send;
      const next = {
        ...latest,
        revision: 4,
        documentText: body('select q.label from {{ "/queries/shared" }} q'),
      };
      await assert.rejects(run(rt, { ...next, branch: "original" }));
      await assert.rejects(
        run(rt, { ...next, uri: "ws-file://FLOW/other.md" }),
        { code: "forbidden" },
      );
      // Return a real successful HTTP result only after access has been revoked.
      const post = rt.sync.post.bind(rt.sync);
      let returned = 0;
      rt.sync.post = async (name, ...args) => {
        const value = await post(name, ...args);
        if (name === "plugin.runLocalDocumentQuery" && !returned++) {
          assert.deepEqual(value.rows, [["updated"]]);
          await invoke(b, "rdb.leave", { rdbId: rdb });
        }
        return value;
      };
      await assert.rejects(run(rt, next), { code: "forbidden" });
      assert.equal(returned, 1);
      await invoke(b, "rdb.join", { rdbId: rdb });
    },
    true,
  );
});
