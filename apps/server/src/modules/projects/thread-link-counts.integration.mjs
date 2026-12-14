import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { channels, threads } from "@work-system/db/schema/conversations";
import {
  privatePullDrafts,
  projectIssues,
  projectMembers,
  projectPulls,
  projectReviews,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { context } from "../../context.ts";
import { Registry } from "../../registry.ts";
import { registerIssues } from "./issues.ts";
import { threadLinkCounts } from "./thread-link-counts.ts";

test("link counts include only visible descendants of each supplied thread", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "thread links "));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Link counts" })
    .returning();
  async function member(name) {
    const memberId = randomUUID();
    await db
      .insert(user)
      .values({ id: memberId, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id: memberId, workspaceId: workspace.id, role: "member" });
    return { memberId, workspaceId: workspace.id, role: "member" };
  }
  const a = await member("Author"),
    b = await member("Reviewer"),
    outsider = await member("Visitor");
  const projectId = randomUUID(),
    channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Restricted",
    identifier: "FLOW",
    repository: "example/fixture",
    repositoryId: "fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  await db.insert(projectMembers).values(
    [a, b].map(({ memberId }) => ({
      projectId,
      userId: memberId,
      role: "member",
    })),
  );
  await db.insert(channels).values({
    id: channelId,
    workspaceId: workspace.id,
    projectId,
    type: "project",
    name: "general",
    creatorId: a.memberId,
  });
  async function post(body, parent, extras = {}) {
    const id = randomUUID();
    const [row] = await db
      .insert(threads)
      .values({
        id,
        channelId,
        rootId: parent?.rootId ?? id,
        parentThreadId: parent?.id,
        path: parent ? [...parent.path, parent.id] : [],
        body,
        authorId: a.memberId,
        isPrivate: false,
        ...extras,
      })
      .returning();
    return row;
  }
  let number = 0;
  async function designate(row) {
    await db.insert(projectIssues).values({
      threadId: row.id,
      projectId,
      number: ++number,
      title: row.body,
    });
    return row;
  }
  async function pull(parent, state, overrides = {}) {
    const row = await post(state, parent, { type: "pr", ...overrides });
    await db.insert(projectPulls).values({
      threadId: row.id,
      projectId,
      issueId: parent.id,
      number: ++number,
      nodeId: row.id,
      title: state,
      url: "https://example.test",
      state,
      headSha: "a".repeat(40),
      headBranch: "topic",
      baseBranch: "main",
      mergeability: "clean",
      additions: 1,
      deletions: 0,
      changedFiles: 1,
    });
    return row;
  }
  const root = await designate(await post("Original Issue"));
  const middle = await post("Ordinary reply", root);
  const nested = await designate(await post("Nested issue", middle));
  const empty = await post("Empty ordinary thread");
  await pull(root, "draft");
  await pull(nested, "open");
  const merged = await pull(nested, "merged");
  // Publishing can leave the private draft record; the published state wins.
  await db.insert(privatePullDrafts).values({
    threadId: merged.id,
    issueId: nested.id,
    branch: "topic",
    draft: true,
    paths: [],
  });
  await pull(nested, "closed");
  await pull(nested, "open", { deletedAt: new Date().toISOString() });
  const secret = await designate(
    await post("Private ancestor", middle, { isPrivate: true }),
  );
  const hidden = await designate(
    await post("Public child of private ancestor", secret),
  );
  await pull(hidden, "draft");
  await designate(
    await post("Removed thread", middle, {
      deletedAt: new Date().toISOString(),
    }),
  );
  for (const draft of [true, false]) {
    const privatePull = await post("Private PR", nested, {
      type: "pr",
      isPrivate: true,
      authorId: b.memberId,
    });
    await db.insert(privatePullDrafts).values({
      threadId: privatePull.id,
      issueId: nested.id,
      branch: "topic",
      draft,
      paths: [],
    });
  }
  const roots = [root, middle, nested, empty, root, secret, merged];
  const read = (actor, requests = roots) =>
    db.transaction((tx) => threadLinkCounts(context(tx, actor), requests));
  const counts = (
    issues,
    draftPullRequests,
    openPullRequests,
    mergedPullRequests,
  ) => ({ issues, draftPullRequests, openPullRequests, mergedPullRequests });
  const zero = counts(0, 0, 0, 0);
  const author = await read(a),
    reviewer = await read(b);
  assert.equal(author.size, 6);
  assert.deepEqual(author.get(root.id), counts(3, 2, 1, 1));
  assert.deepEqual(reviewer.get(root.id), counts(1, 2, 2, 1));
  assert.deepEqual(author.get(middle.id), counts(3, 1, 1, 1));
  assert.deepEqual(author.get(nested.id), counts(0, 0, 1, 1));
  assert.deepEqual(reviewer.get(nested.id), counts(0, 1, 2, 1));
  assert.deepEqual(reviewer.get(secret.id), zero);
  assert.deepEqual(author.get(secret.id), counts(1, 1, 0, 0));
  assert.deepEqual(author.get(empty.id), zero);
  assert.deepEqual(author.get(merged.id), zero);
  assert.deepEqual(await read(a, []), new Map());
  for (const value of (await read(outsider)).values())
    assert.deepEqual(value, zero);
  assert.deepEqual(
    (await read(a, [{ id: root.id, channelId: randomUUID() }])).get(root.id),
    zero,
  );
  await t.test(
    "descendant Done issues share one end-time order across pages",
    async () => {
      const registry = new Registry();
      registerIssues(registry);
      const list = registry.commands.get("projects.issue.list");
      const page = (actor, offset) =>
        db.transaction((tx) =>
          list.run({ ancestorId: empty.id, offset }, context(tx, actor)),
        );
      const expected = [];
      for (let i = 0; i < 51; i++) {
        const row = await post(`Done ${i}`, empty);
        await db.insert(projectIssues).values({
          threadId: row.id,
          projectId,
          number: ++number,
          title: row.body,
          status: i === 1 ? "closed" : "completed",
          assigneeId: i < 3 ? a.memberId : null,
          endedAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
        });
        expected.unshift(row.id);
      }
      await designate(await post("Private", empty, { isPrivate: true }));
      const first = await page(b, 0);
      const last = await page(b, 50);
      assert.deepEqual(
        first.issues.map((i) => i.threadId),
        expected.slice(0, 50),
      );
      assert.deepEqual(
        last.issues.map((i) => i.threadId),
        expected.slice(50),
      );
      assert.equal(first.hasMore, true);
      assert.equal(last.hasMore, false);

      const mine = (actor) =>
        db.transaction((tx) => list.run({ mine: true }, context(tx, actor)));
      const assigned = (await mine(a)).issues;
      const completed = assigned.find((i) => i.title === "Done 0");
      const closed = assigned.find((i) => i.title === "Done 1");
      assert.equal(completed.endedAt, "2026-01-01T00:00:00.000Z");
      assert.equal(closed.endedAt, "2026-01-01T00:00:01.000Z");
      assert.equal(
        (await mine(b)).issues.some((i) => i.threadId === closed.threadId),
        false,
      );
      // Pre-existing Done issues can lack a recorded end time.
      await db
        .update(projectIssues)
        .set({ endedAt: null })
        .where(eq(projectIssues.threadId, completed.threadId));
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: a.memberId,
        login: "author",
        state: "granted",
      });
      const update = registry.commands.get("projects.issue.update");
      await db.transaction((tx) =>
        update.run(
          { threadId: closed.threadId, status: "todo" },
          context(tx, a),
        ),
      );
      const current = (await mine(a)).issues;
      assert.equal(
        current.find((i) => i.threadId === completed.threadId).endedAt,
        null,
      );
      const reopened = current.find((i) => i.threadId === closed.threadId);
      assert.equal(reopened.status, "todo");
      assert.equal(reopened.endedAt, null);
    },
  );
  await t.test(
    "My issues only labels an unambiguous readable open file PR",
    async () => {
      const item = await designate(await post("Assigned issue"));
      await db
        .update(projectIssues)
        .set({ assigneeId: a.memberId })
        .where(eq(projectIssues.threadId, item.id));
      const publishedAt = new Date().toISOString();
      const target = await pull(item, "open", { publishedAt });
      const review = await post("Approved", target, {
        publishedAt,
        authorId: b.memberId,
      });
      await db.insert(projectReviews).values({
        pullId: target.id,
        threadId: review.id,
        githubId: "909",
        authorId: b.memberId,
        verdict: "approve",
        headSha: "a".repeat(40),
      });
      const registry = new Registry();
      registerIssues(registry);
      const list = registry.commands.get("projects.issue.list");
      async function row(actor) {
        const result = await db.transaction((tx) =>
          list.run({ mine: true }, context(tx, actor)),
        );
        return result.issues.find((issue) => issue.threadId === item.id);
      }
      const change = (v) =>
        db
          .update(projectPulls)
          .set(v)
          .where(eq(projectPulls.threadId, target.id));
      assert.equal((await row(a)).reviewSummary, "ready-to-merge");
      assert.equal(await row(b), undefined);
      for (const fields of [
        { mergeability: "unknown" },
        { mergeability: "dirty" },
        { mergeability: "blocked" },
        { mergeability: "unstable" },
        { mergeability: "clean", dataVersion: 1 },
        { dataVersion: 0, state: "draft" },
      ]) {
        await change(fields);
        assert.equal((await row(a)).reviewSummary, undefined);
      }
      await change({ state: "open" });
      const other = await pull(item, "draft", { publishedAt });
      assert.equal((await row(a)).reviewSummary, undefined);
      await db
        .update(projectPulls)
        .set({ state: "closed" })
        .where(eq(projectPulls.threadId, other.id));
      assert.equal((await row(a)).reviewSummary, "ready-to-merge");
      await db
        .update(threads)
        .set({ isPrivate: true })
        .where(eq(threads.id, review.id));
      assert.equal((await row(a)).reviewSummary, undefined);
    },
  );
  await db
    .update(projects)
    .set({ visibility: "public" })
    .where(eq(projects.id, projectId));
  assert.deepEqual((await read(outsider)).get(root.id), counts(1, 1, 1, 1));
  await db
    .update(projects)
    .set({ archived: true })
    .where(eq(projects.id, projectId));
  assert.deepEqual((await read(outsider)).get(root.id), zero);
  assert.deepEqual((await read(b)).get(root.id), reviewer.get(root.id));
});
