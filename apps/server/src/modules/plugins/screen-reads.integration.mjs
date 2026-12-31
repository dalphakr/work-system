import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import { pluginReleases, plugins } from "@work-system/db/schema/plugins";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { prepare } from "@work-system/plugin-runtime";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";
import { requests } from "../account/request.ts";
import {
  checkPersonal,
  personalModel,
} from "../transcription/model.fixture.mjs";

const missing = (e) => e.code === "not_found" && e.status === 404;

test("plugin screens read lists and records only inside their PB-07 range (07 PB-07, 04 command list)", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ws-plugin-screen-reads-"));
  const previousDataDir = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = directory;
  const { db, close } = await openDatabase(directory);
  t.after(async () => {
    await close();
    await rm(directory, { recursive: true, force: true });
    if (previousDataDir === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previousDataDir;
  });

  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Plugin screen reads" })
    .returning();
  const registry = makeRegistry();
  let plugin;

  async function member(name, role = "member") {
    const id = randomUUID();
    const sessionId = randomUUID();
    await db.insert(user).values({
      id,
      name,
      email: name.toLowerCase() + "@example.test",
    });
    await db.insert(members).values({ id, workspaceId: workspace.id, role });
    await db.insert(session).values({
      id: sessionId,
      userId: id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const state = {
      origin: "http://127.0.0.1:1",
      headers: new Headers(),
      responseHeaders: new Headers(),
      address: "127.0.0.1",
      secret: "plugin-screen-reads-secret",
      setupCode: "",
      sessionId,
    };
    const run = (command, input = {}) =>
      requests.run(state, () =>
        db.transaction((tx) => {
          const entry = registry.commands.get(command);
          return entry.run(
            entry.definition.input.parse(input),
            context(tx, { workspaceId: workspace.id, memberId: id, role }),
          );
        }),
      );
    return {
      id,
      run,
      openView: (input) =>
        run("plugin.open", { pluginId: plugin.id, ...input }),
      host: (viewId, name, input = {}) =>
        run("plugin.hostCommand", { viewId, name, input }),
    };
  }

  const jinsu = await member("Jinsu", "owner");
  const anna = await member("Anna");

  const bundle = prepare([
    {
      path: "plugin.json",
      bytes: Buffer.from(
        JSON.stringify({
          name: "screen-reads",
          version: "1.0.0",
          description: "PB-07 screen read fixture",
          extensions: {
            "work-system": {
              screens: [
                { type: "global", resource: "ui/screen.html" },
                { type: "thread", resource: "ui/screen.html" },
              ],
            },
          },
        }),
      ),
    },
    {
      path: "ui/screen.html",
      bytes: Buffer.from("<!doctype html><html><body>Reads</body></html>"),
    },
  ]);
  const releaseId = randomUUID();
  [plugin] = await db
    .insert(plugins)
    .values({
      id: randomUUID(),
      workspaceId: workspace.id,
      name: bundle.metadata.name,
      path: "screen-reads",
      addedBy: jinsu.id,
      sourceType: "package",
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
      enabled: true,
      executionLocation: "server",
      encryptedEnv: "",
    })
    .returning();
  await db.insert(pluginReleases).values({
    id: releaseId,
    pluginId: plugin.id,
    wasActive: true,
    commitSha: "1".repeat(40),
    treeSha: "2".repeat(40),
    createdBy: jinsu.id,
    files: Object.fromEntries(
      [...bundle.content.entries()].map(([path, bytes]) => [
        path,
        bytes.toString("base64"),
      ]),
    ),
    catalog: { metadata: bundle.metadata, tools: [], skills: bundle.skills },
  });

  // A public channel with a public post and Jinsu's Private post, and a DM.
  const room = await jinsu.run("channel.create", { name: "Room" });
  const shared = await jinsu.run("thread.create", {
    channelId: room.id,
    body: "Shared note",
  });
  const draft = await jinsu.run("thread.create", {
    channelId: room.id,
    body: "Private draft",
    visibility: "private",
  });
  const dm = await jinsu.run("dm.open", { memberId: anna.id });
  const direct = await jinsu.run("thread.create", {
    channelId: dm.id,
    body: "Between Jinsu and Anna",
  });

  // A public project with a public and a Private issue.
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Launch",
    identifier: "LAU",
    repositoryId: "repo-lau",
    repository: "fixture/lau",
    defaultBranch: "main",
    visibility: "public",
  });
  await db
    .insert(projectMembers)
    .values({ projectId, userId: jinsu.id, role: "admin" });
  await db.insert(repositoryGrants).values({
    projectId,
    memberId: jinsu.id,
    login: "jinsu",
    state: "granted",
  });
  const projectChannel = await jinsu.run("channel.create", {
    name: "Launch",
    projectId,
  });
  const openIssue = await jinsu.run("projects.issue.create", {
    channelId: projectChannel.id,
    body: "Public issue",
    title: "Public issue",
    assigneeId: jinsu.id,
  });
  const privateIssue = await jinsu.run("projects.issue.create", {
    channelId: projectChannel.id,
    body: "Private issue",
    title: "Private issue",
    visibility: "private",
    assigneeId: jinsu.id,
  });

  for (const id of [shared.id, draft.id, direct.id]) {
    await jinsu.run("later.save", { threadId: id });
    await jinsu.run("reaction.add", { threadId: id, emoji: "👍" });
  }
  // Anna's replies notify Jinsu in the public channel and in the DM.
  await anna.run("channel.join", { channelId: room.id });
  await anna.run("thread.create", {
    parentThreadId: shared.id,
    body: "Reply in the room",
  });
  await anna.run("thread.create", {
    parentThreadId: direct.id,
    body: "Reply in the DM",
  });

  const first = await jinsu.openView({ entrypoint: "global" });
  const cachedEditor = {
    releaseId,
    uri: first.resource.uri,
    sha256: createHash("sha256").update(first.resource.text).digest("hex"),
  };
  assert.equal(first.editor.sha256, cachedEditor.sha256);
  assert.equal(first.editor.reused, false);
  const second = await jinsu.openView({ entrypoint: "global", cachedEditor });
  assert.equal(second.resource.text, "");
  assert.equal(second.editor.reused, true);
  assert.notEqual(second.viewId, first.viewId);
  const view = second.viewId;
  for (const mismatch of [
    { releaseId: randomUUID() },
    { uri: "ui://other/screen" },
    { sha256: "0".repeat(64) },
  ]) {
    const miss = await jinsu.openView({
      entrypoint: "global",
      cachedEditor: { ...cachedEditor, ...mismatch },
    });
    assert.equal(miss.editor.reused, false);
    assert.equal(miss.resource.text, first.resource.text);
  }
  await assert.rejects(
    anna.openView({ entrypoint: "thread", threadId: draft.id, cachedEditor }),
    missing,
  );
  const dmView = (
    await jinsu.openView({ entrypoint: "thread", threadId: direct.id })
  ).viewId;
  const ids = (list) => list.map((item) => item.id).sort();
  const threadIds = (list) => list.map((item) => item.thread.id).sort();

  // me.get hides the remembered places, which name DMs.
  const me = await jinsu.host(view, "me.get");
  assert.notDeepEqual((await jinsu.run("me.get")).preferences, undefined);
  assert.deepEqual(me.preferences.navigation, {});

  // Channel members and reactions follow the range.
  assert.ok(
    (await jinsu.host(view, "channel.listMembers", { channelId: room.id }))
      .length > 0,
  );
  await assert.rejects(
    jinsu.host(view, "channel.listMembers", { channelId: dm.id }),
    missing,
  );
  assert.ok(
    (await jinsu.host(dmView, "channel.listMembers", { channelId: dm.id }))
      .length > 0,
  );
  assert.equal(
    (await jinsu.host(view, "reaction.list", { threadId: shared.id }))[0].count,
    1,
  );
  for (const id of [draft.id, direct.id])
    await assert.rejects(
      jinsu.host(view, "reaction.list", { threadId: id }),
      missing,
    );

  // Home lists keep only readable posts and keep filling the page.
  const sentAll = ids(await jinsu.run("thread.listSent", { limit: 100 }));
  for (const id of [shared.id, draft.id, direct.id, openIssue.threadId])
    assert.ok(sentAll.includes(id));
  const sent = ids(await jinsu.host(view, "thread.listSent", { limit: 100 }));
  assert.ok(sent.includes(shared.id));
  assert.ok(sent.includes(openIssue.threadId));
  for (const id of [draft.id, direct.id, privateIssue.threadId])
    assert.ok(!sent.includes(id));
  await assert.rejects(
    jinsu.host(view, "thread.listSent", { channelId: dm.id }),
    missing,
  );
  assert.deepEqual(
    ids(await jinsu.host(view, "thread.listSent", { limit: 1 })).length,
    1,
  );

  assert.deepEqual(
    ids(await jinsu.run("later.list")),
    ids([shared, draft, direct]),
  );
  assert.deepEqual(ids(await jinsu.host(view, "later.list")), [shared.id]);
  // The DM screen reads its own DM thread besides what is public.
  assert.deepEqual(
    ids(await jinsu.host(dmView, "later.list")),
    ids([shared, direct]),
  );

  const notes = await jinsu.run("notification.list");
  const rootsOf = (list) =>
    list.map((note) => note.thread.parentThreadId).sort();
  assert.deepEqual(rootsOf(notes), [direct.id, shared.id].sort());
  const scopedNotes = await jinsu.host(view, "notification.list");
  assert.deepEqual(rootsOf(scopedNotes), [shared.id]);
  assert.equal(threadIds(scopedNotes).length, 1);

  // Issues: the list, counts and records follow the range.
  const issueList = await jinsu.host(view, "issue.list", {
    projectId,
    includeCounts: true,
  });
  assert.deepEqual(
    issueList.issues.map((issue) => issue.threadId),
    [openIssue.threadId],
  );
  assert.deepEqual(issueList.counts, { open: 1, done: 0 });
  const mine = await jinsu.host(view, "issue.listMine", {});
  assert.deepEqual(
    mine.issues.map((issue) => issue.threadId),
    [openIssue.threadId],
  );
  assert.equal(
    (await jinsu.host(view, "issue.get", { threadId: openIssue.threadId }))
      .threadId,
    openIssue.threadId,
  );
  await assert.rejects(
    jinsu.host(view, "issue.get", { threadId: privateIssue.threadId }),
    missing,
  );
  assert.equal(
    (await jinsu.run("projects.issue.get", { threadId: privateIssue.threadId }))
      .threadId,
    privateIssue.threadId,
  );

  // Files in a thread and the thread's own Private replies stay out of range.
  assert.deepEqual(
    await jinsu.host(view, "thread.listFiles", { threadId: shared.id }),
    { files: [] },
  );
  await assert.rejects(
    jinsu.host(view, "thread.listFiles", { threadId: draft.id }),
    missing,
  );

  // Context of a thread leaves out the viewer's Private replies, and a DM has
  // no earlier context outside the bound thread.
  await jinsu.run("thread.create", {
    parentThreadId: shared.id,
    body: "Secret reply",
    visibility: "private",
  });
  const following = { threadId: shared.id, parts: ["following"] };
  assert.match(
    (await jinsu.run("context.getThread", following)).following,
    /Secret reply/,
  );
  const scopedFollowing = (
    await jinsu.host(view, "context.getThread", following)
  ).following;
  assert.match(scopedFollowing, /Reply in the room/);
  assert.doesNotMatch(scopedFollowing, /Secret reply/);
  await assert.rejects(
    jinsu.host(view, "context.getThread", { threadId: draft.id }),
    missing,
  );
  const dmContext = await jinsu.host(dmView, "context.getThread", {
    threadId: direct.id,
    parts: ["preceding", "body"],
  });
  assert.equal(dmContext.preceding, "");
  assert.match(dmContext.body, /Between Jinsu and Anna/);
  await assert.rejects(
    jinsu.host(dmView, "context.getChannel", { channelId: dm.id }),
    missing,
  );
  assert.equal(
    (await jinsu.host(view, "context.getChannel", { channelId: room.id }))
      .channelId ?? room.id,
    room.id,
  );

  await t.test(
    "recording links and direct reply authors respect the active plugin view",
    async () => {
      const model = await personalModel(db, workspace.id, jinsu.id);
      async function record(isPrivate, topicTitle, body) {
        const rootId = randomUUID();
        const identity = {
          rootId,
          memberId: jinsu.id,
          workspaceId: workspace.id,
        };
        await jinsu.run("transcription.create", {
          ...identity,
          channelId: room.id,
          isPrivate,
          source: "room",
          model,
          durationMs: 1000,
        });
        await checkPersonal(jinsu.run, identity, model);
        await jinsu.run("transcription.complete", {
          ...identity,
          result: {
            title: "Discussion",
            turns: [
              {
                speaker: "s1",
                topic: 0,
                topicTitle,
                text: "Original filler",
                body,
                startMs: 0,
                endMs: 500,
              },
            ],
          },
        });
        const {
          turns: [turn],
        } = await jinsu.run("transcription.get", { rootId });
        return { rootId, ...turn };
      }
      const secret = await record(true, "RestrictedTopic", "RestrictedWords");
      const { viewId: child } = await jinsu.openView({
        entrypoint: "thread",
        threadId: secret.id,
      });
      for (const threadId of [secret.rootId, secret.topicThreadId])
        await assert.rejects(
          jinsu.host(child, "thread.get", { threadId }),
          missing,
        );
      await jinsu.run("later.save", { threadId: secret.id });
      const narrow = [
        (await jinsu.host(child, "thread.get", { threadId: secret.id })).thread,
        (
          await jinsu.host(child, "search.threads", {
            query: "RestrictedWords",
          })
        ).results[0],
        (await jinsu.host(child, "later.list")).find((r) => r.id === secret.id),
      ];
      for (const row of narrow) {
        assert.equal(row.id, secret.id);
        assert.equal(row.transcription, undefined);
        for (const value of [
          secret.rootId,
          secret.topicThreadId,
          secret.topicTitle,
          secret.text,
        ])
          assert.equal(JSON.stringify(row).includes(value), false);
      }
      const label = `[RestrictedTopic](thread://${secret.topicThreadId})`;
      const line = await record(false, label, "FindPublicWords");
      const read = async (threadId) =>
        (await jinsu.host(view, "thread.get", { threadId })).thread;
      const normal = await jinsu.run("thread.create", {
        channelId: room.id,
        body: `Ordinary ${label} [Visible](thread://${shared.id})`,
      });
      const topic = await read(line.topicThreadId);
      assert.equal(topic.body, "Private conversation");
      assert.deepEqual(topic.replyAuthors[0].speaker, line.speaker);
      assert.equal(
        (await jinsu.run("thread.get", { threadId: line.topicThreadId })).thread
          .body,
        label,
      );
      assert.match(
        (await read(normal.id)).body,
        /Ordinary Private conversation \[Visible\]/,
      );
      const hit = (
        await jinsu.host(view, "search.threads", { query: "FindPublicWords" })
      ).results[0];
      assert.equal(hit.parent.firstLine, "Private conversation");
      assert.deepEqual(hit.transcription.turn.speaker, line.speaker);
      await jinsu.run("later.save", { threadId: line.id });
      const saved = (await jinsu.host(view, "later.list")).find(
        (r) => r.id === line.id,
      );
      assert.equal(saved.parentFirstLine, "Private conversation");
      const preview = await jinsu.run("plugin.resolveLinks", {
        viewId: view,
        targets: [{ kind: "thread", id: line.topicThreadId }],
      });
      assert.equal(preview.items[0].name, "Private conversation");
      const sources = [];
      for (const threadId of [normal.id, line.topicThreadId, line.id]) {
        const share = await jinsu.run("thread.share", {
          threadId,
          channelId: room.id,
          body: "Shared reference",
        });
        const { source } = await read(share.id);
        assert.equal(source.id, threadId);
        sources.push(source);
      }
      const payload = JSON.stringify([
        hit,
        saved,
        await read(line.id),
        ...sources,
      ]);
      assert.doesNotMatch(payload, /RestrictedTopic|Original filler/);
      assert.equal(payload.includes(secret.topicThreadId), false);
      for (const parentThreadId of [line.id, normal.id]) {
        const reply = await jinsu.run("thread.create", {
          parentThreadId,
          body: "Personal note",
          visibility: "private",
        });
        await assert.rejects(read(reply.id), missing);
        const plain = (
          await jinsu.run("thread.get", { threadId: parentThreadId })
        ).thread;
        assert.deepEqual(plain.replyAuthorIds, [jinsu.id]);
        const hidden = await read(parentThreadId);
        assert.equal(hidden.replyCount, 0);
        assert.deepEqual(hidden.replyAuthors, []);
        assert.deepEqual(hidden.replyAuthorIds, []);
        await anna.run("thread.create", {
          parentThreadId,
          body: "Visible reply",
        });
        const visible = await read(parentThreadId);
        assert.equal(visible.replyCount, 1);
        assert.deepEqual(visible.replyAuthorIds, [anna.id]);
        assert.deepEqual(
          visible.replyAuthors.map((a) => a.authorId),
          [anna.id],
        );
      }
    },
  );

  // A repair can replace the bytes without changing the release ID.
  const replacement = "<!doctype html><title>Repaired</title>";
  await db
    .update(pluginReleases)
    .set({
      files: { "ui/screen.html": Buffer.from(replacement).toString("base64") },
    })
    .where(eq(pluginReleases.id, releaseId));
  const repaired = await jinsu.openView({ entrypoint: "global", cachedEditor });
  assert.equal(repaired.resource.text, replacement);
  assert.equal(repaired.editor.reused, false);

  // Another member's token never reads through Jinsu's view.
  await assert.rejects(
    anna.host(view, "later.list"),
    (e) => e.code === "forbidden" && e.status === 403,
  );

  await db.delete(plugins).where(eq(plugins.id, plugin.id));
  await assert.rejects(
    jinsu.openView({ entrypoint: "global", cachedEditor }),
    missing,
  );
});
