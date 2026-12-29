import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import {
  delegatedSessions,
  members,
  session,
} from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { metricViewNames, metricViews } from "@work-system/db/schema/metrics";
import {
  pluginReleases,
  plugins,
  pluginViews,
} from "@work-system/db/schema/plugins";
import {
  githubApps,
  githubInstallations,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { prepare } from "@work-system/plugin-runtime";
import { readDocumentData } from "@work-system/protocol/reader-document";
import { eq } from "drizzle-orm";
import { hash } from "../src/modules/account/auth.ts";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

const block = (name, statement) =>
  [`\`\`\`sql ${name}`, statement, "```"].join("\n");
const report = [
  '{% dropdown id="person" data="public.people" value_column="name" /%}',
  block(
    "counts",
    "select name, count(*) as total from public.people where name = {{ person | 'Existing' }} group by name",
  ),
  '{% bar_chart data="counts" x="name" y="total" /%}',
  '{% big_value metric="people_count" /%}',
  block("write", "delete from public.people"),
].join("\n\n");
const query = { kind: "query", block: "counts" };
const dropdown = { kind: "dropdown", inputId: "person", query: "IST" };
const metric = { kind: "metric", metric: "people_count" };
const corrupt = "f".repeat(40);
const ref = "a".repeat(40);
const root = "b".repeat(40);

async function readers(db, workspaceId, createdBy) {
  // A release fixture only. The reader must never load or execute a package.
  const id = randomUUID(),
    release = randomUUID();
  const extensions = ["md", "markdown"];
  const { metadata } = prepare([
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "markdown",
          version: "1",
          extensions: {
            "work-system": {
              screens: [{ type: "file", extensions, resource: "view.html" }],
              fileTypes: extensions.map((extension) => ({
                kind: "file",
                extension,
                name: "Markdown",
              })),
            },
          },
        }),
      ),
    },
    { path: "view.html", bytes: Buffer.from("<p>Fixture</p>") },
  ]);
  await db.insert(plugins).values({
    id,
    workspaceId,
    name: "markdown",
    path: "markdown",
    sourceType: "package",
    activeReleaseId: release,
    latestReleaseId: release,
    encryptedEnv: "",
  });
  await db.insert(pluginReleases).values({
    id: release,
    pluginId: id,
    commitSha: ref,
    treeSha: root,
    createdBy,
    files: {},
    catalog: { metadata, tools: [], skills: [] },
  });
  return id;
}

async function github(t, { db, rdb, transport }, body) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.insert(githubApps).values({
    workspaceId: rdb,
    appId: "21",
    clientId: "test",
    clientSecret: "fixture",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    organization: "test",
    installationId: "21",
    callback: "https://example.test/callback",
  });
  await db.insert(githubInstallations).values({
    workspaceId: rdb,
    accountLogin: "test",
    installationId: "21",
  });
  const local = globalThis.fetch;
  const git = { body, repoId: 1, reads: 0 };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(url);
    if (target.origin === transport.origin) return local(url, options);
    assert.equal(target.origin, "https://api.github.com");
    if (target.pathname === "/app/installations/21/access_tokens")
      return Response.json({ token: "fixture" });
    assert.equal(options.method, "GET");
    const path = target.pathname.replace(/^\/repos\/test\/flow/, "");
    if (!path) return Response.json({ id: git.repoId, default_branch: "main" });
    if (path === "/git/ref/heads/main")
      return Response.json({ object: { sha: ref, type: "commit" } });
    if (path === `/git/commits/${ref}`)
      return Response.json({ sha: ref, tree: { sha: root } });
    const files = ["report.md", "report.MARKDOWN", "totals.sql"].map((name) => {
      const bytes = Buffer.from(
        name === "totals.sql" ? "select 42 as answer" : git.body,
      );
      const sha = createHash("sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      return {
        bytes,
        entry: {
          path: name,
          type: "blob",
          mode: "100644",
          sha,
          size: bytes.length,
        },
      };
    });
    if (path === "/git/trees/main" || path === `/git/trees/${root}`)
      return Response.json({
        sha: root,
        truncated: false,
        tree: files.map((file) => file.entry),
      });
    const blob = files.find((file) => path === `/git/blobs/${file.entry.sha}`);
    assert.ok(blob, path);
    git.reads++;
    await git.onRead?.();
    return Response.json({
      encoding: "base64",
      size: blob.bytes.length,
      content: blob.bytes.toString("base64"),
    });
  });
  return git;
}

