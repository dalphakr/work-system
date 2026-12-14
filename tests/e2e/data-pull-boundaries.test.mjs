import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Runtime } from "../../apps/local/src/runtime.ts";
import { postId } from "../../apps/local/src/post-id.ts";
import { exerciseRowPreview } from "../../apps/server/test/row-preview.fixture.mjs";
import { attachEvents } from "../../apps/server/src/realtime.ts";
import { commandContext } from "../../apps/server/src/context.ts";
import {
  delegatedSessions,
  events,
  session,
} from "../../packages/db/src/schema/account.ts";
import { entities } from "../../packages/db/src/schema/entities.ts";
import { signup } from "../../apps/server/test/directory-session.fixture.mjs";
import {
  threads,
  channelMembers,
} from "../../packages/db/src/schema/conversations.ts";
import {
  projectIssues,
  projectMembers,
  repositoryGrants,
} from "../../packages/db/src/schema/projects.ts";
const require = createRequire(
  new URL("../../apps/server/package.json", import.meta.url),
);
const { eq } = require("drizzle-orm");
const WebSocket = require("ws");

function watch(origin, who, cursor) {
  const socket = new WebSocket(
    origin.replace("http", "ws") +
      "/ws?" +
      (cursor === undefined ? "from=latest" : "after=" + cursor),
    { headers: { Cookie: who.state.headers.get("cookie"), Origin: origin } },
  );
  const messages = [];
  const waits = new Set();
  socket.on("message", (data) => {
    messages.push(JSON.parse(data));
    for (const notify of waits) notify();
  });
  return {
    socket,
    messages,
    until(type, after = -1) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waits.delete(notify);
          reject(new Error("No WS event: " + type));
        }, 5000);
        function notify() {
          const found = messages.find(
            (m) => m.type === type && m.sequence > after,
          );
          if (found) {
            clearTimeout(timer);
            waits.delete(notify);
            resolve(found);
          }
        }
        waits.add(notify);
        notify();
      });
    },
  };
}

