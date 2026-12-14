import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  attachments,
  channels,
  notifications,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { makeRegistry } from "../../commands.js";
import { context } from "../../context.js";

// 05 NT-19, P-207: an Agent run notice names the Issue thread it ran under,
// or else the first line of its original post, as the recipient sees them.
test("Agent run notices name the run's Issue or original post for the recipient", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-notification-thread-"));
  const { db, close } = await openDatabase(dir);
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const [workspace] = await db
    .insert(workspaces)
    .values({ name: "Notification thread" })
    .returning();
  const registry = makeRegistry();
  async function member(name) {
    const id = randomUUID();
    await db.insert(user).values({ id, name, email: `${name}@example.test` });
    await db
      .insert(members)
      .values({ id, workspaceId: workspace.id, role: "member" });
    return id;
  }
  const author = await member("author");
  const reader = await member("reader");
  const projectId = randomUUID();
  const channelId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace.id,
    name: "Flow",
    identifier: "FLOW",
    repository: "example/fixture",
    repositoryId: "fixture",
    defaultBranch: "main",
    visibility: "private",
  });
  await db
    .insert(projectMembers)
    .values(
      [author, reader].map((userId) => ({ projectId, userId, role: "member" })),
    );
  await db.insert(channels).values({
    id: channelId,
    workspaceId: workspace.id,
    projectId,
    type: "project",
    name: "general",
    creatorId: author,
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
        authorId: author,
        isPrivate: false,
        ...extras,
      })
      .returning();
    return row;
  }
  let number = 0;
  async function designate(row, title, status) {
    await db.insert(projectIssues).values({
      threadId: row.id,
      projectId,
      number: ++number,
      title,
      ...(status && { status }),
    });
    return row;
  }
  async function pull(issue, state) {
    const row = await post(state, issue, { type: "pr" });
    await db.insert(projectPulls).values({
      threadId: row.id,
      projectId,
      issueId: issue.id,
      number: ++number,
      nodeId: row.id,
      title: state,
      url: "https://example.test",
      state,
      headSha: "a".repeat(40),
      headBranch: `topic-${number}`,
      baseBranch: "main",
      mergeability: "clean",
      additions: 1,
      deletions: 0,
      changedFiles: 1,
    });
    return row;
  }
  async function notify(thread, type, eventData) {
    const id = randomUUID();
    await db.insert(notifications).values({
      id,
      userId: reader,
      actorId: author,
      threadId: thread.id,
      type,
      actorAgent: type === "agent_run" ? "codex" : null,
      eventData,
    });
    return id;
  }

  // A run under a root Issue with an open PR.
  const rootIssue = await designate(await post("Fix login"), "Fix login");
  await pull(rootIssue, "open");
  const rootRun = await notify(
    await post("Run answer", rootIssue),
    "agent_run",
  );
  // A run under a nested Issue names the nearest one.
  const outerIssue = await designate(await post("Outer plan"), "Outer plan");
  const reply = await post("Ordinary reply", outerIssue);
  const nestedIssue = await designate(
    await post("Nested work", reply),
    "Nested work",
  );
  await pull(nestedIssue, "closed");
  await pull(nestedIssue, "merged");
  const nestedRun = await notify(
    await post("Nested answer", nestedIssue),
    "agent_run",
  );
  // A run under an ordinary post names its first line, hiding a private link.
  const secret = await post("Secret", undefined, { isPrivate: true });
  const plain = await post(
    `**Plan** the [launch](thread://${secret.id}) review\nSecond line`,
  );
  const plainRun = await notify(
    await post("Plain answer", await post("Middle", plain)),
    "agent_run",
  );
  // A deleted original post names nothing.
  const gone = await post("Deleted original");
  const goneRun = await notify(await post("Late answer", gone), "agent_run");
  await db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, gone.id));
  // Other Issue notices carry the PR stage too.
  const status = await notify(nestedIssue, "issue_status_changed");
  // An AI thread that is itself an Issue names it while its session asks for
  // input. That notice sits on the AI thread.
  const aiIssue = await designate(
    await post("Investigate crash"),
    "Investigate crash",
  );
  const sessionRun = await notify(aiIssue, "agent_run", {
    type: "agent_run",
    state: "waiting_input",
    sessionRequest: {
      aiThreadId: aiIssue.id,
      deviceId: "a".repeat(64),
      sessionRef: randomUUID(),
      requestId: "question-1",
    },
  });
  // A side chat's run names the side chat's first post, not the post it
  // hangs under, so two side chats tell apart.
  const weekly = await post("Weekly sync");
  const sideRuns = [];
  for (const prompt of ["Fix memory leak", "Audit SQL locks"]) {
    const side = await post(prompt, weekly);
    const answer = await post("Side answer", side);
    const runId = randomUUID();
    await db.insert(agentRuns).values({
      id: runId,
      workspaceId: workspace.id,
      ownerId: reader,
      threadId: side.id,
      answerId: answer.id,
      deviceHash: "device",
      deviceName: "Mac",
      harness: "codex",
      startedAt: new Date().toISOString(),
    });
    // A running state is one the notice list doesn't name.
    sideRuns.push(
      await notify(answer, "agent_run", {
        type: "agent_run",
        state: "running",
        runId,
      }),
    );
  }
  // A nested Issue still names itself once the post above it is deleted.
  const doomed = await post("Doomed original");
  const survivor = await designate(await post("Survivor", doomed), "Survivor");
  const survivorRun = await notify(
    await post("Survivor answer", survivor),
    "agent_run",
  );
  await db
    .update(threads)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(threads.id, doomed.id));
  // An Issue in review shows its open PR though a draft changed later.
  const review = await designate(
    await post("Review me"),
    "Review me",
    "need_review",
  );
  await pull(review, "open");
  const later = await pull(review, "draft");
  await db
    .update(projectPulls)
    .set({ updatedAt: new Date(Date.now() + 60_000).toISOString() })
    .where(eq(projectPulls.threadId, later.id));
  const reviewStatus = await notify(review, "issue_status_changed");
  // A leading definition and a shortcut reference to a hidden conversation.
  const shortcut = await post(
    `[notes]: thread://${secret.id}\n\nCheck [Secret title]\n\n[Secret title]: thread://${secret.id}`,
  );
  const shortcutRun = await notify(
    await post("Shortcut answer", shortcut),
    "agent_run",
  );
  const shortcutMention = await notify(shortcut, "mention");
  // 01 M-09: a post that starts with its own file is named by the file, and
  // a long first line is shortened to 80 characters.
  const fileId = randomUUID();
  const filed = await post(
    `[Display text](attachment://${fileId}) Review this`,
  );
  await db.insert(attachments).values({
    id: fileId,
    workspaceId: workspace.id,
    uploaderId: author,
    threadId: filed.id,
    name: "decision.pdf",
    size: 1,
    ready: true,
  });
  const filedRun = await notify(await post("Filed answer", filed), "agent_run");
  const long = await post("a".repeat(100));
  const longRun = await notify(await post("Long answer", long), "agent_run");

  const listed = await db.transaction((tx) =>
    registry.commands.get("notification.list").run(
      {},
      context(tx, {
        workspaceId: workspace.id,
        memberId: reader,
        role: "member",
      }),
    ),
  );
  const byId = new Map(listed.map((n) => [n.id, n]));
  const pick = (id) => {
    const n = byId.get(id);
    assert(n, `notice ${id} is listed`);
    return {
      issue: n.issue && {
        id: n.issue.id,
        title: n.issue.title,
        pullRequest: n.issue.pullRequest,
      },
      threadFirstLine: n.threadFirstLine,
    };
  };
  assert.deepEqual(pick(rootRun), {
    issue: { id: rootIssue.id, title: "Fix login", pullRequest: "open" },
    threadFirstLine: undefined,
  });
  assert.deepEqual(pick(nestedRun), {
    issue: { id: nestedIssue.id, title: "Nested work", pullRequest: "merged" },
    threadFirstLine: undefined,
  });
  assert.deepEqual(pick(plainRun), {
    issue: null,
    threadFirstLine: "Plan the Private conversation review",
  });
  assert.deepEqual(pick(goneRun), { issue: null, threadFirstLine: undefined });
  assert.deepEqual(pick(status), {
    issue: { id: nestedIssue.id, title: "Nested work", pullRequest: "merged" },
    threadFirstLine: undefined,
  });
  assert.deepEqual(pick(sessionRun), {
    issue: {
      id: aiIssue.id,
      title: "Investigate crash",
      pullRequest: undefined,
    },
    threadFirstLine: undefined,
  });
  assert.deepEqual(
    sideRuns.map((id) => pick(id).threadFirstLine),
    ["Fix memory leak", "Audit SQL locks"],
  );
  assert.deepEqual(pick(survivorRun), {
    issue: { id: survivor.id, title: "Survivor", pullRequest: undefined },
    threadFirstLine: undefined,
  });
  assert.equal(pick(reviewStatus).issue?.pullRequest, "open");
  assert.deepEqual(pick(shortcutRun), {
    issue: null,
    threadFirstLine: "Check Private conversation",
  });
  assert.equal(
    byId.get(shortcutMention)?.excerpt,
    "Check Private conversation",
  );
  assert.equal(pick(filedRun).threadFirstLine, "decision.pdf");
  assert.equal(pick(longRun).threadFirstLine, `${"a".repeat(79)}…`);
});
