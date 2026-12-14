import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import { fileThreadActivity } from "@work-system/db/schema/file-activity";
import { fileChannels } from "@work-system/db/schema/file-comments";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { listFileActivity } from "@work-system/protocol/file-activity";
import { searchCommands } from "@work-system/protocol/search";
import { eq } from "drizzle-orm";
import { describeEvents } from "../src/modules/context/data.ts";
import { notificationViews } from "../src/modules/conversations/notification-views.ts";
import { replyParents } from "../src/modules/conversations/parent-lines.ts";
import { registerFileActivity } from "../src/modules/file-comments/activity.ts";
import { register } from "../src/modules/search/index.ts";
import { Registry } from "../src/registry.ts";

test("search limits snippets, counts and scope to the caller's visible data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system search "));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir);
  const { db } = database;
  const workspaceId = randomUUID();
  const elsewhere = randomUUID();
  await db.insert(workspaces).values([
    { id: workspaceId, name: "Search workspace" },
    { id: elsewhere, name: "Another workspace", singleton: false },
  ]);
  const people = [
    { id: "author", name: "Searchable Author", email: "author@example.test" },
    {
      id: "participant",
      name: "Searchable Participant",
      email: "participant@example.test",
    },
    { id: "owner", name: "Workspace Owner", email: "owner@example.test" },
    {
      id: "inactive",
      name: "Searchable Inactive",
      email: "inactive@example.test",
    },
    {
      id: "elsewhere",
      name: "Searchable Outsider",
      email: "outsider@example.test",
    },
  ];
  await db.insert(user).values(people);
  await db.insert(members).values(
    people.map(({ id }) => ({
      id,
      workspaceId: id === "elsewhere" ? elsewhere : workspaceId,
      role: id === "owner" ? "owner" : "member",
      active: id !== "inactive",
    })),
  );

  await db.insert(projects).values([
    {
      id: "public",
      workspaceId,
      repository: "fixture/public",
      repositoryId: "1",
      identifier: "FLOW",
      name: "Public project",
      visibility: "public",
      defaultBranch: "main",
    },
    {
      id: "private",
      workspaceId,
      repository: "fixture/private",
      repositoryId: "2",
      identifier: "LOCK",
      name: "Private project",
      visibility: "private",
      defaultBranch: "main",
    },
  ]);
  await db.insert(projectMembers).values([
    { projectId: "private", userId: "author", role: "owner" },
    { projectId: "public", userId: "author", role: "owner" },
  ]);
  await db.insert(channels).values([
    {
      id: "general",
      workspaceId,
      type: "workspace",
      name: "Searchable Zulu",
      creatorId: "author",
    },
    {
      id: "open",
      workspaceId,
      type: "project",
      name: "Searchable Alpha",
      creatorId: "author",
      projectId: "public",
      folderPath: "guide",
    },
    {
      id: "restricted",
      workspaceId,
      type: "project",
      name: "Searchable hidden room",
      creatorId: "author",
      projectId: "private",
    },
    {
      id: "archived",
      workspaceId,
      type: "workspace",
      name: "Searchable archived room",
      creatorId: "author",
      archived: true,
    },
    {
      id: "group",
      workspaceId,
      type: "group_dm",
      name: "",
      creatorId: "author",
    },
    { id: "self", workspaceId, type: "self", name: "", creatorId: "author" },
    {
      id: "else-channel",
      workspaceId: elsewhere,
      type: "workspace",
      name: "Searchable elsewhere",
      creatorId: "elsewhere",
    },
  ]);
  await db.insert(channelMembers).values([
    { channelId: "general", userId: "owner" },
    { channelId: "group", userId: "author" },
    { channelId: "group", userId: "participant" },
    { channelId: "self", userId: "author" },
  ]);

  const recent = new Date().toISOString();
  const old = "2010-01-01T00:00:00.000Z";
  const row = (id, body, fields = {}) => ({
    id,
    body,
    channelId: "general",
    authorId: "author",
    rootId: id,
    path: [],
    isPrivate: false,
    createdAt: recent,
    publishedAt: recent,
    ...fields,
  });
  await db.insert(threads).values([
    row("issue", "# Quarterly **회의록**", {
      channelId: "open",
      createdAt: old,
      publishedAt: old,
    }),
    row(
      "file-reply",
      "Open [[docs/guide/spec]] and [[docs/manual|Release checklist]]; [Release notes](docs/release.md).",
      {
        channelId: "open",
        parentThreadId: "issue",
        rootId: "issue",
        path: ["issue"],
      },
    ),
    row("pull", "Changes proposed.", {
      channelId: "open",
      parentThreadId: "issue",
      rootId: "issue",
      path: ["issue"],
      type: "pr",
    }),
    row("id-body", "Discussion of FLOW-001"),
    row("tokens", "Quarterly draft with meeting notes"),
    row(
      "attachment",
      "![Pasted screenshot.png](/api/attachments/storage-key-42)",
    ),
    row("accent", "ÉTÉ"),
    row("private-top", "restricted needle", {
      isPrivate: true,
      publishedAt: null,
    }),
    row("private-descendant", "restricted needle", {
      rootId: "private-top",
      parentThreadId: "private-top",
      path: ["private-top"],
    }),
    row("private-project", "restricted needle", { channelId: "restricted" }),
    row("direct", "restricted needle", { channelId: "group" }),
    row("self-note", "restricted needle", { channelId: "self" }),
    row("self-private", "personal memo needle", {
      channelId: "self",
      isPrivate: true,
      publishedAt: null,
    }),
    row("unrelated-workspace", "restricted needle", {
      channelId: "else-channel",
    }),
    row("activity", "ignored-record needle", { type: "activity" }),
    row("deleted", "ignored-record needle", { deletedAt: recent }),
    row("share", "A forwarded note", { sourceThreadId: "issue" }),
    ...Array.from({ length: 102 }, (_, i) =>
      row(`page-${String(i).padStart(3, "0")}`, "pagination keyword"),
    ),
  ]);
  await db.insert(projectIssues).values({
    threadId: "issue",
    projectId: "public",
    number: 1,
    title: "Fix release regression",
    assigneeId: "author",
  });
  await db.insert(projectPulls).values({
    threadId: "pull",
    issueId: "issue",
    projectId: "public",
    number: 1,
    authorId: "author",
    nodeId: "example",
    title: "Repair parser",
    url: "https://example.test/pull/1",
    state: "open",
    headSha: "example",
    headBranch: "flow-001",
    baseBranch: "main",
    mergeability: "clean",
    additions: 1,
    deletions: 0,
    changedFiles: 1,
  });

  const registry = new Registry();
  register(registry);
  async function invoke(definition, actor, data) {
    const handler = registry.commands.get(definition.name);
    assert.ok(handler);
    return db.transaction(async (tx) =>
      definition.output.parse(
        await handler.run(data, {
          db: tx,
          actor: {
            memberId: actor,
            workspaceId,
            role: actor === "owner" ? "owner" : "member",
          },
          emit: () => {
            throw new Error("Search should not publish an event");
          },
        }),
      ),
    );
  }
  const search = (actor, query, input = {}) =>
    invoke(searchCommands.threads, actor, { query, ...input });
  const ids = (response) => response.results.map(({ id }) => id);

  assert.deepEqual(ids(await search("owner", "restricted needle")), []);
  assert.deepEqual(ids(await search("participant", "restricted needle")), [
    "direct",
  ]);
  assert.deepEqual(
    new Set(ids(await search("author", "restricted needle"))),
    new Set([
      "private-top",
      "private-descendant",
      "private-project",
      "direct",
      "self-note",
    ]),
  );
  assert.deepEqual(ids(await search("owner", "ignored-record needle")), []);
  assert.deepEqual(
    ids(await search("owner", "restricted needle", { channel: "restricted" })),
    [],
  );

  const ownNote = await search("author", "restricted needle", {
    channel: "self",
  });
  assert.deepEqual(
    ownNote.results.map(({ id, isPrivate }) => ({ id, isPrivate })),
    [{ id: "self-note", isPrivate: false }],
  );
  assert.equal(ownNote.results[0].location, "Searchable Author (you)");
  const ownPrivate = await search("author", "personal memo needle");
  assert.deepEqual(
    ownPrivate.results.map(({ id, isPrivate }) => ({ id, isPrivate })),
    [{ id: "self-private", isPrivate: true }],
  );
  for (const query of ["restricted needle", "personal memo needle"]) {
    assert.deepEqual(await search("participant", query, { channel: "self" }), {
      results: [],
      nextOffset: null,
      count: 0,
      countCapped: false,
    });
  }

  await db.insert(projectMembers).values({
    projectId: "private",
    userId: "participant",
    role: "member",
  });
  const allowed = await search("participant", "restricted needle", {
    project: "private",
  });
  assert.equal(allowed.count, 1);
  assert.equal(allowed.results[0].snippet, "restricted needle");
  assert.equal(
    allowed.results[0].location,
    "Private project > # Searchable hidden room",
  );
  await db
    .delete(projectMembers)
    .where(eq(projectMembers.userId, "participant"));
  assert.deepEqual(
    await search("participant", "restricted needle", { project: "private" }),
    {
      results: [],
      nextOffset: null,
      count: 0,
      countCapped: false,
    },
  );
  assert.deepEqual(
    await invoke(searchCommands.channels, "participant", {
      query: "hidden room",
    }),
    {
      results: [],
      count: 0,
      countCapped: false,
    },
  );

  const korean = await search("owner", "회의", { project: "public" });
  assert.deepEqual(ids(korean), ["issue"]);
  const hit = korean.results[0];
  assert.equal(hit.snippet, "Quarterly 회의록");
  assert.deepEqual(
    hit.highlights.map(({ start, end }) => hit.snippet.slice(start, end)),
    ["회의"],
  );
  const accent = await search("owner", "été");
  assert.deepEqual(ids(accent), ["accent"]);
  assert.deepEqual(accent.results[0].highlights, [{ start: 0, end: 3 }]);
  assert.deepEqual(ids(await search("owner", "QUART notes")), ["tokens"]);
  assert.deepEqual(ids(await search("owner", '"draft with meeting"')), [
    "tokens",
  ]);
  assert.deepEqual(ids(await search("owner", '"with draft"')), []);
  assert.deepEqual(ids(await search("owner", '"Release checklist"')), [
    "file-reply",
  ]);
  assert.deepEqual(ids(await search("owner", '"Release notes"')), [
    "file-reply",
  ]);
  const byFile = await search("owner", "spec");
  assert.deepEqual(ids(byFile), ["file-reply"]);
  assert.deepEqual(byFile.results[0].parent, {
    id: "issue",
    firstLine: "Quarterly 회의록",
  });
  assert.deepEqual(ids(await search("owner", '"Pasted screenshot.png"')), [
    "attachment",
  ]);
  assert.deepEqual(ids(await search("owner", "storage-key-42")), []);
  assert.deepEqual(ids(await search("owner", "docs/guide/spec")), []);
  assert.deepEqual(ids(await search("owner", "FLOW-001")), [
    "issue",
    "id-body",
  ]);
  assert.deepEqual(ids(await search("owner", "FLOW-001", { sort: "newest" })), [
    "id-body",
    "issue",
  ]);
  assert.deepEqual(ids(await search("owner", "FLOW-001", { sort: "oldest" })), [
    "issue",
    "id-body",
  ]);
  assert.deepEqual(
    ids(await search("owner", "FLOW-001", { type: "issue", date: "year" })),
    [],
  );
  assert.deepEqual(
    ids(await search("owner", "Repair", { type: "pr", author: "author" })),
    ["pull"],
  );
  assert.deepEqual(
    ids(await search("owner", "Repair", { type: "top_level" })),
    [],
  );
  await db
    .update(threads)
    .set({ body: "Updated wording" })
    .where(eq(threads.id, "file-reply"));
  assert.deepEqual(ids(await search("owner", '"Release checklist"')), []);
  assert.deepEqual(ids(await search("owner", '"Updated wording"')), [
    "file-reply",
  ]);

  const first = await search("owner", "pagination keyword");
  assert.equal(first.count, 100);
  assert.equal(first.countCapped, true);
  assert.equal(first.results.length, 20);
  assert.equal(first.nextOffset, 20);
  const second = await search("owner", "pagination keyword", {
    offset: first.nextOffset,
  });
  assert.equal(second.results.length, 20);
  assert.equal(new Set([...ids(first), ...ids(second)]).size, 40);

  const publicChannels = await invoke(searchCommands.channels, "owner", {
    query: "Searchable",
  });
  assert.deepEqual(ids(publicChannels), ["general", "open"]);
  assert.deepEqual(publicChannels.results[1].project, {
    id: "public",
    name: "Public project",
    joined: false,
  });
  const direct = await invoke(searchCommands.members, "author", {
    query: "Searchable",
  });
  assert.deepEqual(
    direct.members.map(({ id }) => id),
    ["author", "participant"],
  );
  assert.deepEqual(direct.groups, [
    { id: "group", name: "Searchable Participant" },
  ]);
  assert.deepEqual(
    (await invoke(searchCommands.members, "owner", { query: "Searchable" }))
      .groups,
    [],
  );
});

