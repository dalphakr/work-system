import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { threadFileMentions } from "@work-system/db/schema/file-comments";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";

export function mentionRepository() {
  const objects = new Map();
  const blobPaths = new Map();
  const blobReads = [];
  let tip;
  const blob = (path, alias) => {
    const content = Buffer.from(`---\naliases: [${alias}]\n---\n${path}\n`);
    const sha = createHash("sha1")
      .update(`blob ${content.length}\0`)
      .update(content)
      .digest("hex");
    blobPaths.set("blobs/" + sha, path);
    objects.set("blobs/" + sha, {
      sha,
      size: content.length,
      encoding: "base64",
      content: content.toString("base64"),
    });
    return { type: "blob", mode: "100644", path, sha, size: content.length };
  };
  function version(alias) {
    const tree = [
      blob("a.md", alias),
      blob("b.md", alias),
      blob("unrelated.md", "Other"),
    ];
    const root = createHash("sha1").update(JSON.stringify(tree)).digest("hex");
    tip = createHash("sha1").update(root).digest("hex");
    objects.set("trees/" + root, { sha: root, truncated: false, tree });
    objects.set("trees/" + root + "?recursive=1", {
      sha: root,
      truncated: false,
      tree,
    });
    objects.set("commits/" + tip, { sha: tip, tree: { sha: root } });
  }
  version("Ledger");
  return {
    version,
    blobReads,
    unavailable: new Set(),
    get(path) {
      const prefix = "/repos/fixture-org/mention-fixture/git/";
      if (!path.startsWith(prefix)) return;
      const suffix = path.slice(prefix.length);
      const blobPath = blobPaths.get(suffix);
      if (blobPath) {
        blobReads.push(blobPath);
        if (this.unavailable.has(blobPath)) return { status: 503, value: {} };
      }
      const value =
        suffix === "ref/heads/main"
          ? { object: { sha: tip } }
          : objects.get(suffix);
      return value && { value };
    },
  };
}