test("the document reader accepts only visible posted or remote declarations", async (t) => {
  await exerciseRowPreview(
    t,
    undefined,
    async (fixture) => {
      const { a, b, db, invoke, projectId, rdb, branch, channelId } = fixture;
      const viewId = randomUUID();
      await db.insert(metricViews).values({
        id: viewId,
        workspaceId: rdb,
        rdbId: rdb,
        name: "People",
        yaml: "base: public.people\nmetrics:\n  people_count:\n    sql: count(*)\n    label: People\n",
      });
      await db
        .insert(metricViewNames)
        .values({ workspaceId: rdb, viewId, name: "people_count" });
      const room = await invoke(a, "channel.create", { name: "reports" });
      const post = await invoke(a, "thread.create", {
        channelId: room.id,
        body: report,
      });
      const thread = {
        kind: "thread",
        threadId: post.id,
        revision: post.createdAt,
      };
      const read = (source, request = query, who = b) =>
        invoke(who, readDocumentData.name, { source, request });
      await t.test(
        "anonymous and delegated calls cannot enter the reader",
        async () => {
          const [login] = await db
            .select()
            .from(session)
            .where(eq(session.userId, b.id));
          const token = randomUUID();
          await db.insert(delegatedSessions).values({
            sessionId: login.id,
            agentId: randomUUID(),
            tokenHash: hash(token),
            expiresAt: new Date(Date.now() + 60000),
          });
          const call = (headers) =>
            fetch(
              `${fixture.transport.origin}/api/commands/${readDocumentData.name}`,
              {
                method: "POST",
                headers: { "content-type": "application/json", ...headers },
                body: JSON.stringify({ source: thread, request: query }),
              },
            );
          assert.equal((await call({})).status, 401);
          assert.equal(
            (await call({ authorization: `Bearer ${token}` })).status,
            403,
          );
        },
      );
      const check = async (source) => {
        const result = await read(source);
        assert.equal(result.kind, "query");
        assert.deepEqual(Object.keys(result.data).sort(), [
          "branch",
          "columns",
          "resultAt",
          "rows",
          "truncated",
        ]);
        assert.deepEqual(result.data.rows, [["Existing", "1"]]);
        assert.equal(result.data.columns[1].displayType, "number");
        assert.equal(result.data.branch, "original");
        assert.deepEqual(
          (await read(source, { ...query, variables: { person: "O'Brien" } }))
            .data.rows,
          [],
        );
        assert.deepEqual((await read(source, dropdown)).data, {
          options: [{ label: "Existing", value: "Existing" }],
          truncated: false,
        });
        const card = await read(source, metric);
        assert.equal(card.data.value, "1");
        assert.equal(card.data.label, "People");
        assert.equal("rdbId" in card.data, false);
        for (const undeclared of [
          { ...query, block: "unknown" },
          { ...dropdown, inputId: "unknown" },
          { ...metric, metric: "unknown" },
        ])
          await assert.rejects(read(source, undeclared), { code: "conflict" });
        await assert.rejects(
          read(source, { ...query, variables: { other: 1 } }),
          { code: "invalid_input" },
        );
        await assert.rejects(read(source, { ...query, block: "write" }), {
          code: "read_only",
        });
        assert.deepEqual(
          (await read(source, { ...query, fresh: true })).data.rows,
          result.data.rows,
        );
      };
      await t.test(
        "queries, typed results, dropdowns, metrics and read-only enforcement",
        async () => {
          await check(thread);
          const reply = await invoke(a, "thread.create", {
            parentThreadId: post.id,
            body: report,
          });
          assert.equal(
            (
              await read({
                ...thread,
                threadId: reply.id,
                revision: reply.createdAt,
              })
            ).data.rows.length,
            1,
          );
        },
      );
      const hidden = await invoke(a, "thread.create", {
        channelId: room.id,
        body: report,
        visibility: "private",
      });
      await t.test(
        "the author can read private reports and inherited replies, but another member cannot",
        async () => {
          const reply = await invoke(a, "thread.create", {
            parentThreadId: hidden.id,
            visibility: "private",
            body: report,
          });
          for (const post of [hidden, reply]) {
            const source = {
              ...thread,
              threadId: post.id,
              revision: post.createdAt,
            };
            for (const request of [query, dropdown, metric]) {
              assert.equal((await read(source, request, a)).kind, request.kind);
              await assert.rejects(read(source, request, b), {
                code: "not_found",
              });
            }
          }
          // A reply with no private flag is still covered by its private root.
          await db
            .update(threads)
            .set({ isPrivate: false })
            .where(eq(threads.id, reply.id));
          const inherited = {
            ...thread,
            threadId: reply.id,
            revision: reply.createdAt,
          };
          await assert.rejects(read(inherited, query, b), {
            code: "not_found",
          });
          assert.equal((await read(inherited, query, a)).kind, "query");
        },
      );
      await t.test("the reader rejects a stale post revision", async () => {
        const edited = await invoke(a, "thread.update", {
          threadId: post.id,
          body: `${report}\n\nUpdated`,
        });
        await assert.rejects(read(thread), { code: "conflict" });
        assert.equal(
          (await read({ ...thread, revision: edited.editedAt })).data.rows
            .length,
          1,
        );
        await invoke(a, "thread.delete", { threadId: post.id });
        await assert.rejects(read(thread), { code: "not_found" });
      });
      const git = await github(
        t,
        fixture,
        [
          report,
          block("linked", 'select answer from {{ "/totals" }} q'),
          block("visible", "select id from work_system.threads order by id"),
        ].join("\n\n"),
      );
      const path = "report.md";
      const file = {
        kind: "file",
        projectId,
        path,
        revision: (await invoke(b, "projects.files.read", { projectId, path }))
          .revision,
      };
      await t.test(
        "strict input excludes every caller-selected execution context",
        async () => {
          const before = git.reads;
          for (const invalid of [
            { kind: "draft", channelId, body: report },
            { ...thread, body: report },
            { ...file, revision: undefined },
            { ...file, ref: "main" },
            { ...file, ref, refOrigin: { kind: "local-head" } },
            { ...file, path: "../report.md" },
            { ...file, path: "draft.txt" },
            { ...file, path: "file:report.md" },
            { ...file, documentText: report },
            { ...file, fileSource: "local" },
            { ...file, viewId },
          ])
            await assert.rejects(read(invalid), { code: "invalid_input" });
          for (const extra of [
            { sql: "select 1" },
            { rdb: "workspace" },
            { branch },
            { local_changes: [] },
            { name: "data.query" },
            { sharedFiles: [] },
            { variables: { person: {} } },
          ])
            await assert.rejects(read(file, { ...query, ...extra }), {
              code: "invalid_input",
            });
          assert.equal(git.reads, before);
        },
      );
      const reader = await readers(db, rdb, a.id);
      await t.test(
        "only the bundled reader is used and PB-07 restricts unrelated private rows",
        async () => {
          await assert.rejects(read(file), { code: "not_found" });
          await db
            .update(plugins)
            .set({ sourceType: "bundled" })
            .where(eq(plugins.id, reader));
          await check(file);
          const ids = (
            await read(file, { ...query, block: "visible" }, a)
          ).data.rows.flat();
          assert.ok(ids.includes(branch));
          assert.ok(!ids.includes(hidden.id));
          assert.equal(await db.$count(pluginViews), 0);
        },
      );
      await t.test(
        "pinned files require a visible exact origin and resolve shared SQL at that commit",
        async () => {
          const pinned = { ...file, path: "report.MARKDOWN", ref };
          await assert.rejects(read(pinned), { code: "not_found" });
          const history = { ...pinned, refOrigin: { kind: "project" } };
          assert.deepEqual(
            (await read(history, { ...query, block: "linked" })).data.rows,
            [["42"]],
          );
          const pull = randomUUID();
          await db.insert(threads).values({
            id: pull,
            channelId,
            authorId: a.id,
            rootId: branch,
            parentThreadId: branch,
            path: [branch],
            type: "pr",
            body: report,
            isPrivate: false,
          });
          await db.insert(projectPulls).values({
            threadId: pull,
            issueId: branch,
            projectId,
            number: 1,
            authorId: a.id,
            nodeId: "test",
            title: "Report",
            url: "https://example.test/pull/1",
            state: "open",
            headSha: ref,
            headBranch: "demo",
            baseBranch: "main",
            mergeability: "clean",
            additions: 1,
            deletions: 0,
            changedFiles: 1,
          });
          assert.equal((await read(pinned)).data.rows.length, 1);
          const { thread: pr } = await invoke(b, "thread.get", {
            threadId: pull,
          });
          assert.equal(
            (
              await read({
                kind: "thread",
                threadId: pull,
                revision: pr.createdAt,
              })
            ).data.branch,
            branch,
          );
          await db
            .update(threads)
            .set({ isPrivate: true })
            .where(eq(threads.id, pull));
          await assert.rejects(read(pinned), { code: "not_found" });
        },
      );
      await t.test(
        "a suspended installation stops the read even if GitHub would still serve a cached token",
        async () => {
          const start = git.reads;
          git.onRead = async () => {
            if (git.reads !== start + 2) return;
            await db.update(githubInstallations).set({ suspended: true });
          };
          await assert.rejects(read(file), { code: "not_found" });
          const after = git.reads;
          await assert.rejects(read(file), { code: "not_found" });
          assert.equal(git.reads, after);
          git.onRead = undefined;
          await db.update(githubInstallations).set({ suspended: false });
          assert.equal(await db.$count(pluginViews), 0);
        },
      );
      await t.test(
        "blob changes, lost access and repository replacement never return rows or leave a view",
        async () => {
          await assert.rejects(read({ ...file, revision: corrupt }), {
            code: "conflict",
          });
          git.repoId = 2;
          await assert.rejects(read(file), { code: "repository_changed" });
          git.repoId = 1;
          const original = git.body;
          const start = git.reads;
          git.onRead = () => {
            if (git.reads === start + 2) git.body = `${report}\n\nChanged`;
          };
          await assert.rejects(read(file), { code: "conflict" });
          git.body = original;
          git.onRead = async () => {
            git.onRead = undefined;
            await db
              .update(projects)
              .set({ visibility: "private" })
              .where(eq(projects.id, projectId));
          };
          await assert.rejects(read(file), { code: "not_found" });
          await db
            .update(projects)
            .set({ visibility: "public" })
            .where(eq(projects.id, projectId));
          git.onRead = async () => {
            git.onRead = undefined;
            await db
              .update(members)
              .set({ active: false })
              .where(eq(members.id, b.id));
          };
          await assert.rejects(read(file), { code: "unauthenticated" });
          await db
            .update(members)
            .set({ active: true })
            .where(eq(members.id, b.id));
          assert.equal(await db.$count(pluginViews), 0);
        },
      );
    },
    true,
  );
});