test("search excludes conversation link labels from matching and hides inaccessible link labels in previews (01 T-10, D-45)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system search d45 "));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir);
  const { db } = database;
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "D45 workspace" });
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.test" },
    { id: "bob", name: "Bob", email: "bob@example.test" },
  ]);
  await db.insert(members).values([
    { id: "alice", workspaceId, role: "owner", active: true },
    { id: "bob", workspaceId, role: "member", active: true },
  ]);
  await db.insert(projects).values({
    id: "secret-proj",
    workspaceId,
    repository: "fixture/secret",
    repositoryId: "10",
    identifier: "SEC",
    name: "Secret project",
    visibility: "private",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values({
    projectId: "secret-proj",
    userId: "alice",
    role: "owner",
  });
  await db.insert(channels).values([
    {
      id: "general",
      workspaceId,
      type: "workspace",
      name: "general",
      creatorId: "alice",
    },
    {
      id: "alice-self",
      workspaceId,
      type: "self",
      name: "",
      creatorId: "alice",
    },
    {
      id: "secret-room",
      workspaceId,
      type: "project",
      name: "secret-room",
      creatorId: "alice",
      projectId: "secret-proj",
    },
    {
      id: "group-history",
      workspaceId,
      type: "group_dm",
      name: "",
      creatorId: "alice",
    },
  ]);
  const beforeJoin = "2026-01-01T00:00:00.000Z";
  const joinCutoff = "2026-06-01T00:00:00.000Z";
  const recent = "2026-11-01T00:00:00.000Z";
  await db.insert(channelMembers).values([
    { channelId: "general", userId: "alice" },
    { channelId: "general", userId: "bob" },
    { channelId: "alice-self", userId: "alice" },
    { channelId: "secret-room", userId: "alice" },
    { channelId: "group-history", userId: "alice" },
    {
      channelId: "group-history",
      userId: "bob",
      historyVisibleFrom: joinCutoff,
    },
  ]);

  const row = (id, body, fields = {}) => ({
    id,
    body,
    channelId: "general",
    authorId: "alice",
    rootId: id,
    path: [],
    isPrivate: false,
    createdAt: recent,
    publishedAt: recent,
    ...fields,
  });

  const missingId = randomUUID();
  const linkPostBody = [
    "anchor-preview",
    "[AlphaVault](thread://priv-top)",
    "[BetaChild](https://ws.example.test/threads/priv-child)",
    "[GammaSelf](https://ws.example.test/#/channel/alice-self)",
    "[DeltaRoom](/#/thread/secret-proj-post)",
    "[EpsilonHistory](https://ws.example.test/#/thread/group-old)",
    `[ZetaMissing](thread://${missingId})`,
    "[EtaPublic](thread://public-target)",
    "[ThetaRef][ref-secret]",
    "[IotaShortcut]",
    "`[KappaCode](thread://priv-top)`",
    "",
    "[ref-secret]: https://ws.example.test/#/thread/priv-top",
    "[IotaShortcut]: thread://priv-top",
  ].join("\n");

  const parentRefBody = [
    "# [LambdaParent][parent-ref] summary",
    "Second line of parent",
    "",
    "[parent-ref]: thread://priv-top",
  ].join("\n");

  await db.insert(threads).values([
    row("priv-top", "AlphaVault details", {
      isPrivate: true,
      publishedAt: null,
    }),
    row("priv-child", "BetaChild details", {
      parentThreadId: "priv-top",
      rootId: "priv-top",
      path: ["priv-top"],
    }),
    row("self-post", "GammaSelf note", { channelId: "alice-self" }),
    row("secret-proj-post", "DeltaRoom note", { channelId: "secret-room" }),
    row("group-old", "EpsilonHistory note", {
      channelId: "group-history",
      createdAt: beforeJoin,
      publishedAt: beforeJoin,
    }),
    row("public-target", "EtaPublic note"),
    row("link-post", linkPostBody),
    row("parent-with-ref", parentRefBody),
    row("reply-under-ref", "anchor-parent-reply", {
      parentThreadId: "parent-with-ref",
      rootId: "parent-with-ref",
      path: ["parent-with-ref"],
    }),
    row("rank-false-phrase", "omega [omega sigma](thread://priv-top) sigma", {
      createdAt: "2026-11-02T00:00:00.000Z",
      publishedAt: "2026-11-02T00:00:00.000Z",
    }),
    row("rank-true-phrase", "omega sigma", {
      createdAt: "2026-11-01T00:00:00.000Z",
      publishedAt: "2026-11-01T00:00:00.000Z",
    }),
    row(
      "formatted-and-app",
      'anchor-fmt [**BoldSecret** *ItalicSecret*](thread://priv-top), **bold [InnerSecret](thread://priv-top) tail**, [Multi\nSecret](thread://priv-top "HiddenTitle"), [AppSecret](worksystem://open?url=https%3A%2F%2Fws.example.test%2Fthreads%2Fpriv-top), [Private conversation](thread://priv-top)',
    ),
    row("literal-private-phrase", "Talking about Private conversation feature"),
    row("issue-with-link", "See [IssueHidden](thread://priv-top) for context", {
      channelId: "general",
    }),
    ...Array.from({ length: 24 }, (_, i) =>
      row(
        `false-page-${String(i).padStart(2, "0")}`,
        `Ref [PageNeedle](thread://priv-top) #${i}`,
      ),
    ),
    row("real-page-1", "PageNeedle legitimate post 1"),
    row("real-page-2", "PageNeedle legitimate post 2"),
  ]);
  await db.insert(projectIssues).values({
    threadId: "issue-with-link",
    projectId: "secret-proj",
    number: 1,
    title: "IssueMatchToken",
    assigneeId: "alice",
  });

  const registry = new Registry();
  register(registry);
  async function search(actor, query, input = {}) {
    const handler = registry.commands.get(searchCommands.threads.name);
    assert.ok(handler);
    return db.transaction(async (tx) =>
      searchCommands.threads.output.parse(
        await handler.run(
          { query, ...input },
          {
            db: tx,
            actor: {
              memberId: actor,
              workspaceId,
              role: actor === "alice" ? "owner" : "member",
            },
            emit: () => {
              throw new Error("Search should not publish an event");
            },
          },
        ),
      ),
    );
  }
  const ids = (response) => response.results.map(({ id }) => id);

  // B cannot match link-post or parent-with-ref via any conversation link label.
  for (const secretTerm of [
    "AlphaVault",
    "BetaChild",
    "GammaSelf",
    "DeltaRoom",
    "ZetaMissing",
    "ThetaRef",
    "IotaShortcut",
    "ref-secret",
    "LambdaParent",
    "parent-ref",
  ]) {
    const res = await search("bob", secretTerm);
    assert.deepEqual(ids(res), [], `bob should not match "${secretTerm}"`);
    assert.equal(res.count, 0, `bob count for "${secretTerm}" should be 0`);
  }

  // Even visible conversation link labels are excluded from search matching (01 D-45, 05 SR-03);
  // only the target thread itself matches on its own body.
  assert.deepEqual(ids(await search("bob", "EtaPublic")), ["public-target"]);
  assert.deepEqual(ids(await search("alice", "EtaPublic")), ["public-target"]);

  // A still finds A's own private/self/project/history threads, while link-post is not matched by link labels.
  assert.deepEqual(ids(await search("alice", "AlphaVault")), ["priv-top"]);
  assert.deepEqual(ids(await search("alice", "BetaChild")), ["priv-child"]);
  assert.deepEqual(ids(await search("alice", "GammaSelf")), ["self-post"]);
  assert.deepEqual(ids(await search("alice", "DeltaRoom")), [
    "secret-proj-post",
  ]);
  assert.deepEqual(ids(await search("bob", "EpsilonHistory")), ["group-old"]);
  assert.deepEqual(ids(await search("alice", "EpsilonHistory")), ["group-old"]);
  assert.deepEqual(ids(await search("alice", "ZetaMissing")), []);

  // Inline code is not a link, so both A and B can still match it.
  assert.deepEqual(ids(await search("bob", "KappaCode")), ["link-post"]);
  assert.deepEqual(ids(await search("alice", "KappaCode")), ["link-post"]);

  // Preview snippet for B replaces inaccessible/missing conversation links with "Private conversation"
  // and keeps visible link labels and inline code; reference definitions do not leak.
  const bobPreview = await search("bob", "anchor-preview");
  assert.deepEqual(ids(bobPreview), ["link-post"]);
  const bobSnippet = bobPreview.results[0].snippet;
  assert.equal(
    bobSnippet,
    [
      "anchor-preview",
      "Private conversation",
      "Private conversation",
      "Private conversation",
      "Private conversation",
      "EpsilonHistory",
      "Private conversation",
      "EtaPublic",
      "Private conversation",
      "Private conversation",
      "KappaCode",
    ].join("\n"),
  );
  for (const leaked of [
    "AlphaVault",
    "BetaChild",
    "GammaSelf",
    "DeltaRoom",
    "ZetaMissing",
    "ThetaRef",
    "IotaShortcut",
    "ref-secret",
  ])
    assert.ok(!bobSnippet.includes(leaked), `bob snippet leaked ${leaked}`);

  // Preview snippet for A keeps labels of conversations A can see, and hides missing ones.
  const alicePreview = await search("alice", "anchor-preview");
  assert.deepEqual(ids(alicePreview), ["link-post"]);
  assert.equal(
    alicePreview.results[0].snippet,
    [
      "anchor-preview",
      "AlphaVault",
      "BetaChild",
      "GammaSelf",
      "DeltaRoom",
      "EpsilonHistory",
      "Private conversation",
      "EtaPublic",
      "ThetaRef",
      "IotaShortcut",
      "KappaCode",
    ].join("\n"),
  );

  // Parent firstLine hides inaccessible reference links whose definition is on a later line.
  const bobReply = await search("bob", "anchor-parent-reply");
  assert.deepEqual(bobReply.results[0].parent, {
    id: "parent-with-ref",
    firstLine: "Private conversation summary",
  });
  const aliceReply = await search("alice", "anchor-parent-reply");
  assert.deepEqual(aliceReply.results[0].parent, {
    id: "parent-with-ref",
    firstLine: "LambdaParent summary",
  });

  // Exact phrase inside a conversation link must not boost relevance rank,
  // and a quoted phrase must not match across a removed conversation link.
  assert.deepEqual(ids(await search("bob", "omega sigma")), [
    "rank-true-phrase",
    "rank-false-phrase",
  ]);
  assert.deepEqual(ids(await search("bob", '"omega sigma"')), [
    "rank-true-phrase",
  ]);

  // Formatted, multi-line, titled, and worksystem:// conversation links are also
  // excluded from matching and hidden in previews.
  for (const term of [
    "BoldSecret",
    "ItalicSecret",
    "InnerSecret",
    "HiddenTitle",
    "AppSecret",
    "anchor-fmt BoldSecret",
  ]) {
    assert.deepEqual(ids(await search("bob", term)), []);
  }
  const bobFmt = await search("bob", "anchor-fmt");
  assert.deepEqual(ids(bobFmt), ["formatted-and-app"]);
  assert.equal(
    bobFmt.results[0].snippet,
    "anchor-fmt Private conversation, bold Private conversation tail, Private conversation, Private conversation, Private conversation",
  );
  const aliceFmt = await search("alice", "anchor-fmt");
  assert.equal(
    aliceFmt.results[0].snippet,
    "anchor-fmt BoldSecret ItalicSecret, bold InnerSecret tail, Multi\nSecret, AppSecret, Private conversation",
  );

  // Searching "Private conversation" matches literal plain text, not conversation links.
  assert.deepEqual(ids(await search("bob", '"Private conversation"')), [
    "literal-private-phrase",
  ]);

  // Pagination and counts exclude false-positive conversation-link rows.
  const pageRes = await search("bob", "PageNeedle");
  assert.equal(pageRes.count, 2);
  assert.equal(pageRes.countCapped, false);
  assert.equal(pageRes.nextOffset, null);
  assert.deepEqual(
    new Set(ids(pageRes)),
    new Set(["real-page-1", "real-page-2"]),
  );

  // Matching by issue title/context never leaks hidden link labels in snippet.
  assert.deepEqual(ids(await search("bob", "IssueHidden")), []);
  const bobIssue = await search("bob", "IssueMatchToken");
  assert.deepEqual(ids(bobIssue), ["issue-with-link"]);
  assert.ok(!bobIssue.results[0].snippet.includes("IssueHidden"));
  const bobIssueCtx = await search("bob", "context");
  assert.equal(
    bobIssueCtx.results[0].snippet,
    "See Private conversation for context",
  );
  const aliceIssueCtx = await search("alice", "context");
  assert.equal(aliceIssueCtx.results[0].snippet, "See IssueHidden for context");

  // Other plain-text previews made from a body hide the same labels before the
  // Markdown becomes text (01 D-45): reply parent lines, notification
  // excerpts, Agent Context previews and file comment activity.
  const asActor = (actor, tx) => ({
    db: tx,
    actor: {
      memberId: actor,
      workspaceId,
      role: actor === "alice" ? "owner" : "member",
    },
    emit: async () => {},
  });
  const [parentRow] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, "parent-with-ref"));
  const [replyRow] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, "reply-under-ref"));
  const previews = (actor) =>
    db.transaction(async (tx) => {
      const ctx = asActor(actor, tx);
      const parents = await replyParents(ctx, [replyRow]);
      const [notice] = await notificationViews(ctx, [
        {
          note: {
            id: randomUUID(),
            type: "mention",
            actorId: "alice",
            actorAgent: null,
            eventData: null,
            detail: null,
          },
          row: parentRow,
        },
      ]);
      const [event] = await describeEvents(ctx, [
        {
          channelId: "general",
          threadId: "parent-with-ref",
          action: "created",
        },
      ]);
      return {
        parent: parents.get("reply-under-ref")?.parentFirstLine,
        excerpt: notice?.excerpt.split("\n", 1)[0],
        context: event?.preview,
      };
    });
  assert.deepEqual(await previews("bob"), {
    parent: "Private conversation summary",
    excerpt: "Private conversation summary",
    context: "Private conversation summary",
  });
  assert.deepEqual(await previews("alice"), {
    parent: "LambdaParent summary",
    excerpt: "LambdaParent summary",
    context: "LambdaParent summary",
  });

  await db.insert(projects).values({
    id: "open-proj",
    workspaceId,
    repository: "fixture/open",
    repositoryId: "11",
    identifier: "OPN",
    name: "Open project",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(channels).values([
    {
      id: "open-room",
      workspaceId,
      type: "project",
      name: "open-room",
      creatorId: "alice",
      projectId: "open-proj",
    },
    {
      id: "open-file",
      workspaceId,
      type: "file",
      name: "docs/notes.md",
      folderPath: "docs",
      creatorId: "alice",
      projectId: "open-proj",
    },
  ]);
  await db.insert(fileChannels).values({
    channelId: "open-file",
    projectId: "open-proj",
    path: "docs/notes.md",
  });
  await db
    .insert(threads)
    .values(row("file-note", parentRefBody, { channelId: "open-file" }));
  await db.insert(fileThreadActivity).values({
    threadId: "file-note",
    channelId: "open-room",
    postedAt: new Date(recent),
  });
  const fileRegistry = new Registry();
  registerFileActivity(fileRegistry);
  const fileLines = (actor) =>
    db.transaction(async (tx) => {
      const handler = fileRegistry.commands.get(listFileActivity.name);
      assert.ok(handler);
      const result = listFileActivity.output.parse(
        await handler.run({ channelId: "open-room" }, asActor(actor, tx)),
      );
      return result.items.map((item) => item.firstLine);
    });
  assert.deepEqual(await fileLines("bob"), ["Private conversation summary"]);
  assert.deepEqual(await fileLines("alice"), ["LambdaParent summary"]);

  // 01 T-10·D-45: CommonMark first-definition precedence, leading definitions,
  // shortcut/collapsed reference links, and visible labels starting with
  // Markdown block prefixes (# Release notes) across every server preview path.
  const dupDefBody = [
    "[dup]: thread://priv-top",
    "[dup]: thread://public-target",
    "",
    "anchor-dup Check [DupSecret][dup] and [DupShort] and [DupCollapsed][]",
    "",
    "[DupShort]: thread://priv-top",
    "[DupShort]: thread://public-target",
    "[DupCollapsed]: thread://priv-top",
    "[DupCollapsed]: thread://public-target",
  ].join("\n");
  const leadingShortcutBody = [
    "[notes]: thread://priv-top",
    "",
    "anchor-shortcut Check [ShortcutSecret] and [CollapsedSecret][]",
    "",
    "[ShortcutSecret]: thread://priv-top",
    "[CollapsedSecret]: thread://priv-top",
  ].join("\n");
  const headingLabelBody = [
    "[# Release notes](thread://public-target) anchor-heading",
  ].join("\n");
  const externalDefBody = [
    "[docs]: https://example.com/docs",
    "",
    "Check [docs] guide",
  ].join("\n");
  const dupExtDefBody = [
    "[dup-ext]: thread://priv-top",
    "[dup-ext]: https://example.com/public",
    "",
    "anchor-dup-ext Check [DupExtSecret][dup-ext]",
  ].join("\n");
  await db.insert(threads).values([
    row("dup-def-post", dupDefBody),
    row("dup-def-reply", "reply-dup-token", {
      parentThreadId: "dup-def-post",
      rootId: "dup-def-post",
      path: ["dup-def-post"],
    }),
    row("leading-shortcut-post", leadingShortcutBody),
    row("leading-shortcut-reply", "reply-shortcut-token", {
      parentThreadId: "leading-shortcut-post",
      rootId: "leading-shortcut-post",
      path: ["leading-shortcut-post"],
    }),
    row("heading-label-post", headingLabelBody),
    row("heading-label-reply", "reply-heading-token", {
      parentThreadId: "heading-label-post",
      rootId: "heading-label-post",
      path: ["heading-label-post"],
    }),
    row("external-def-post", externalDefBody),
    row("external-def-reply", "reply-ext-token", {
      parentThreadId: "external-def-post",
      rootId: "external-def-post",
      path: ["external-def-post"],
    }),
    row("dup-ext-def-post", dupExtDefBody),
    row("dup-ext-def-reply", "reply-dup-ext-token", {
      parentThreadId: "dup-ext-def-post",
      rootId: "dup-ext-def-post",
      path: ["dup-ext-def-post"],
    }),
    row("file-dup-def", dupDefBody, { channelId: "open-file" }),
    row("file-leading-shortcut", leadingShortcutBody, {
      channelId: "open-file",
    }),
    row("file-heading-label", headingLabelBody, { channelId: "open-file" }),
    row("file-external-def", externalDefBody, { channelId: "open-file" }),
  ]);
  await db.insert(fileThreadActivity).values([
    {
      threadId: "file-dup-def",
      channelId: "open-room",
      postedAt: new Date("2026-11-02T00:01:00.000Z"),
    },
    {
      threadId: "file-leading-shortcut",
      channelId: "open-room",
      postedAt: new Date("2026-11-02T00:02:00.000Z"),
    },
    {
      threadId: "file-heading-label",
      channelId: "open-room",
      postedAt: new Date("2026-11-02T00:03:00.000Z"),
    },
    {
      threadId: "file-external-def",
      channelId: "open-room",
      postedAt: new Date("2026-11-02T00:04:00.000Z"),
    },
  ]);

  // First definition (private) wins over second definition (public or external):
  // Bob cannot match hidden labels and sees "Private conversation" everywhere.
  for (const hiddenTerm of [
    "DupSecret",
    "DupShort",
    "DupCollapsed",
    "DupExtSecret",
    "ShortcutSecret",
    "CollapsedSecret",
  ]) {
    assert.deepEqual(
      ids(await search("bob", hiddenTerm)),
      [],
      `bob should not match "${hiddenTerm}"`,
    );
  }
  assert.equal(
    (await search("bob", "anchor-dup")).results[0].snippet,
    "anchor-dup Check Private conversation and Private conversation and Private conversation",
  );
  assert.equal(
    (await search("alice", "anchor-dup")).results[0].snippet,
    "anchor-dup Check DupSecret and DupShort and DupCollapsed",
  );
  assert.equal(
    (await search("bob", "reply-dup-token")).results[0].parent?.firstLine,
    "anchor-dup Check Private conversation and Private conversation and Private conversation",
  );
  assert.equal(
    (await search("bob", "reply-dup-ext-token")).results[0].parent?.firstLine,
    "anchor-dup-ext Check Private conversation",
  );
  assert.equal(
    (await search("bob", "reply-shortcut-token")).results[0].parent?.firstLine,
    "anchor-shortcut Check Private conversation and Private conversation",
  );
  assert.equal(
    (await search("bob", "anchor-heading")).results[0].snippet,
    "# Release notes anchor-heading",
  );
  assert.equal(
    (await search("bob", "reply-heading-token")).results[0].parent?.firstLine,
    "# Release notes anchor-heading",
  );

  const checkPreviewRows = async (actor, postId, replyId) => {
    const [postRow] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, postId));
    const [childRow] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, replyId));
    return db.transaction(async (tx) => {
      const ctx = asActor(actor, tx);
      const parents = await replyParents(ctx, [childRow]);
      const [notice] = await notificationViews(ctx, [
        {
          note: {
            id: randomUUID(),
            type: "mention",
            actorId: "alice",
            actorAgent: null,
            eventData: null,
            detail: null,
          },
          row: postRow,
        },
      ]);
      const [event] = await describeEvents(ctx, [
        { channelId: "general", threadId: postId, action: "created" },
      ]);
      return {
        parent: parents.get(replyId)?.parentFirstLine,
        excerpt: notice?.excerpt.split("\n", 1)[0],
        context: event?.preview,
      };
    });
  };

  assert.deepEqual(
    await checkPreviewRows("bob", "dup-def-post", "dup-def-reply"),
    {
      parent:
        "anchor-dup Check Private conversation and Private conversation and Private conversation",
      excerpt:
        "anchor-dup Check Private conversation and Private conversation and Private conversation",
      context:
        "anchor-dup Check Private conversation and Private conversation and Private conv…",
    },
  );
  assert.deepEqual(
    await checkPreviewRows("alice", "dup-def-post", "dup-def-reply"),
    {
      parent: "anchor-dup Check DupSecret and DupShort and DupCollapsed",
      excerpt: "anchor-dup Check DupSecret and DupShort and DupCollapsed",
      context: "anchor-dup Check DupSecret and DupShort and DupCollapsed",
    },
  );
  assert.deepEqual(
    await checkPreviewRows("bob", "dup-ext-def-post", "dup-ext-def-reply"),
    {
      parent: "anchor-dup-ext Check Private conversation",
      excerpt: "anchor-dup-ext Check Private conversation",
      context: "anchor-dup-ext Check Private conversation",
    },
  );
  assert.deepEqual(
    await checkPreviewRows(
      "bob",
      "leading-shortcut-post",
      "leading-shortcut-reply",
    ),
    {
      parent:
        "anchor-shortcut Check Private conversation and Private conversation",
      excerpt:
        "anchor-shortcut Check Private conversation and Private conversation",
      context:
        "anchor-shortcut Check Private conversation and Private conversation",
    },
  );
  assert.deepEqual(
    await checkPreviewRows(
      "alice",
      "leading-shortcut-post",
      "leading-shortcut-reply",
    ),
    {
      parent: "anchor-shortcut Check ShortcutSecret and CollapsedSecret",
      excerpt: "anchor-shortcut Check ShortcutSecret and CollapsedSecret",
      context: "anchor-shortcut Check ShortcutSecret and CollapsedSecret",
    },
  );
  assert.deepEqual(
    await checkPreviewRows("bob", "heading-label-post", "heading-label-reply"),
    {
      parent: "# Release notes anchor-heading",
      excerpt: "# Release notes anchor-heading",
      context: "# Release notes anchor-heading",
    },
  );
  assert.deepEqual(
    await checkPreviewRows("bob", "external-def-post", "external-def-reply"),
    {
      parent: "Check docs guide",
      excerpt: "Check docs guide",
      context: "Check docs guide",
    },
  );

  assert.deepEqual(await fileLines("bob"), [
    "Check docs guide",
    "# Release notes anchor-heading",
    "anchor-shortcut Check Private conversation and Private conversation",
    "anchor-dup Check Private conversation and Private conversation and Private conv…",
    "Private conversation summary",
  ]);
  assert.deepEqual(await fileLines("alice"), [
    "Check docs guide",
    "# Release notes anchor-heading",
    "anchor-shortcut Check ShortcutSecret and CollapsedSecret",
    "anchor-dup Check DupSecret and DupShort and DupCollapsed",
    "LambdaParent summary",
  ]);

  // Stored body in DB is never mutated.
  const [stored] = await db
    .select({ body: threads.body })
    .from(threads)
    .where(eq(threads.id, "link-post"));
  assert.equal(stored.body, linkPostBody);
});

