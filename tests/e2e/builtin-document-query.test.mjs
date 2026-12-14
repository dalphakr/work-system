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
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { git } from "../../apps/local/src/lifetime.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { channelMembers } from "../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";

import {
  builtinMarkdown,
  command,
  desktop,
  prepareHost,
} from "./builtin-document.fixture.mjs";

test("the packaged host binds saved and dirty queries only for its authenticated built-in File", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "builtin-query-")));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = join(dir, "server");
  t.after(async () => {
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await prepareHost(dir);
  await exerciseRowPreview(
    t,
    undefined,
    async ({ a, db, projectId, channelId, branch, transport, rdb, invoke }) => {
      const root = join(dir, "repo");
      await mkdir(root);
      await git(root, "init", "-b", "main");
      await git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/test/flow.git",
      );
      const sql = (query) => ["```sql rows", query, "```"].join("\n");
      const display = (name) => `{% big_value metric="${name}" /%}`;
      const saved = [
        sql("select name from public.people order by name"),
        "",
        '{% dropdown id="people" data="public.people" value_column="name" /%}',
        "",
        display("ids"),
      ].join("\n");
      await writeFile(join(root, "report.md"), saved);
      await git(root, "add", "report.md");
      await git(
        root,
        "-c",
        "user.email=qa@example.test",
        "-c",
        "user.name=QA",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "Report",
      );
      await git(root, "switch", "-c", "flow-1");
      await db.$client`update work_system_internal.project_issues set branch='flow-1' where thread_id=${branch}`;
      const metricViewId = randomUUID();
      const definition = "base: public.people\nmetrics:\n  ids:\n    sql: sum(id)\n  people_count:\n    sql: count(*)\n";
      await db.$client`insert into work_system_internal.metric_views(id,workspace_id,rdb_id,name,yaml) values (${metricViewId},${rdb},${rdb},'People',${definition})`;
      await db.$client`insert into work_system_internal.metric_view_names(workspace_id,view_id,name) values (${rdb},${metricViewId},'ids'),(${rdb},${metricViewId},'people_count')`;
      const plugin = await builtinMarkdown({ db, rdb, a, invoke });
      const open = async (s) =>
        (
          await s.post("plugin.open", {
            pluginId: plugin.id,
            projectId,
            filePath: "report.md",
            fileSource: "local",
            entrypoint: "file",
          })
        ).viewId;
      const uri = "ws-file://FLOW/report.md";
      const read = async (s, viewId) => {
        const { contents } = await s.local("local.plugin.read", {
          viewId,
          uri,
        });
        assert.equal(contents[0].text, saved);
        return {
          viewId,
          uri,
          etag: contents[0]._meta.etag,
          revision: contents[0]._meta.revision,
          block: "rows",
        };
      };
      const run = (s, req) => s.local("local.plugin.runDocumentQuery", req);
      const metric = (s, { block, ...frame }, name = "ids") =>
        s.local("local.plugin.runDocumentMetric", { ...frame, metric: name });
      let sent = 0;
      let metricPosts = 0;
      transport.server.on("request", (req) => {
        if (req.url === "/api/commands/plugin.runLocalDocumentQuery") sent++;
        if (req.url === "/api/commands/plugin.runLocalDocumentMetric") metricPosts++;
      });
      const first = await desktop(t, dir, transport.origin, "one");
      const other = await desktop(t, dir, transport.origin, "two");
      const enroll = async (host, email) => {
        const password = randomUUID() + "Aa9!";
        const invite = await invoke(a, "invitation.create", { email });
        const cookie = await host.login("invitation.accept", {
          name: "QA",
          password,
          token: new URL(invite.link).pathname.split("/").at(-1),
        });
        const {
          value: { member },
        } = await command(host.origin, "me.get", {}, { cookie });
        await db
          .insert(channelMembers)
          .values({ channelId, userId: member.id });
        await db
          .insert(projectMembers)
          .values({ projectId, userId: member.id, role: "member" });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: member.id,
          login: "qa",
          state: "granted",
        });
        return { cookie, email, password };
      };
      const user = await enroll(first, "query@example.test");
      const session = await first.session(user.cookie, root, projectId);
      await session.post("rdb.join", { rdbId: rdb });
      const request = await read(session, await open(session));
      const scope = {
        rdb,
        branch,
        expectedWorkspaceId: rdb,
        expectedMemberId: session.memberId,
      };
      const { hash } = await session.local("local.data.getChanges", scope);
      const { changes } = await session.post("row.insert", {
        rdb,
        branch,
        schema: "public",
        table: "people",
        local_changes: [],
        values: { name: "Device" },
      });
      await session.local("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: hash,
        changes,
      });
      assert.deepEqual((await run(session, request)).rows, [
        ["Device"],
        ["Existing"],
      ]);
      function checkMetric(result, value) {
        assert.equal(result.rdbId, rdb);
        assert.equal(result.branch, branch);
        assert.equal(result.value, value);
      }
      checkMetric(await metric(session, request), "3");
      const observedPosts = metricPosts;
      await assert.rejects(metric(session, request, "people_count"), {
        code: "conflict",
      });
      await assert.rejects(metric(session, { ...request, branch: "original" }));
      assert.equal(metricPosts, observedPosts);
      const options = (s, { block, ...frame }) =>
        s.local("local.plugin.listDocumentDropdownOptions", {
          ...frame,
          inputId: "people",
        });
      const optionRows = (...values) => ({
        options: values.map((value) => ({ value, label: value })),
        truncated: false,
      });
      assert.deepEqual(
        await options(session, request),
        optionRows("Device", "Existing"),
      );
      const documentText = [
        sql("select 'dirty' as label"),
        display("people_count"),
      ].join("\n\n");
      const note = {
        viewId: request.viewId,
        uri,
        etag: request.etag,
        revision: request.revision + 1,
        digest: createHash("sha256").update(documentText).digest("hex"),
      };
      let advanced = false;
      transport.beforeNextCommand("plugin.runLocalDocumentMetric", async () => {
        await session.local("local.plugin.noteDocumentEdit", note);
        advanced = true;
      });
      await assert.rejects(metric(session, request), { code: "conflict" });
      assert.equal(advanced, true);
      const dirty = { ...request, revision: note.revision, documentText };
      checkMetric(await metric(session, dirty, "people_count"), "2");
      await assert.rejects(metric(session, dirty), { code: "conflict" });
      await assert.rejects(metric(session, { ...dirty, documentText: saved }));
      assert.deepEqual(
        (
          await run(session, {
            ...request,
            revision: note.revision,
            documentText,
          })
        ).rows,
        [["dirty"]],
      );
      await assert.rejects(
        options(session, { ...request, revision: note.revision, documentText }),
        { code: "conflict" },
      );
      const accepted = sent;
      assert.equal(accepted, 2);
      await assert.rejects(run(session, request), { code: "conflict" });
      await assert.rejects(
        run(session, {
          ...request,
          revision: note.revision,
          documentText: saved,
        }),
        { code: "conflict" },
      );
      const legacy = await command(transport.origin, "auth.signIn", {
        email: user.email,
        password: user.password,
        client: "desktop",
      });
      const old = await other.session(
        other.cookiePrefix + legacy.cookie,
        root,
        projectId,
      );
      const oldFile = await read(old, await open(old));
      await assert.rejects(run(old, oldFile), { code: "forbidden" });
      const beforeLegacyCheck = metricPosts;
      await assert.rejects(metric(old, oldFile), { code: "forbidden" });
      assert.equal(metricPosts, beforeLegacyCheck);
      const secondCookie = await other.login("auth.signIn", {
        email: user.email,
        password: user.password,
      });
      const secondary = await other.session(secondCookie, root, projectId);
      await assert.rejects(run(secondary, request));
      await assert.rejects(options(secondary, request));
      const beforeRegistrationCheck = metricPosts;
      await assert.rejects(metric(secondary, request));
      assert.equal(metricPosts, beforeRegistrationCheck);
      assert.equal(sent, accepted);
      const secondaryFile = await read(secondary, await open(secondary));
      assert.deepEqual(
        (await run(secondary, secondaryFile)).rows,
        [["Existing"]],
      );
      checkMetric(await metric(secondary, secondaryFile), "1");
      transport.beforeNextCommand("plugin.runLocalDocumentMetric", async () => {
        await session.post("rdb.leave", { rdbId: rdb });
      });
      await assert.rejects(metric(session, dirty, "people_count"), {
        code: "forbidden",
      });
      await session.post("rdb.join", { rdbId: rdb });
      await session.post("auth.signOut", {});
      await assert.rejects(
        run(session, { ...request, revision: note.revision, documentText }),
      );
      const switched = await enroll(first, "replacement@example.test");
      const current = await first.session(switched.cookie, root, projectId);
      await current.post("rdb.join", { rdbId: rdb });
      await assert.rejects(run(current, request));
      assert.equal(sent, accepted + 1);
      const switchedFile = await read(current, await open(current));
      assert.deepEqual((await run(current, switchedFile)).rows, [["Existing"]]);
      assert.deepEqual(
        await options(current, switchedFile),
        optionRows("Existing"),
      );
      const edit = {
        viewId: switchedFile.viewId,
        uri,
        etag: switchedFile.etag,
        revision: switchedFile.revision + 1,
      };
      await current.local("local.plugin.noteDocumentEdit", {
        ...edit,
        digest: createHash("sha256").update(documentText).digest("hex"),
      });
      const ack = await current.local("local.plugin.write", {
        viewId: edit.viewId,
        uri,
        ifMatch: edit.etag,
        text: documentText,
        revision: edit.revision,
      });
      const next = { ...edit, etag: ack.etag };
      await current.local("local.plugin.noteDocumentEdit", next);
      await assert.rejects(metric(current, switchedFile), { code: "conflict" });
      checkMetric(await metric(current, next, "people_count"), "1");
    },
    true,
  );
});