export async function exercisePostedAliases({
  db,
  owner,
  member,
  otherDevice,
  workspaceId,
  ownerId,
  memberId,
  git,
}) {
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Alias documents",
    identifier: "WIKI",
    repository: "fixture-org/mention-fixture",
    repositoryId: "1703",
    visibility: "private",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values([
    { projectId, userId: ownerId, role: "owner" },
    { projectId, userId: memberId, role: "member" },
  ]);
  await db.insert(repositoryGrants).values([
    { projectId, memberId: ownerId, login: "owner", state: "granted" },
    { projectId, memberId, login: "reader", state: "granted" },
  ]);
  const projectChannel = await owner("channel.create", {
    name: "wiki-documents",
    projectId,
  });
  const channel = await owner("channel.create", { name: "wiki-discussion" });
  await member("channel.join", { channelId: channel.id });
  await member("thread.create", {
    id: randomUUID(),
    channelId: channel.id,
    body: "Before project access changes",
  });
  const input = {
    id: randomUUID(),
    channelId: channel.id,
    body: "[[Ledger]] then [[Ledger]]",
    file_mentions: [
      { ordinal: 0, path: "b.md", projectId },
      { ordinal: 1, path: "a.md", projectId },
    ],
  };
  const read = async (actor, id) =>
    (await actor("thread.get", { threadId: id })).thread.file_mentions;
  git.version("b");
  git.unavailable.add("unrelated.md");
  const postWiki = (name) =>
    owner("thread.create", {
      id: randomUUID(),
      channelId: projectChannel.id,
      body: `[[${name}]]`,
    });
  const byName = await postWiki("a");
  assert.deepEqual(await read(member, byName.id), [
    { ordinal: 0, path: "a.md", projectId },
  ]);
  assert.deepEqual(git.blobReads, []);
  await db
    .delete(threadFileMentions)
    .where(eq(threadFileMentions.threadId, byName.id));
  const legacy = await member("thread.listFiles", { threadId: byName.id });
  assert.deepEqual(
    legacy.files.map((f) => f.path),
    ["a.md"],
  );
  const backlinks = await member("file.listMentions", {
    projectId,
    path: "a.md",
  });
  assert.ok(backlinks.threads.some((post) => post.id === byName.id));
  assert.deepEqual(git.blobReads, []);
  const byAlias = await postWiki("b");
  assert.deepEqual(await read(member, byAlias.id), [
    { ordinal: 0, path: "a.md", projectId },
  ]);
  assert.deepEqual(git.blobReads, ["a.md"]);
  git.unavailable.clear();
  const unknown = await postWiki("Missing");
  const { thread } = await member("thread.get", { threadId: unknown.id });
  assert.equal(thread.body, "[[Missing]]");
  assert.deepEqual(thread.file_mentions ?? [], []);
  git.version("Ledger");
  await owner("thread.create", input);
  assert.deepEqual(await read(member, input.id), input.file_mentions);
  const automatic = await owner("thread.create", {
    id: randomUUID(),
    channelId: projectChannel.id,
    body: "[[Ledger]]",
  });
  assert.deepEqual(await read(otherDevice, automatic.id), [
    { ordinal: 0, path: "a.md", projectId },
  ]);
  git.version("Renamed");
  await otherDevice("thread.create", input);
  await otherDevice("thread.update", {
    threadId: input.id,
    body: "Edited: " + input.body,
    file_mentions: input.file_mentions,
  });
  assert.deepEqual(await read(member, input.id), input.file_mentions);
  await otherDevice(
    "thread.update",
    {
      threadId: input.id,
      body: "Edited: " + input.body,
      file_mentions: [
        { ...input.file_mentions[0], path: "unrelated.md" },
        input.file_mentions[1],
      ],
    },
    400,
  );
  assert.deepEqual(await read(member, input.id), input.file_mentions);
  const listedPaths = async () =>
    (await member("thread.listFiles", { threadId: input.id })).files.map(
      (file) => file.path,
    );
  assert.deepEqual((await listedPaths()).sort(), ["a.md", "b.md"]);
  const mentions = await member("file.listMentions", {
    projectId,
    path: "b.md",
  });
  assert.ok(mentions.threads.some((post) => post.id === input.id));
  const lines = {
    id: randomUUID(),
    channelId: channel.id,
    body: "[[Renamed#L12]]",
    file_mentions: [{ ordinal: 0, path: "b.md", projectId }],
  };
  await otherDevice(
    "thread.create",
    { ...lines, file_mentions: [{ ...lines.file_mentions[0], line: 13 }] },
    400,
  );
  await otherDevice("thread.create", lines);
  assert.deepEqual(await read(member, lines.id), [
    { ...lines.file_mentions[0], line: 12 },
  ]);
  for (const [token, path] of [
    ["Ledger", "b.md"],
    ["Renamed", "unrelated.md"],
    ["Renamed.pdf", "a.md"],
    ["ghost/Renamed", "a.md"],
    ["./Renamed", "a.md"],
  ]) {
    const result = await owner(
      "thread.create",
      {
        id: randomUUID(),
        channelId: channel.id,
        body: `[[${token}]]`,
        file_mentions: [{ ordinal: 0, path, projectId }],
      },
      400,
    );
    assert.equal(result.error.code, "invalid_input");
  }
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, memberId),
      ),
    );
  assert.deepEqual((await read(member, input.id)) ?? [], []);
  assert.deepEqual(await listedPaths(), []);
  await member("thread.create", {
    id: randomUUID(),
    channelId: channel.id,
    body: "Project access has changed",
  });
  const denied = await member.response("thread.create", {
    ...lines,
    id: randomUUID(),
  });
  assert.equal(
    denied.value.error?.code,
    "invalid_input",
    String(denied.status),
  );
  assert.equal(denied.status, 400);
}