test("search supports single-character queries and data-only pull request titles (05 SR-03, SR-04)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "work-system search-gap "));
  let database;
  t.after(async () => {
    try {
      await database?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  database = await openDatabase(dir);
  const { db } = database;
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({ id: workspaceId, name: "Search gap" });
  await db.insert(user).values({
    id: "owner",
    name: "Owner",
    email: "owner@example.test",
  });
  await db.insert(members).values({
    id: "owner",
    workspaceId,
    role: "owner",
    active: true,
  });
  await db.insert(projects).values({
    id: "proj",
    workspaceId,
    repository: "fixture/proj",
    repositoryId: "1",
    identifier: "DATA",
    name: "Data project",
    visibility: "public",
    defaultBranch: "main",
  });
  await db.insert(channels).values({
    id: "room",
    workspaceId,
    type: "project",
    name: "general",
    creatorId: "owner",
    projectId: "proj",
  });
  const now = new Date().toISOString();
  await db.insert(threads).values([
    {
      id: "issue-1",
      body: "한글 회의록",
      channelId: "room",
      authorId: "owner",
      rootId: "issue-1",
      path: [],
      isPrivate: false,
      createdAt: now,
      publishedAt: now,
    },
    {
      id: "data-pr",
      body: "Rows updated.",
      channelId: "room",
      authorId: "owner",
      parentThreadId: "issue-1",
      rootId: "issue-1",
      path: ["issue-1"],
      type: "pr",
      isPrivate: false,
      createdAt: now,
      publishedAt: now,
    },
  ]);
  await db.insert(projectIssues).values({
    threadId: "issue-1",
    projectId: "proj",
    number: 1,
    title: "Data schema task",
    assigneeId: "owner",
  });
  await db.insert(dataOnlyPulls).values({
    threadId: "data-pr",
    issueId: "issue-1",
    title: "Backfill quarterly ledger",
    state: "open",
    version: 1,
    changes: [],
    requestHash: "hash-1",
  });

  const registry = new Registry();
  register(registry);
  async function invoke(definition, data) {
    const parsedInput = definition.input.parse(data);
    const handler = registry.commands.get(definition.name);
    assert.ok(handler);
    return db.transaction(async (tx) =>
      definition.output.parse(
        await handler.run(parsedInput, {
          db: tx,
          actor: { memberId: "owner", workspaceId, role: "owner" },
          emit: () => {},
        }),
      ),
    );
  }

  // SR-04: single character search works in search commands.
  const oneChar = await invoke(searchCommands.threads, { query: "회" });
  assert.deepEqual(
    oneChar.results.map((r) => r.id),
    ["issue-1"],
  );
  const oneCharChannels = await invoke(searchCommands.channels, { query: "g" });
  assert.deepEqual(
    oneCharChannels.results.map((r) => r.id),
    ["room"],
  );

  // SR-03: data-only pull request title and state are indexed and returned.
  const prHit = await invoke(searchCommands.threads, {
    query: "quarterly ledger",
    type: "pr",
  });
  assert.deepEqual(
    prHit.results.map((r) => ({ id: r.id, pull: r.pull })),
    [
      {
        id: "data-pr",
        pull: { title: "Backfill quarterly ledger", state: "open" },
      },
    ],
  );
});
