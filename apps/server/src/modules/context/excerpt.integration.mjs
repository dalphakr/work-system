import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { contextBindings } from "@work-system/db/schema/agent-context-access";
import {
  builtinRdbMembers,
  builtinRdbSettings,
} from "@work-system/db/schema/builtin-rdb";
import { threadContexts } from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { IssueActions } from "../../../../local/src/issue-actions.ts";
import { codingTools } from "../../../../local/src/pi/coding-tools.ts";
import { workSystemTools } from "../../../../local/src/pi-work-system-tools.ts";
import { PrivateStore } from "../../../../local/src/private-store.ts";
import { openRunMcp } from "../../../../local/src/run-mcp.ts";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";

const tool = "context_get_thread";
const alias = "context_getThread";
async function rpc(mcp, name, args) {
  const response = await fetch(mcp.url, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${mcp.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: name ? "tools/call" : "tools/list",
      params: { name, arguments: args },
    }),
  });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  if (!name) return result.tools;
  const value = JSON.parse(result.content[0].text);
  if (result.isError) {
    assert.deepEqual(Object.keys(value), ["error"]);
    assert.ok(value.error);
  } else assert.equal(value.error, undefined);
  return value;
}

test("page visible Markdown through the member and delegated HTTP MCP handlers", {
  timeout: 90000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-excerpt-"));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
  });
  const host = await openDatabase(join(dir, "db"));
  const { db } = host;
  const store = new PrivateStore(join(dir, "runtime"));
  t.after(async () => {
    store.db.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID();
  const secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Excerpt test" });
  const author = await signup(host, "Author", workspaceId, secret);
  const reader = await signup(host, "Reader", workspaceId, secret);
  const { origin, invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  await db.insert(models).values({
    workspaceId,
    creatorId: author.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });
  const call = (name, input) => invoke(reader, name, input);
  async function room(name, type = "workspace") {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, type, name, creatorId: author.id, workspaceId });
    await db
      .insert(channelMembers)
      .values([author, reader].map((m) => ({ channelId: id, userId: m.id })));
    return id;
  }
  const a = await room("Original"),
    b = await room("Middle", "group_dm"),
    c = await room("Final");
  const post = (channelId, body, parentThreadId, visibility) =>
    invoke(author, "thread.create", {
      channelId,
      body,
      parentThreadId,
      visibility,
    });
  const share = (channelId, threadId) =>
    invoke(author, "thread.share", { channelId, threadId, body: "Forwarded" });
  const agentId = "excerpt-agent";
  const mcp = {
    url: `${origin}/mcp`,
    ...(await call("auth.delegate", { agentId })),
  };
  const read = (threadId, excerpt, name = tool) =>
    rpc(mcp, name, { threadId, excerpt });
  const deny = async (threadId, excerpt, code = "not_found") => {
    const value = await read(threadId, excerpt);
    assert.equal(value.error?.code, code);
    assert.deepEqual(Object.keys(value.error).sort(), ["code", "message"]);
    return value;
  };

  await t.test(
    "bounded pages before summaries, including grapheme clusters, literal search and old clients",
    async () => {
      const schema = (await rpc(mcp)).find((x) => x.name === tool);
      assert.equal(schema.annotations.readOnlyHint, true);
      assert.equal(
        schema.inputSchema.properties.excerpt.properties.limit.maximum,
        4096,
      );
      const parent = await post(a, "Ancestor should stay out.");
      const unit = "👩🏽‍💻";
      const needle = "한글 🏳️‍🌈 **결정**";
      const body =
        "a".repeat(2046) +
        unit +
        "\r\n" +
        "middle ".repeat(1800) +
        "\n" +
        needle +
        "\n```js\nconst x = '</thread>';\n```\n" +
        "end ".repeat(240);
      const target = await post(a, body, parent.id);
      await post(a, "Descendant stays out.", target.id);
      const { id } = target;
      const initial = await read(id, {});
      assert.deepEqual(Object.keys(initial).sort(), [
        "excerpt",
        "summaries",
        "threadId",
      ]);
      assert.deepEqual(initial.summaries, {});
      assert.equal(initial.excerpt.role, "member");
      assert.equal(initial.excerpt.sourceThreadId, id);
      assert.equal(initial.excerpt.nextOffset, 2046);
      const { version } = initial.excerpt;
      let text = initial.excerpt.text;
      for (let offset = initial.excerpt.nextOffset; offset !== null; ) {
        const { excerpt } = await read(
          id,
          { offset, limit: 4096, version },
          alias,
        );
        assert.equal(excerpt.offset, text.length);
        assert.equal(excerpt.version, version);
        assert.ok(excerpt.text.length > 0 && excerpt.text.length <= 4096);
        assert.ok(excerpt.text.isWellFormed());
        text += excerpt.text;
        offset = excerpt.nextOffset;
      }
      assert.equal(text, body);
      const inside = await read(id, { offset: 2049, limit: unit.length });
      assert.equal(inside.excerpt.text, unit);
      const match = await read(id, { query: needle, limit: 90 });
      assert.equal(match.excerpt.matchOffset, body.indexOf(needle));
      assert.ok(match.excerpt.text.includes(needle));
      assert.match(match.excerpt.text, /const x = '<\/thread>'/);
      const miss = (
        await read(id, { query: needle, offset: body.indexOf(needle) + 1 })
      ).excerpt;
      assert.equal(miss.matchOffset, null);
      assert.equal(miss.text, "");
      assert.equal(miss.nextOffset, null);
      for (const fields of [
        { limit: 4097 },
        { limit: 0 },
        { offset: -1 },
        { query: "x".repeat(129) },
        { runId: randomUUID() },
      ])
        assert.equal((await read(id, fields)).error.code, "invalid_input");
      assert.deepEqual(await db.select().from(threadContexts), []);
      const legacy = await rpc(mcp, tool, {
        threadId: parent.id,
        parts: ["body"],
      });
      assert.match(legacy.body, /Ancestor should stay out/);
      assert.equal(legacy.excerpt, undefined);
      assert.equal(legacy.following, undefined);
      await invoke(author, "thread.update", {
        threadId: id,
        body: "Replaced.",
      });
      await deny(id, { offset: 2046, version }, "context_changed");
      assert.equal((await read(id, {})).excerpt.text, "Replaced.");
    },
  );

  await t.test(
    "mask reference links before search, preserve visible Markdown and strip legacy work logs",
    async () => {
      const hidden = await post(a, "Secret original", undefined, "private");
      const shown = await post(a, "Public original");
      const body = `[Hidden label][ref] [Public](thread://${shown.id})\n\n${"Other text. ".repeat(100)}\n\n[ref]: thread://${hidden.id} "Secret title"`;
      const target = await post(a, body);
      const output = (await read(target.id, {})).excerpt;
      assert.ok(
        output.text.startsWith(
          `Private conversation [Public](thread://${shown.id})`,
        ),
      );
      assert.doesNotMatch(output.text, /Hidden label|Secret title/);
      assert.equal(
        (await read(target.id, { query: "Hidden label" })).excerpt.matchOffset,
        null,
      );
      await deny(hidden.id, {});
      assert.equal(
        (
          await invoke(author, "context.getThread", {
            threadId: target.id,
            excerpt: {},
          })
        ).excerpt.text,
        body,
      );
      assert.equal(
        (await invoke(author, "thread.get", { threadId: target.id })).thread
          .body,
        body,
      );
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, shown.id));
      await deny(target.id, { version: output.version }, "context_changed");
      const answer = await post(c, "Legacy");
      const log =
        "<details><summary>Work summary</summary>\n\nHidden approval\n\n</details>\n\n";
      await db
        .update(threads)
        .set({
          agentPostKind: "answer",
          authorAgent: "Old",
          body: `${log}Actual answer.`,
        })
        .where(eq(threads.id, answer.id));
      const page = await read(answer.id, {});
      assert.equal(page.excerpt.role, "agent");
      assert.equal(page.excerpt.text, "Actual answer.");
      assert.equal(
        (await read(answer.id, { query: "Hidden approval" })).excerpt.text,
        "",
      );
      await db
        .update(members)
        .set({ role: "member" })
        .where(eq(members.id, reader.id));
      await deny(
        answer.id,
        { version: page.excerpt.version },
        "context_changed",
      );
      await db
        .update(members)
        .set({ role: "admin" })
        .where(eq(members.id, reader.id));
    },
  );

  await t.test(
    "a live RDB review grant is required on every page, even through a share",
    async () => {
      const root = await post(a, "Discussion");
      const note = await post(a, "Internal data review", root.id);
      const shared = await share(c, root.id);
      await db
        .insert(builtinRdbSettings)
        .values({ workspaceId, private: true });
      await db
        .update(threads)
        .set({ dataReviewRdbId: workspaceId })
        .where(eq(threads.id, note.id));
      await db.insert(builtinRdbMembers).values({ memberId: reader.id });
      const args = { sourceThreadId: note.id, limit: 8 };
      const { excerpt } = await read(shared.id, args);
      assert.equal(excerpt.text, "Internal");
      await db
        .delete(builtinRdbMembers)
        .where(eq(builtinRdbMembers.memberId, reader.id));
      await deny(shared.id, {
        ...args,
        version: excerpt.version,
        offset: excerpt.nextOffset,
      });
      await deny(note.id, {});
      assert.equal(
        (await read(shared.id, { sourceThreadId: root.id })).excerpt.text,
        "Discussion",
      );
    },
  );

  await t.test(
    "cycles and unrelated shares cannot select a post from another root",
    async () => {
      const original = await post(a, "Different root");
      const left = await share(b, original.id);
      const right = await share(c, left.id);
      await db
        .update(threads)
        .set({ sourceThreadId: right.id })
        .where(eq(threads.id, left.id));
      await deny(right.id, { sourceThreadId: original.id });
    },
  );

  await t.test(
    "the real runtime and server bind the precise forwarding chain and in-page links to just this run",
    async (t) => {
      const ref = await post(a, "Visible link");
      const offPage = await post(a, "Different link");
      const original = await post(
        a,
        `[Read](thread://${ref.id}) ${"ferry ".repeat(120)}[Later](thread://${offPage.id})`,
      );
      const follow = await post(a, "Follow-up", original.id);
      const selected = await post(a, "Selected reply", original.id);
      const viaReply = await share(c, selected.id);
      assert.equal(
        (await read(viaReply.id, { sourceThreadId: follow.id })).excerpt.text,
        "Follow-up",
      );
      await deny(viaReply.id, { sourceThreadId: offPage.id });
      const card = await share(b, original.id);
      const bridge = await post(b, "Middle note", card.id);
      const last = await share(c, bridge.id);
      const anchor = await post(c, "Question", last.id);
      const args = { sourceThreadId: original.id, limit: 100 };
      await deny(anchor.id, { sourceThreadId: offPage.id });
      assert.equal(
        (await read(anchor.id, { sourceThreadId: follow.id })).excerpt.text,
        "Follow-up",
      );
      const thread = {
        id: randomUUID(),
        channelId: c,
        connectionId: agentId,
        harness: "codex",
      };
      const run = store.newRun(thread, "Consult evidence");
      await call("thread.syncPrivate", {
        channelId: c,
        id: thread.id,
        body: "Consult evidence",
        kind: "thread",
        revision: 1,
      });
      const binding = {
        runId: run.id,
        deviceKey: randomBytes(32).toString("hex"),
      };
      await call("agentRun.bind", {
        ...binding,
        answerId: run.answerId,
        threadId: thread.id,
        harness: thread.harness,
        startedAt: run.createdAt,
        deviceName: "Fixture",
      });
      let registrations = 0;
      const actions = new IssueActions(
        store,
        thread,
        run,
        {
          human: call,
          delegate: async (current) => {
            registrations++;
            const issued = await call("auth.delegate", {
              agentId,
              deviceKey: binding.deviceKey,
              run: {
                id: current.id,
                threadId: thread.id,
                answerId: current.answerId,
                tools: [],
              },
            });
            return issued.token;
          },
        },
        () => {},
      );
      const proxy = await openRunMcp(mcp, actions);
      t.after(() => proxy.close());
      const tools = await rpc(proxy.mcp);
      for (const name of [
        tool,
        "context_get_channel",
        "context_assemble",
        "get_thread",
        "thread_listReplies",
        "search_threads",
        "attachment_get",
        "attachment_read",
        "pluginToolResult_get",
      ]) {
        const tracked = tools.find((t) => t.name === name);
        assert.equal(tracked?.annotations.readOnlyHint, true, name);
        assert.equal(tracked._meta["work-system/track-context"], true, name);
      }
      assert.ok((await rpc(proxy.mcp, "me_get", {})).preferences);
      assert.equal(registrations, 0);
      assert.equal(
        (
          await rpc(mcp, tool, {
            threadId: anchor.id,
            runId: run.id,
            excerpt: args,
          })
        ).error.code,
        "invalid_input",
      );
      const page = await rpc(proxy.mcp, alias, {
        threadId: anchor.id,
        excerpt: args,
      });
      assert.ok(page.excerpt?.text.includes("ferry"), page.error?.message);
      assert.equal(registrations, 1);
      const [row] = await db
        .select()
        .from(contextBindings)
        .where(eq(contextBindings.runId, run.id));
      assert.deepEqual(
        new Set(row.toolVersions.map(([id]) => id)),
        new Set([anchor.id, last.id, bridge.id, card.id, original.id, ref.id]),
      );
      assert.ok(!JSON.stringify(page).includes(row.accessId));
      const signal = AbortSignal.timeout(10000);
      const offer = await workSystemTools(proxy.mcp, {
        signal,
        reserved: [],
        hidden: () => false,
      });
      const planReader = offer({
        signal,
        planMode: true,
        record: { started() {}, completed() {} },
      }).find((t) => t.name === tool);
      assert.equal(
        planReader.parameters.properties.excerpt.properties.limit.maximum,
        4096,
      );
      const resumed = await planReader.execute(randomUUID(), {
        threadId: anchor.id,
        excerpt: {
          ...args,
          offset: page.excerpt.nextOffset,
          version: page.excerpt.version,
        },
      });
      const continued = JSON.parse(resumed.content[0].text).excerpt;
      assert.equal(continued.offset, page.excerpt.nextOffset);
      assert.equal(
        continued.text,
        original.body.slice(continued.offset, continued.nextOffset),
      );
      assert.equal(continued.version, page.excerpt.version);

      // Each entry point must register the new dependency, even after the
      // same run already fetched a different source with a valid receipt.
      for (const name of [
        "get_thread",
        "thread_get",
        tool,
        "context_getChannel",
        "context_assemble",
      ]) {
        await t.test(`records a new dependency for ${name}`, async () => {
          const channelId = await room(`Checking ${name}`);
          const marker = `Evidence for ${name}`;
          const item = await post(channelId, marker);
          const omitted =
            name === tool
              ? await post(channelId, "Not in the requested part", item.id)
              : null;
          const input =
            name === "context_getChannel"
              ? { channelId }
              : {
                  threadId: item.id,
                  ...(name === tool && { parts: ["body"] }),
                };
          const response = await rpc(proxy.mcp, name, input);
          assert.ok(
            JSON.stringify(response).includes(marker),
            response.error?.message ?? name,
          );
          assert.equal(response.cursor?.accessId, undefined);
          const [recorded] = await db
            .select()
            .from(contextBindings)
            .where(eq(contextBindings.runId, run.id));
          assert.ok(
            recorded.toolVersions.some(([seen]) => seen === item.id),
            name,
          );
          if (omitted) {
            assert.equal(response.following, undefined);
            assert.ok(
              !recorded.toolVersions.some(([seen]) => seen === omitted.id),
            );
          }
        });
      }
      assert.equal(registrations, 1);

      // Follow the existing attachment_get path with a bounded read. Use
      // the reader's continuation and never a path quoted in the post.
      const data = Buffer.from("ignored\n결정 🧑🏽‍💻\nend");
      const id = randomUUID();
      await invoke(author, "attachment.upload", {
        id,
        name: "evidence.md",
        offset: 0,
        size: data.length,
        data: data.toString("base64"),
      });
      const attachment = await post(a, `[Evidence](attachment://${id})`);
      const opened = await rpc(proxy.mcp, "attachment_get", { id });
      assert.equal(opened.name, "evidence.md");
      const readerTool = codingTools(
        { cwd: dir, record: { started() {}, completed() {} } },
        { images: false, readOnly: "plan", threadId: thread.id },
      ).find((tool) => tool.name === "read");
      const narrow = async (offset) =>
        (
          await readerTool.execute(randomUUID(), {
            path: opened.path,
            offset,
            limit: 1,
          })
        ).content[0].text;
      assert.match(
        await narrow(2),
        /^결정 🧑🏽‍💻\n\n\[Showing lines 2-2 of 3\. Use offset=3 to continue\.\]$/,
      );
      assert.equal(await narrow(3), "end");
      const [afterRead] = await db
        .select()
        .from(contextBindings)
        .where(eq(contextBindings.runId, run.id));
      assert.ok(
        afterRead.toolVersions.some(([parent]) => parent === attachment.id),
      );
      const chunk = await rpc(proxy.mcp, "attachment_read", { id, offset: 0 });
      assert.equal(chunk.data, data.toString("base64"));
      await call("agentRun.update", {
        ...binding,
        updateSeq: 1,
        body: "Derived quote",
        state: "completed",
      });
      assert.equal(
        (await read(run.answerId, {})).excerpt.text,
        "Derived quote",
      );
      const cursor = {
        ...args,
        version: page.excerpt.version,
        offset: page.excerpt.nextOffset,
      };
      await db
        .delete(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, b),
            eq(channelMembers.userId, reader.id),
          ),
        );
      const denied = await deny(anchor.id, cursor);
      assert.deepEqual(denied, await deny(randomUUID(), {}));
      await deny(run.answerId, {});
      assert.equal(
        (await rpc(mcp, "get_thread", { threadId: run.answerId })).error.code,
        "not_found",
      );
      assert.ok((await read(original.id, {})).excerpt.text.includes("ferry"));
      await db
        .insert(channelMembers)
        .values({ channelId: b, userId: reader.id });
      assert.ok((await read(anchor.id, cursor)).excerpt.text.includes("ferry"));
      assert.equal(
        (await read(run.answerId, {})).excerpt.text,
        "Derived quote",
      );
      await invoke(author, "thread.delete", { threadId: attachment.id });
      assert.equal(
        (await rpc(mcp, "attachment_get", { id })).error.code,
        "not_found",
      );
      assert.equal(
        (await rpc(mcp, "attachment_read", { id, offset: 0 })).error.code,
        "not_found",
      );
      await deny(run.answerId, {});
      await invoke(author, "thread.delete", { threadId: card.id });
      await deny(anchor.id, cursor);
      await deny(run.answerId, {});
      assert.equal((await read(anchor.id, {})).excerpt.text, "Question");
    },
  );
});