test("data PR compatibility, draft transitions, member-only inputs and committed table notifications", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "data-pr-boundaries-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  const device = new Runtime();
  t.after(async () => {
    device.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  let scope;
  await exerciseRowPreview(
    t,
    async ({ change, memberId, workspaceId, serverOrigin, sessionCookie }) => {
      await device.parent({
        type: "bind",
        serverOrigin,
        sessionCookie,
        workspaceId,
        accountId: memberId,
      });
      scope = {
        rdb: workspaceId,
        branch: change.branch,
        expectedMemberId: memberId,
        expectedWorkspaceId: workspaceId,
      };
      const { hash } = await device.command("local.data.getChanges", scope);
      await device.command("local.data.record", {
        ...scope,
        requestId: postId(),
        baseHash: hash,
        changes: [change],
      });
    },
    async ({
      a,
      b,
      db,
      invoke,
      rdb,
      projectId,
      host,
      channelId,
      branch,
      registry,
      transport,
    }) => {
      for (const actor of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: actor.id, role: "member" });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: actor.id,
          login: actor === a ? "author" : "reader",
          state: "granted",
        });
        await db.insert(channelMembers).values({ channelId, userId: actor.id });
      }
      await db
        .update(projectIssues)
        .set({ branch: "flow-1" })
        .where(eq(projectIssues.threadId, branch));
      const original = await device.command("local.data.getChanges", scope);
      const upload = {
        ...scope,
        baseHash: original.hash,
        targetIds: [original.changes[0].targetId],
        destination: "create_pull_request",
        draft: true,
        title: "Draft",
        body: "Add row",
      };
      const posts = () =>
        db
          .select({ id: threads.id })
          .from(threads)
          .where(eq(threads.parentThreadId, branch));
      const before = await posts();
      // The dispatcher rejects an unknown name before looking up thread.create.
      const handler = registry.commands.get("pullRequest.createData");
      registry.commands.delete("pullRequest.createData");
      try {
        await assert.rejects(device.command("local.data.upload", upload), {
          code: "not_found",
        });
        assert.deepEqual(await posts(), before);
        assert.deepEqual(
          await device.command("local.data.getChanges", scope),
          original,
        );
      } finally {
        registry.commands.set("pullRequest.createData", handler);
      }
      const accepted = await device.command("local.data.upload", upload);
      assert.equal(
        (await device.command("local.data.getChanges", scope)).changes.length,
        0,
      );
      const state = (id, action) =>
        invoke(a, "projects.pull.change", { pullId: id, action });
      const id = accepted.requestId;
      assert.equal((await state(id, "close")).state, "closed");
      assert.equal((await state(id, "reopen")).state, "draft");
      await state(id, "close");
      const create = {
        id: postId(),
        parentThreadId: branch,
        body: "Replacement",
        pull_request: { draft: true, data_changes: original.changes },
      };
      const newPull = await invoke(a, "thread.create", create);
      await assert.rejects(state(id, "reopen"), {
        code: "open_pull_request_exists",
      });
      assert.equal((await state(newPull.id, "ready")).state, "open");

      const review = {
        id: postId(),
        parentThreadId: newPull.id,
        body: "Reviewed",
        review: { data_version: 1, verdict: "approve" },
      };
      const [login] = await db
        .select({ id: session.id })
        .from(session)
        .where(eq(session.userId, b.id))
        .limit(1);
      const bearer = randomBytes(32).toString("hex"),
        agentId = randomUUID();
      await db.insert(delegatedSessions).values({
        tokenHash: createHash("sha256").update(bearer).digest("hex"),
        sessionId: login.id,
        agentId,
        expiresAt: new Date(Date.now() + 60000),
      });
      const viaAgent = async (name, input) => {
        const reply = await fetch(transport.origin + "/api/commands/" + name, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + bearer,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input),
        });
        return { status: reply.status, body: await reply.json() };
      };
      for (const input of [create, review]) {
        for (const [name, args] of [
          ["thread.create", input],
          [
            "agentRun.previewAction",
            {
              runId: randomUUID(),
              callId: randomUUID(),
              command: "thread.create",
              input,
            },
          ],
        ]) {
          const reply = await viaAgent(name, args);
          assert.equal(reply.status, 403, JSON.stringify(reply));
          assert.equal(reply.body.error.code, "forbidden");
        }
      }
      const normal = await invoke(b, "thread.create", {
        id: postId(),
        parentThreadId: newPull.id,
        body: "A regular reply",
      });
      assert.equal(normal.type, "thread");
      await invoke(b, "thread.create", review);

      const removed = await signup(host, "RemovedReader", rdb, a.state.secret);
      const outside = await signup(host, "PublicReader", rdb, a.state.secret);
      const input = { rdbId: rdb };
      const settings = (who, settings) =>
        invoke(who, "rdb.update", { ...input, ...settings });
      const invite = (who) =>
        invoke(who, "rdb.addMembers", { ...input, memberIds: [removed.id] });
      const expel = (who, memberId) =>
        invoke(who, "rdb.removeMember", { ...input, memberId });
      const readInputs = [
        [
          "data.query",
          { rdb, query_id: postId(), sql: "select id from public.people" },
        ],
        ["table.rows", { rdb, schema: "public", table: "people" }],
        ["entity.get", { rdb, entity: "person", key: ["1"] }],
      ];
      // Give the same Entity address a real visible row before checking its private response.
      const {
        changes: [person],
      } = await invoke(a, "entity.save", {
        rdb,
        branch,
        local_changes: [],
        name: "person",
        definition: {
          display_name: "Person",
          description: "",
          synonyms: [],
          key_schema: "public",
          key_table: "people",
          key_columns: ["id"],
          label_column: "name",
        },
      });
      await db.insert(entities).values({
        id: person.after.id,
        name: person.name,
        workspaceId: rdb,
        rdbId: rdb,
        snapshot: person.after,
      });
      const checkReadable = async (who) => {
        const [query, rows, detail] = await Promise.all(
          readInputs.map(([name, args]) => invoke(who, name, args)),
        );
        assert.ok(query.rows.length && rows.rows.length);
        assert.equal(detail.state, "ready");
      };
      const checkHidden = async (who) => {
        assert.deepEqual(await invoke(who, "rdb.list", {}), { rdbs: [] });
        for (const [name, args] of readInputs)
          await assert.rejects(invoke(who, name, args), {
            status: 404,
            code: "not_found",
          });
      };
      await checkReadable(outside);
      await assert.rejects(invite(b), { code: "forbidden" });
      await invoke(a, "rdb.setMemberRole", {
        ...input,
        memberId: b.id,
        role: "admin",
      });
      assert.equal((await invite(b)).changed, true);
      assert.equal((await invite(a)).changed, false);
      await assert.rejects(expel(b, a.id), { code: "forbidden" });
      await assert.rejects(
        invoke(b, "rdb.setMemberRole", {
          ...input,
          memberId: removed.id,
          role: "admin",
        }),
        { code: "forbidden" },
      );
      const stop = attachEvents(
        transport.server,
        db,
        registry,
        a.state.secret,
        (...args) => db.$client.listen(...args),
      );
      const clients = [];
      try {
        const author = watch(transport.origin, a),
          reader = watch(transport.origin, b);
        const liveRemoved = watch(transport.origin, removed);
        const liveOutside = watch(transport.origin, outside);
        clients.push(author, reader, liveRemoved, liveOutside);
        const [start] = await Promise.all([
          author.until("events.ready"),
          reader.until("events.ready"),
          liveRemoved.until("events.ready"),
          liveOutside.until("events.ready"),
        ]);
        const privateSettings = {
          visibility: "private",
          display_name: "Private data",
        };
        const updated = await Promise.all([
          settings(b, privateSettings),
          settings(a, privateSettings),
        ]);
        assert.deepEqual(updated.map((result) => result.changed).sort(), [
          false,
          true,
        ]);
        assert.ok(updated.every((result) => result.require_review));
        assert.deepEqual(
          (await liveOutside.until("rdb.accessRevoked")).payload,
          input,
        );
        await checkHidden(outside);
        await checkReadable(removed);
        assert.equal(
          (await invoke(removed, "rdb.get", input)).display_name,
          "Private data",
        );
        assert.equal((await expel(a, removed.id)).changed, true);
        assert.equal((await expel(a, removed.id)).changed, false);
        const lost = await liveRemoved.until("rdb.accessRevoked");
        assert.deepEqual(lost.payload, input);
        await checkHidden(removed);
        const merge = () =>
          invoke(b, "pullRequest.merge", {
            pullRequestId: newPull.id,
            expectedDataVersion: 1,
          });
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`insert into public.people(id,name) values(2,'Conflict')`;
        });
        await assert.rejects(merge(), { code: "not_mergeable" });
        const emitted = () =>
          db.select().from(events).where(eq(events.type, "data.changed"));
        assert.equal((await emitted()).length, 0);
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`delete from public.people where name='Conflict'`;
        });
        await merge();
        await merge();
        const expected = {
          rdbId: rdb,
          schema: "public",
          table: "people",
          primaryKeys: [original.changes[0].primaryKey],
        };
        for (const e of await Promise.all([
          author.until("data.changed"),
          reader.until("data.changed"),
        ]))
          assert.deepEqual(e.payload, expected);
        assert.equal((await emitted()).length, 1);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        // A later workspace event proves replay traversed the data event while access was revoked.
        await db.transaction((tx) =>
          commandContext(
            db,
            tx,
            { workspaceId: rdb, memberId: a.id, role: "owner" },
            [],
          ).emit("qa.barrier", {}, { type: "workspace" }),
        );
        await liveRemoved.until("qa.barrier");
        await liveOutside.until("qa.barrier");
        for (const stream of [liveRemoved, liveOutside])
          assert.equal(
            stream.messages.some((e) => e.type === "data.changed"),
            false,
          );
        assert.equal((await invite(a)).changed, true);
        assert.deepEqual(
          (await liveRemoved.until("rdb.memberChanged", lost.sequence)).payload,
          { rdbId: rdb, memberId: removed.id, role: "member" },
        );
        await checkReadable(removed);
        await checkHidden(outside);
        const revoked = watch(transport.origin, b, start.sequence);
        clients.push(revoked);
        await revoked.until("qa.barrier");
        assert.equal(
          revoked.messages.filter((e) => e.type === "data.changed").length,
          0,
        );
        assert.equal(
          author.messages.filter((e) => e.type === "data.changed").length,
          1,
        );
        // The workspace Owner can still open the RDB after its reader loses access to the table.
        await db.$client.begin(async (tx) => {
          await tx`set local role ws_sql_writer`;
          await tx`revoke select on public.people from ws_sql_reader`;
        });
        const tableRevoked = watch(transport.origin, a, start.sequence);
        clients.push(tableRevoked);
        await tableRevoked.until("qa.barrier");
        assert.equal(
          tableRevoked.messages.filter((e) => e.type === "data.changed").length,
          0,
        );
        t.diagnostic(
          JSON.stringify({
            ordinaryRepliesOnOld: 0,
            draft: id,
            replacement: newPull.id,
            memberOnlyDenials: 4,
            privateNonmember: ["data.query", "table.rows", "entity.get"].map(
              (name) => [name, 404],
            ),
            removedReaderDataEvents: liveRemoved.messages.filter(
              (e) => e.type === "data.changed",
            ).length,
            restoredReaderRole: (await invoke(removed, "rdb.get", input))
              .my_role,
            tableEvents: 1,
            afterRevocation: 0,
            afterTableRevocation: 0,
          }),
        );
      } finally {
        for (const c of clients) c.socket.terminate();
        stop();
      }
    },
    true,
  );
});
