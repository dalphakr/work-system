import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, workspaces } from "@work-system/db/schema/account";
import {
  channelContexts,
  threadContexts,
} from "@work-system/db/schema/context";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";

const literal =
  "- Goal [12345678-abcd-4111-bbbb-111111111111 @ 2026-10-01T04:30:00.000Z] **Read [ID]**";
const earlier = ["preceding"];
const replies = ["following"];
const both = ["body", "following"];
const visible = (entries) => entries.map((e) => e.text).join("\n");
const bullets = (facts) => facts.map((f) => `- ${f.quote}`).join("\n");
const metadata = (entries) => entries.map(({ text, ...details }) => details);

test("member preview uses current, authorized conversation evidence", {
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-preview-"));
  const old = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const host = await openDatabase(dir);
  const { db } = host;
  const prompts = [];
  let duringRank;
  const runner = createServer(async (req, res) => {
    const input = [];
    for await (const chunk of req) input.push(chunk);
    prompts.push(
      JSON.parse(Buffer.concat(input).toString()).messages[0].content,
    );
    const hook = duringRank;
    duringRank = undefined;
    await hook?.();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: '{"keep":[0,1]}' } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
    );
  });
  await new Promise((resolve) => runner.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => runner.close(resolve));
    await host.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const secret = randomBytes(32).toString("hex");
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Preview tests" });
  const author = await signup(host, "Author", workspaceId, secret);
  const reader = await signup(host, "Reader", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, author.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, reader.id));
  const { origin, invoke } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  await invoke(author, "workspace_model.set", {
    modelId: "synthetic",
    alias: "Preview",
    apiKey: "local-test",
    baseUrl: `http://127.0.0.1:${runner.address().port}/v1`,
  });
  const room = async (name, type = "workspace") => {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, type, name, creatorId: author.id, workspaceId });
    await db
      .insert(channelMembers)
      .values([author, reader].map((m) => ({ channelId: id, userId: m.id })));
    return id;
  };
  const leave = (channelId) =>
    db
      .delete(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channelId),
          eq(channelMembers.userId, reader.id),
        ),
      );
  const joinRoom = (channelId) =>
    db.insert(channelMembers).values({ channelId, userId: reader.id });
  const post = (channelId, body, parentThreadId, visibility) =>
    invoke(author, "thread.create", {
      channelId,
      body,
      parentThreadId,
      visibility,
    });
  const answer = async (root, n, line) => {
    for (let i = 0; i < n; i++) await post(root.channelId, line(i), root.id);
  };
  const read = (threadId, parts) =>
    invoke(reader, "context.getThread", { threadId, parts });
  const preview = async (threadId, parts, who = reader) => {
    const result = await invoke(who, "context.getThread", {
      threadId,
      parts,
      preview: true,
    });
    for (const key of ["preceding", "body", "following"])
      assert.ok(!Object.hasOwn(result, key));
    assert.deepEqual(Object.keys(result.sections), parts);
    return result;
  };
  const edit = (threadId, part, summary) =>
    invoke(author, "context.editThread", { threadId, part, summary });
  const stored = async (id) =>
    (
      await db
        .select()
        .from(threadContexts)
        .where(eq(threadContexts.threadId, id))
    )[0];

  await t.test(
    "long Body and Replies retain exact selected quotes and stable defaults, storage and MCP",
    async () => {
      const roomId = await room("Docks");
      const root = await post(
        roomId,
        `${literal}\n${"Bring blue crates. ".repeat(680)}`,
      );
      const statements = [
        "The bridge passed inspection. A permit remains pending.",
        literal,
        "Result from the last crew: seven checks passed.",
        "Open both gates when the permit arrives.",
      ];
      await answer(
        root,
        36,
        (i) => statements[i] ?? `Decision: put bay ${i} into service.`,
      );
      const wire = await read(root.id, both);
      const saved = await stored(root.id);
      const snapshot = await invoke(reader, "context.assemble", {
        threadId: root.id,
      });
      const calls = prompts.length;
      const shown = await preview(root.id, both);
      for (const part of both) {
        const facts = saved[`${part}Memory`].facts;
        assert.ok(facts.length);
        assert.equal(wire.summaries[part].summary, saved[`${part}Summary`]);
        assert.ok(wire[part].includes(saved[`${part}Summary`]));
        assert.ok(snapshot.context.includes(saved[`${part}Summary`]));
        assert.equal(shown.summaries[part].summary, bullets(facts));
        assert.equal(shown.sections[part][0].text, bullets(facts));
        assert.deepEqual(
          metadata(shown.sections[part]),
          metadata(wire.sections[part]),
        );
        assert.ok(visible(shown.sections[part]).includes(literal));
      }
      const lines = shown.summaries.following.summary.split("\n");
      for (const quote of statements)
        assert.ok(lines.includes(`- ${quote}`), quote);
      assert.ok(
        saved.followingMemory.facts.some(
          (f) => f.kind === "Open" && f.quote === statements[0],
        ),
      );
      assert.ok(saved.followingSummary.includes("- Open ["));
      assert.equal(shown.sections.following[0].threadIds.length, 36);
      assert.deepEqual(await read(root.id, both), wire);
      assert.deepEqual(await stored(root.id), saved);
      const next = await invoke(reader, "context.assemble", {
        threadId: root.id,
        cursor: snapshot.cursor,
      });
      assert.equal(next.context, "");
      assert.equal(next.composition.mode, "delta");
      const { token } = await invoke(reader, "auth.delegate", {
        agentId: "preview-test",
      });
      const rpc = async (method, params) => {
        const response = await fetch(`${origin}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        assert.equal(response.status, 200);
        return (await response.json()).result;
      };
      const tool = (await rpc("tools/list", {})).tools.find(
        (x) => x.name === "context_get_thread",
      );
      for (const name of ["preview", "summariesOnly", "excludePrivateThreads"])
        assert.ok(!Object.hasOwn(tool.inputSchema.properties, name));
      for (const extra of [{}, { preview: true }, { summariesOnly: true }]) {
        const response = await rpc("tools/call", {
          name: tool.name,
          arguments: { threadId: root.id, parts: both, ...extra },
        });
        assert.equal(response.content[0].text, JSON.stringify(wire));
      }
      const args = { threadId: root.id, excerpt: { limit: 100 } };
      assert.deepEqual(
        await invoke(reader, "context.getThread", { ...args, preview: true }),
        await invoke(reader, "context.getThread", args),
      );
      assert.equal(prompts.length, calls);
    },
  );

  await t.test(
    "automatic Earlier and changed ranges use preview facts without saving the presentation",
    async () => {
      const roomId = await room("Assignments");
      const root = await post(roomId, "A handwritten list.");
      await answer(root, 32, (i) => `Shelf ${i} **north**`);
      const focus = await post(roomId, "What else is needed?");
      const shown = await preview(focus.id, earlier);
      const storedRoot = await stored(root.id);
      const summary = shown.sections.preceding.find(
        (p) => p.kind === "summary",
      );
      assert.ok(storedRoot.followingSummary.startsWith("- ["));
      assert.equal(summary.text, bullets(storedRoot.followingMemory.facts));
      assert.equal(
        shown.summaries.preceding.summary,
        `A handwritten list.\n\n${summary.text}`,
      );
      const saved = await stored(focus.id);
      const original = await read(focus.id, earlier);
      assert.equal(original.summaries.preceding.summary, saved.preceding);
      assert.ok(saved.preceding.includes(storedRoot.followingSummary));
      assert.deepEqual(
        shown.summaries.preceding.sources,
        original.summaries.preceding.sources,
      );
      // Reads of automatic Earlier can update its build timestamp. The
      // underlying Markdown, ordered source hashes and all edits must be stable.
      for (const response of [original, await read(focus.id, earlier)]) {
        assert.equal(response.summaries.preceding.summary, saved.preceding);
      }
      const reread = await stored(focus.id);
      assert.deepEqual(reread, {
        ...saved,
        precedingBuiltAt: reread.precedingBuiltAt,
      });
      t.diagnostic(
        `Automatic Earlier timestamps: ${[shown, original].map((p) => p.summaries.preceding.updatedAt).join(", ")}, ${reread.precedingBuiltAt.toISOString()}. Identical stored text and sources.`,
      );
      await edit(focus.id, "preceding", literal);
      const clean = await preview(focus.id, earlier);
      assert.equal(clean.summaries.preceding.summary, literal);
      assert.equal(clean.summaries.preceding.changesSinceEdit, 0);
      await answer(root, 22, (i) => `Change: shelf ${i} goes south.`);
      const current = await preview(root.id, replies);
      const changed = await preview(focus.id, earlier);
      const wire = await read(focus.id, earlier);
      assert.deepEqual(
        metadata(changed.sections.preceding),
        metadata(wire.sections.preceding),
      );
      const updates = changed.sections.preceding.filter((p) => p.afterEdit);
      assert.deepEqual(
        updates.map((p) => p.kind),
        ["change", "removed"],
      );
      assert.equal(updates[0].text, current.summaries.following.summary);
      assert.ok(
        wire.preceding.includes((await stored(root.id)).followingSummary),
      );
      assert.equal(changed.summaries.preceding.summary, literal);
      assert.equal(changed.summaries.preceding.changesSinceEdit, 2);
      const child = await post(roomId, "Inspect one more shelf.", focus.id);
      const inherited = await preview(child.id, earlier);
      assert.ok(inherited.sections.preceding.every((p) => !p.afterEdit));
      assert.ok(
        visible(inherited.sections.preceding).includes(updates[0].text),
      );
    },
  );

  await t.test(
    "an edit remains literal when later generated replies are appended, with live link access",
    async () => {
      const channel = await room("Printing");
      const privateRoom = await room("Reviewers", "group_dm");
      const secret = await post(privateRoom, "Proofreader.");
      const link = `[proofreader](thread://${secret.id})`;
      const manual = `${literal}\n\nResult **blue**. Open ${link}`;
      const root = await post(channel, "Prepare the print run. ".repeat(560));
      await answer(root, 33, (i) => `Cabinet ${i}`);
      await preview(root.id, both);
      for (const part of both) await edit(root.id, part, manual);
      const pure = await preview(root.id, both);
      for (const part of both)
        assert.equal(pure.summaries[part].summary, manual);
      await answer(root, 22, (i) => `Result ${i} confirmed. ${link}`);
      const appended = await preview(root.id, both);
      const row = await stored(root.id);
      const generated = row.followingMemory.facts;
      assert.ok(
        generated.length &&
          generated.every((f) => !f.quote.includes(secret.id)),
      );
      const mixed = `${manual}\n${bullets(generated)}`;
      assert.equal(appended.summaries.following.summary, mixed);
      assert.equal(appended.sections.following[0].kind, "edited");
      assert.equal(appended.sections.following[0].text, mixed);
      assert.ok(row.followingSummary.startsWith(`${manual}\n- Decision [`));
      assert.equal(row.followingManual.text, manual);
      await leave(privateRoom);
      const denied = await preview(root.id, both);
      for (const part of both) {
        assert.equal(
          denied.summaries[part].summary,
          appended.summaries[part].summary.replace(
            link,
            "Private conversation",
          ),
        );
        assert.equal(
          denied.sections[part][0].text,
          denied.summaries[part].summary,
        );
      }
      assert.ok(!JSON.stringify(denied).includes(secret.id));
      assert.ok(!JSON.stringify(denied).includes("proofreader"));
      assert.deepEqual(await stored(root.id), row);
      const mobile = await invoke(reader, "context.getThread", {
        threadId: root.id,
        parts: both,
        summariesOnly: true,
        excludePrivateThreads: true,
      });
      assert.deepEqual(mobile.summaries, denied.summaries);
      await joinRoom(privateRoom);
      assert.deepEqual(await preview(root.id, both), appended);
      const reset = (revision) =>
        invoke(reader, "context.editThread", {
          threadId: root.id,
          part: "following",
          reset: revision,
          excludePrivateThreads: true,
        });
      await assert.rejects(reset(mobile.summaries.following), {
        code: "summary_changed",
      });
      assert.equal(await reset(appended.summaries.following), null);
      const cleared = await stored(root.id);
      assert.equal(cleared.followingMemory, null);
      assert.equal(cleared.followingManual, null);
      assert.deepEqual(cleared.bodyManual, row.bodyManual);
    },
  );

  const share = (room, root, body) =>
    invoke(author, "thread.share", {
      channelId: room,
      threadId: root.id,
      body,
    });
  const phone = (threadId, options = {}) =>
    invoke(author, "context.getThread", {
      threadId,
      excludePrivateThreads: true,
      ...options,
    });
  await t.test(
    "mobile Earlier filters before the root limit and attributes only the displayed Markdown",
    async () => {
      const channel = await room("Shift notes");
      const root = await post(channel, "Morning 📋");
      const draft = await post(channel, "Personal note", root.id, "private");
      const reply = await post(channel, "Ask again", root.id);
      const link = `[personal draft](thread://${draft.id})`;
      await invoke(author, "thread.update", {
        threadId: reply.id,
        body: `Ask ${link}.`,
      });
      for (let i = 0; i < 10; i++)
        await post(channel, `Private entry ${i}`, undefined, "private");
      const focus = await post(channel, "Next shift");
      const desktop = await preview(focus.id, earlier, author);
      const cached = await stored(focus.id);
      const compact = { parts: earlier, summariesOnly: true };
      const result = await phone(focus.id, compact);
      const note = result.summaries.preceding;
      assert.deepEqual(Object.keys(result).sort(), ["summaries", "threadId"]);
      assert.deepEqual(note.sources, [root.id, reply.id]);
      const masked = "Ask Private conversation.";
      assert.equal(note.summary, [root.body, masked].join("\n\n"));
      assert.deepEqual(
        note.bylines,
        [root, reply].map((p) => ({
          threadId: p.id,
          author: "Author",
          postedAt: new Date(p.publishedAt ?? p.createdAt).toISOString(),
          codeUnits: p === root ? root.body.length : masked.length,
        })),
      );
      assert.deepEqual(await stored(focus.id), cached);
      assert.equal(desktop.summaries.preceding.bylines, undefined);
      assert.equal(
        (await read(focus.id, earlier)).summaries.preceding.bylines,
        undefined,
      );
      const edit = {
        threadId: focus.id,
        part: "preceding",
        excludePrivateThreads: true,
      };
      const receipt = await invoke(author, "context.editThread", {
        ...edit,
        summary: `Review ${link}`,
      });
      assert.equal(receipt.summary, "Review Private conversation");
      const edited = (await phone(focus.id, compact)).summaries.preceding;
      assert.equal(edited.summary, receipt.summary);
      assert.equal(edited.bylines, undefined);
      assert.equal(
        (await preview(focus.id, earlier, author)).summaries.preceding.summary,
        `Review ${link}`,
      );
      assert.equal(
        await invoke(author, "context.editThread", { ...edit, reset: edited }),
        null,
      );
      await assert.rejects(
        invoke(author, "context.editThread", {
          ...edit,
          threadId: draft.id,
          summary: "Unavailable",
        }),
        { code: "not_found" },
      );
    },
  );

  await t.test(
    "mobile context and excerpt pages stop at a private branch on a shared path",
    async () => {
      const source = await post(await room("Origin"), "Shared source");
      const draft = await post(
        source.channelId,
        "Personal appendix",
        source.id,
        "private",
      );
      const via = await share(await room("Via"), source, "Forwarded");
      const card = await share(await room("Destination"), via, "Open this");
      const page = (sourceThreadId) =>
        phone(card.id, { excerpt: { sourceThreadId } });
      const full = await preview(card.id, earlier, author);
      assert.ok(visible(full.sections.preceding).includes(draft.body));
      const filtered = await phone(card.id, { parts: earlier, preview: true });
      assert.ok(visible(filtered.sections.preceding).includes(source.body));
      assert.ok(!JSON.stringify(filtered).includes(draft.id));
      assert.ok(!JSON.stringify(filtered).includes(draft.body));
      assert.equal((await page(source.id)).excerpt.text, source.body);
      await assert.rejects(page(draft.id), { code: "not_found" });
      await assert.rejects(phone(draft.id, { excerpt: {} }), {
        code: "not_found",
      });
      // Simulate a legacy forwarding path through an owner's private post.
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, via.id));
      const cut = await phone(card.id);
      for (const post of [source, via, draft]) {
        assert.ok(!JSON.stringify(cut).includes(post.id));
        assert.ok(!JSON.stringify(cut).includes(post.body));
      }
      await assert.rejects(page(source.id), { code: "not_found" });
      const desktop = await preview(card.id, earlier, author);
      assert.ok(visible(desktop.sections.preceding).includes(source.body));
    },
  );

  const channelRow = async (id) =>
    (
      await db
        .select()
        .from(channelContexts)
        .where(eq(channelContexts.channelId, id))
    )[0];
  await t.test(
    "shared channel notes, mixed extensions and protected intermediates are projected only for the current reader",
    async () => {
      const a = await room("Port files"),
        b = await room("Delegates", "group_dm"),
        c = await room("Launch");
      const restricted = await room("Staff", "group_dm");
      const target = await post(restricted, "Internal memo");
      const link = `[the supervisor](thread://${target.id})`;
      const note = `Open the notebook. ${literal}\n\n${link}`;
      const separate = await post(a, "Decision: reserve a crane.");
      const source = await post(a, `A raw note.\n\n${literal}`);
      const bridge = await share(b, source, "A draft from reviewers.");
      const card = await share(c, bridge, "The circulating copy.");
      const refresh = () => invoke(author, "context.refresh", { channelId: a });
      await refresh();
      const initial = await preview(card.id, earlier);
      const frame = (result) =>
        result.sections.preceding.find(
          (p) => p.shared && p.threadIds.length === 0,
        );
      assert.equal(frame(initial).text, `- ${separate.body}`);
      assert.equal(
        initial.sections.preceding.find((p) => p.threadIds.includes(source.id))
          .text,
        source.body,
      );
      assert.equal(initial.summaries.preceding.summary, "");
      assert.ok(
        (await read(card.id, earlier)).preceding.includes(`[${separate.id} @ `),
      );
      await invoke(author, "context.editChannel", {
        channelId: a,
        summary: note,
      });
      await post(a, "The cargo was verified. A signature remains pending.");
      await refresh();
      const saved = await channelRow(a);
      assert.ok(saved.memory.facts.length);
      const expected = `${note}\n${bullets(saved.memory.facts)}`;
      const mixed = await preview(card.id, earlier);
      assert.equal(frame(mixed).text, expected);
      assert.equal(frame(await read(card.id, earlier)).text, saved.summary);
      assert.deepEqual(await channelRow(a), saved);
      await leave(restricted);
      const hidden = await preview(card.id, earlier);
      assert.equal(
        frame(hidden).text,
        expected.replace(link, "Private conversation"),
      );
      assert.ok(!JSON.stringify(hidden).includes(target.id));
      await leave(b);
      const cut = await preview(card.id, ["preceding", "body"]);
      assert.ok(cut.sections.preceding.every((p) => !p.shared));
      for (const word of [
        bridge.id,
        source.id,
        "reviewers",
        "notebook",
        "cargo",
        literal,
      ])
        assert.ok(!JSON.stringify(cut).includes(word), word);
      assert.equal(cut.sections.body[0].text, card.body);
      await joinRoom(b);
      assert.equal(
        frame(await preview(card.id, earlier)).text,
        frame(hidden).text,
      );
    },
  );

  await t.test(
    "a narrow segmented branch excludes other subtrees, preserves raw Markdown and marks only the viewer's private text",
    async () => {
      const channel = await room("Manifest");
      const root = await post(channel, "Original memo");
      await answer(root, 38, (i) => `Log ${i}: ${"linen ".repeat(24)}`);
      const personal = await post(
        channel,
        `Private draft ${literal}`,
        root.id,
        "private",
      );
      const target = await post(
        channel,
        `<shared_from thread="typed">\n${literal}`,
        root.id,
      );
      const other = await post(channel, "Concessions inventory", root.id);
      const unrelated = await post(channel, "Oat milk and coffee", other.id);
      const wire = await read(target.id, earlier);
      const shown = await preview(target.id, ["preceding", "body"]);
      const items = shown.sections.preceding;
      assert.deepEqual(metadata(items), metadata(wire.sections.preceding));
      const segment = items.find((p) => p.kind === "summary");
      assert.ok(segment.threadIds.length > 1);
      assert.ok(segment.text.startsWith("- Log "));
      assert.ok(shown.summaries.preceding.summary.includes(segment.text));
      assert.equal(shown.sections.body[0].text, target.body);
      for (const id of [personal.id, unrelated.id, other.id])
        assert.ok(!JSON.stringify(shown).includes(id));
      assert.ok(!visible(items).includes("Private draft"));
      for (const p of items)
        for (const id of p.threadIds) assert.ok(!p.text.includes(id));
      const own = await preview(target.id, earlier, author);
      assert.ok(
        own.sections.preceding.some(
          (p) => p.private && p.text === personal.body,
        ),
      );
      assert.ok(!JSON.stringify(own.summaries).includes(personal.id));
      assert.ok(!own.summaries.preceding.summary.includes("Private draft"));
      const mobile = await phone(target.id, {
        parts: earlier,
        summariesOnly: true,
      });
      assert.ok(mobile.summaries.preceding.summary.includes(segment.text));
      assert.equal(mobile.summaries.preceding.bylines, undefined);
      assert.ok(!JSON.stringify(mobile).includes(personal.id));
    },
  );

  await t.test(
    "a lost intermediate during selection fails closed before preview",
    async () => {
      const a = await room("Packing"),
        b = await room("Approval", "group_dm"),
        c = await room("Handoff");
      const source = await post(
        a,
        `Decision: load only once. ${"Red boxes. ".repeat(1200)}`,
      );
      const bridge = await share(b, source, "Approval notes");
      const card = await share(c, bridge, "Check the date");
      duringRank = () => leave(b);
      await assert.rejects(preview(card.id, earlier), {
        code: "context_changed",
      });
      assert.equal(duringRank, undefined);
      const gone = await preview(card.id, earlier);
      assert.ok(!JSON.stringify(gone).includes(source.id));
      assert.ok(!visible(gone.sections.preceding).includes("Red boxes"));
    },
  );
});
