import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import { agentActionCalls } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { issueFields } from "@work-system/protocol/projects";
import { and, eq } from "drizzle-orm";

import {
  exerciseDelegatedDm,
  exerciseDelegatedDraft,
} from "./delegated-policy.fixture.mjs";

// Seed the project and GitHub grant; all proposed changes use delegated MCP and real human sessions.
export async function exerciseIssueActions({ db, owner, second, get, rpc }) {
  const identity = await get(owner, "me.get");
  const authorId = (await get(second, "me.get")).member.id;
  const memberId = identity.member.id;
  const workspaceId = identity.workspace.id;
  const projectId = randomUUID(),
    channelId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(projects).values({
      id: projectId,
      workspaceId,
      repository: "fixture/approvals",
      repositoryId: projectId,
      identifier: "APRV",
      name: "Approval project",
      visibility: "private",
      defaultBranch: "main",
    });
    await tx.insert(channels).values({
      id: channelId,
      workspaceId,
      type: "project",
      projectId,
      name: "Approval targets",
      creatorId: memberId,
    });
    for (const userId of [memberId, authorId]) {
      await tx.insert(projectMembers).values({
        projectId,
        userId,
        role: userId === memberId ? "owner" : "member",
      });
      await tx.insert(repositoryGrants).values({
        projectId,
        memberId: userId,
        login: userId,
        state: "granted",
      });
      await tx.insert(channelMembers).values({ channelId, userId });
    }
  });
  const { id: target } = await get(second, "thread.create", {
    channelId,
    body: "Public approval target",
  });
  const { id: home } = await get(owner, "channel.create", {
    name: "Approval exercise",
  });
  const { id: threadId } = await get(owner, "thread.create", {
    channelId: home,
    body: "Run approval fixture",
  });
  const runId = randomUUID(),
    answerId = randomUUID(),
    deviceKey = randomBytes(32).toString("hex");
  const agentId = "approval-agent";
  await get(owner, "agentRun.bind", {
    runId,
    answerId,
    threadId,
    deviceKey,
    startedAt: new Date().toISOString(),
    harness: "codex",
    agentName: "Codex Approvals",
    deviceName: "Fixture device",
  });
  const { token } = await get(owner, "auth.delegate", {
    agentId,
    deviceKey,
    run: { id: runId, answerId, threadId, tools: [] },
  });
  async function tool(name, args) {
    const { body } = await rpc(token, "tools/call", { name, arguments: args });
    return JSON.parse(body.result.content[0].text);
  }
  const attach = "projects.issue.createFromThread",
    update = "projects.issue.update",
    regenerate = "projects.issue.regenerateTitle";
  const spec = (command, input) => ({
    runId,
    callId: randomUUID(),
    command,
    input,
  });
  const preview = (s) => tool("agent_run_preview_action", s);
  const apply = (s) =>
    tool(
      {
        [attach]: "issue_create_from_thread",
        [update]: "issue_update",
        [regenerate]: "issue_regenerate_title",
      }[s.command],
      { ...s.input, callId: s.callId },
    );
  const decide = (s, p, decision, who = owner, overrides = {}) =>
    who.call("agentRun.approveAction", {
      runId,
      deviceKey,
      callId: s.callId,
      command: s.command,
      inputHash: p.inputHash,
      decision,
      ...overrides,
    });
  const read = () => get(second, "projects.issue.get", { threadId: target });
  const noIssue = async () =>
    assert.equal(
      (await second.call("projects.issue.get", { threadId: target })).value
        .error?.code,
      "not_found",
    );
  const calls = (await rpc(token, "tools/list", {})).body.result.tools;
  assert.ok(
    calls
      .find((t) => t.name === "issue_update")
      .inputSchema.required.includes("callId"),
  );
  assert.ok(
    !calls.some(
      (t) =>
        t.name.includes("approveAction") || t.name.includes("approve_action"),
    ),
  );
  // 04 1-6: what the Agent writes over MCP keeps the run's Agent name when
  // the device forwards the call with the run's credential. A credential
  // without a run can only name the connection.
  const { token: plain } = await get(owner, "auth.delegate", {
    agentId,
    deviceKey,
  });
  const createIssue = async (credential, title) => {
    const { body } = await rpc(credential, "tools/call", {
      name: "projects_issue_create",
      arguments: { channelId, title, body: title },
    });
    const { threadId: id } = JSON.parse(body.result.content[0].text);
    const [row] = await db
      .select({ authorAgent: threads.authorAgent })
      .from(threads)
      .where(eq(threads.id, id));
    return row.authorAgent;
  };
  assert.equal(await createIssue(token, "Run issue"), "Codex Approvals");
  assert.equal(await createIssue(plain, "Connection issue"), agentId);
  // Any post written with the run's credential keeps the name (04's
  // thread.create row).
  {
    const { body } = await rpc(token, "tools/call", {
      name: "thread_create",
      arguments: { channelId: home, body: "Run note" },
    });
    const text = body.result.content[0].text;
    const { id } = JSON.parse(text);
    assert.ok(id, text);
    const [row] = await db
      .select({ authorAgent: threads.authorAgent })
      .from(threads)
      .where(eq(threads.id, id));
    assert.equal(row.authorAgent, "Codex Approvals");
  }
  // 04 9-4: an Issue created without visibility is Private and needs no
  // card. A public one is a change of the Issue and PR group that the owner
  // allows first, then runs once however often it is resent.
  const creationCalls = [];
  {
    const privateCall = randomUUID();
    creationCalls.push(privateCall);
    const privateIssue = await tool("projects_issue_create", {
      callId: privateCall,
      channelId,
      body: "Agent private issue",
    });
    assert.ok(privateIssue.threadId, JSON.stringify(privateIssue));
    assert.equal(
      (
        await second.call("projects.issue.get", {
          threadId: privateIssue.threadId,
        })
      ).value.error?.code,
      "not_found",
    );
    const id = randomUUID();
    const publicIssue = spec("projects.issue.create", {
      id,
      channelId,
      body: "Agent public issue",
      title: "Agent public issue",
      visibility: "public",
    });
    creationCalls.push(publicIssue.callId);
    const shown = await preview(publicIssue);
    assert.deepEqual(
      [shown.requiresApproval, shown.group, shown.effect],
      [
        true,
        "issues_prs",
        {
          channelId,
          channelName: "Approval targets",
          parentThreadId: null,
          visibility: "public",
          body: "Agent public issue",
          before: null,
          after: {
            title: "Agent public issue",
            status: "todo",
            priority: "none",
            dueDate: null,
            assigneeId: memberId,
          },
          generate: [],
        },
      ],
    );
    const create = () =>
      tool("projects_issue_create", {
        ...publicIssue.input,
        callId: publicIssue.callId,
      });
    assert.equal((await create()).error?.code, "approval_required");
    assert.equal(
      (await second.call("projects.issue.get", { threadId: id })).value.error
        ?.code,
      "not_found",
    );
    assert.equal((await decide(publicIssue, shown, "allow")).status, 200);
    const created = await create();
    assert.equal(created.threadId, id, JSON.stringify(created));
    assert.equal((await create()).threadId, id);
    const seen = await get(second, "projects.issue.get", { threadId: id });
    assert.equal(seen.title, "Agent public issue");
    assert.equal(
      (
        await db
          .select({ id: threads.id })
          .from(threads)
          .where(eq(threads.id, id))
      ).length,
      1,
    );
  }
  // 04 9-4: thread.create with an issue input posts the Issue in one call.
  // Private needs no card, public is the same Issue and PR group approval.
  {
    const privateIssue = await tool("thread_create", {
      channelId,
      body: "Thread private issue",
      issue: { priority: "high" },
    });
    assert.equal(
      privateIssue.issue?.priority,
      "high",
      JSON.stringify(privateIssue),
    );
    assert.equal(privateIssue.isPrivate, true);
    assert.equal(
      (
        await second.call("projects.issue.get", {
          threadId: privateIssue.id,
        })
      ).value.error?.code,
      "not_found",
    );
    const id = randomUUID();
    const publicIssue = spec("thread.create", {
      id,
      channelId,
      body: "Thread public issue",
      visibility: "public",
      issue: {},
    });
    creationCalls.push(publicIssue.callId);
    const shown = await preview(publicIssue);
    assert.deepEqual(
      [shown.requiresApproval, shown.group, shown.effect.after?.title],
      [true, "issues_prs", "Thread public issue"],
      JSON.stringify(shown),
    );
    assert.deepEqual(shown.effect.generate, ["title"]);
    const create = () =>
      tool("thread_create", {
        ...publicIssue.input,
        callId: publicIssue.callId,
      });
    assert.equal((await create()).error?.code, "approval_required");
    assert.equal((await decide(publicIssue, shown, "allow")).status, 200);
    const created = await create();
    assert.equal(created.id, id, JSON.stringify(created));
    assert.equal(created.issue?.threadId ?? id, id);
    assert.equal((await create()).id, id);
    const seen = await get(second, "projects.issue.get", { threadId: id });
    assert.equal(seen.status, "todo");
    const plainPost = await tool("thread_create", {
      channelId,
      body: "Not an issue",
      issue: { title: "x" },
      file_mentions: ["README.md"],
    });
    assert.equal(
      plainPost.error?.code,
      "invalid_input",
      JSON.stringify(plainPost),
    );
  }
  assert.deepEqual(
    (await rpc(plain, "tools/list", {})).body.result.tools.map((t) => t.name),
    calls.map((t) => t.name),
  );
  const denied = spec(attach, { threadId: target });
  const card = await preview(denied);
  assert.equal(card.requiresApproval, true, JSON.stringify(card));
  assert.equal((await apply(denied)).error?.code, "approval_required");
  assert.equal(
    (
      await owner.call(
        attach,
        { threadId: target, callId: denied.callId },
        { authorization: `Bearer ${token}` },
      )
    ).value.error?.code,
    "approval_required",
  );
  assert.equal(
    (await tool("projects_issue_createFromThread", { threadId: target })).error
      ?.code,
    "approval_required",
  );
  await noIssue();
  assert.equal((await decide(denied, card, "deny")).status, 200);
  assert.equal((await apply(denied)).error?.code, "approval_denied");
  assert.equal(
    (await decide(denied, card, "allow")).value.error?.code,
    "conflict",
  );
  await noIssue();
  const starting = {
    title: "Initial approval fixture",
    status: "todo",
    priority: "none",
    dueDate: null,
    assigneeId: authorId,
  };
  assert.equal(card.effect.before, null);
  assert.deepEqual(card.effect.after, {
    ...starting,
    title: "Public approval target",
  });
  const { assigneeId: _defaultAssignee, ...manualFields } = starting;
  const allowed = spec(attach, { threadId: target, ...manualFields });
  const shown = await preview(allowed);
  assert.equal(shown.effect.before, null);
  assert.deepEqual(shown.effect.after, starting);
  assert.deepEqual(shown.effect.generate, []);
  assert.ok((await decide(allowed, shown, "allow", second)).value.error);
  assert.ok(
    (
      await decide(allowed, shown, "allow", owner, {
        deviceKey: "0".repeat(64),
      })
    ).value.error,
  );
  assert.ok(
    (
      await decide(allowed, shown, "allow", owner, {
        inputHash: "0".repeat(64),
      })
    ).value.error,
  );
  assert.equal(
    (await tool("agentRun_approveAction", {})).error?.code,
    "not_found",
  );
  assert.equal((await decide(allowed, shown, "allow")).status, 200);
  await noIssue();
  const updates = async () =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            eq(events.type, "projects.issue.updated"),
          ),
        )
        .orderBy(events.sequence)
    ).filter((e) => e.payload.threadId === target);
  const beforeCreate = (await updates()).length;
  const [created, replay] = await Promise.all([apply(allowed), apply(allowed)]);
  assert.equal(created.assigneeId, authorId, JSON.stringify(created));
  assert.deepEqual(replay, created);
  const creationEvents = await updates();
  assert.equal(creationEvents.length, beforeCreate + 1);
  const attributed = { threadId: target, memberId, agentId, runId };
  assert.deepEqual(creationEvents[beforeCreate].payload, attributed);
  assert.deepEqual(issueFields.parse(created), shown.effect.after);
  assert.deepEqual(issueFields.parse(await read()), shown.effect.after);
  assert.equal((await read()).number, created.number);
  const change = spec(update, { threadId: target, priority: "high" });
  const first = await preview(change);
  assert.equal(first.requiresApproval, true);
  assert.deepEqual(first.effect.before, starting);
  assert.deepEqual(first.effect.after, { ...starting, priority: "high" });
  const rejectUpdate = spec(update, change.input);
  assert.equal(
    (await decide(rejectUpdate, await preview(rejectUpdate), "deny")).status,
    200,
  );
  assert.equal((await apply(rejectUpdate)).error?.code, "approval_denied");
  assert.deepEqual(issueFields.parse(await read()), starting);
  await get(second, update, { threadId: target, priority: "low" });
  assert.equal(
    (await decide(change, first, "allow")).value.error?.code,
    "conflict",
  );
  const next = spec(update, change.input),
    nextPreview = await preview(next);
  assert.equal((await decide(next, nextPreview, "allow")).status, 200);
  await get(second, update, { threadId: target, priority: "medium" });
  assert.equal((await apply(next)).error?.code, "conflict");
  assert.equal((await read()).priority, "medium");
  const replacement = {
    title: "Approved change",
    priority: "high",
    status: "in_progress",
    dueDate: "2030-06-01",
    assigneeId: memberId,
  };
  const fresh = spec(update, { threadId: target, ...replacement }),
    current = await preview(fresh);
  assert.deepEqual(current.effect.before, { ...starting, priority: "medium" });
  assert.deepEqual(current.effect.after, replacement);
  assert.equal((await decide(fresh, current, "allow")).status, 200);
  const beforeUpdate = (await updates()).length;
  const updated = await apply(fresh);
  assert.deepEqual(issueFields.parse(updated), replacement);
  assert.deepEqual(issueFields.parse(await read()), current.effect.after);
  assert.deepEqual((await updates()).slice(beforeUpdate), [
    { payload: attributed },
  ]);
  await get(second, update, { threadId: target, priority: "low" });
  const directEvents = await updates();
  assert.equal(directEvents.length, beforeUpdate + 2);
  assert.deepEqual(directEvents.at(-1).payload, { threadId: target });
  assert.deepEqual(await apply(fresh), updated);
  assert.deepEqual(await updates(), directEvents);
  assert.equal((await read()).priority, "low");
  assert.ok(
    (await apply({ ...fresh, input: { ...fresh.input, priority: "medium" } }))
      .error,
  );
  const priv = await get(owner, "thread.create", {
    channelId,
    body: "Private approval target",
    visibility: "private",
  });
  const ownPrivate = spec(attach, {
    threadId: priv.id,
    ...manualFields,
    title: "Private approval target",
  });
  assert.equal((await preview(ownPrivate)).requiresApproval, false);
  assert.equal((await apply(ownPrivate)).assigneeId, memberId);
  const publicTitle = spec(regenerate, { threadId: target });
  const publicTitlePreview = await preview(publicTitle);
  assert.equal(publicTitlePreview.requiresApproval, true);
  assert.equal(publicTitlePreview.effect.before, replacement.title);
  assert.equal((await apply(publicTitle)).error?.code, "approval_required");
  const privateTitle = spec(regenerate, { threadId: priv.id });
  assert.equal((await preview(privateTitle)).requiresApproval, false);
  assert.equal((await apply(privateTitle)).title, ownPrivate.input.title);
  const scope = spec(update, { threadId: priv.id, priority: "high" });
  assert.equal((await preview(scope)).requiresApproval, false);
  await get(owner, "thread.publish", {
    threadId: priv.id,
    scope: "thread_only",
  });
  assert.equal((await apply(scope)).error?.code, "conflict");
  const receipts = await db
    .select()
    .from(agentActionCalls)
    .where(eq(agentActionCalls.runId, runId));
  assert.deepEqual(
    receipts
      .filter((r) => r.appliedAt)
      .map((r) => r.callId)
      .sort(),
    [
      allowed.callId,
      fresh.callId,
      ownPrivate.callId,
      privateTitle.callId,
      ...creationCalls,
    ].sort(),
  );
  assert.ok(
    receipts
      .filter((r) => r.appliedAt && r.requiresApproval)
      .every((r) => r.agentId === agentId && r.decidedBy === memberId),
  );
  await exerciseDelegatedDraft({
    db,
    workspaceId,
    projectId,
    channelId,
    memberId,
    owner,
    get,
    rpc,
    tool,
    spec,
    decide,
    preview,
    calls,
    issueId: target,
  });
  const pending = spec(update, { threadId: target, priority: "high" });
  assert.equal(
    (await decide(pending, await preview(pending), "allow")).status,
    200,
  );
  // An Issue with a pull request can't be deleted, so the Agent gets the
  // refusal before a token or card (03 IS-18, 04 9-15).
  const pull = await get(owner, "thread.create", {
    channelId,
    parentThreadId: priv.id,
    body: "PR under the private target",
  });
  await db.update(threads).set({ type: "pr" }).where(eq(threads.id, pull.id));
  const issueDelete = spec("thread.delete", { threadId: priv.id });
  for (const result of [
    await preview(issueDelete),
    await tool("thread_delete", {
      ...issueDelete.input,
      callId: issueDelete.callId,
    }),
  ])
    assert.equal(result.error?.code, "issue_has_pull_requests");
  // The device answers the local folder and Git tools. The server only rules
  // on them (04 9-14), never lists or runs them, and leaves their confirm
  // tokens to the device (9-15).
  assert.ok(!calls.some((t) => t.name.startsWith("local_repo_")));
  const push = spec("local.repo.commitAndPush", {
    projectId,
    branch: "aprv-1-fixture",
    paths: ["README.md"],
    message: "Fixture commit",
  });
  const pushRuling = await preview(push);
  assert.deepEqual(
    [pushRuling.error, pushRuling.requiresApproval, pushRuling.group],
    [undefined, true, "local_git"],
    JSON.stringify(pushRuling),
  );
  assert.deepEqual(pushRuling.effect, {
    command: "local.repo.commitAndPush",
    input: push.input,
  });
  assert.equal(
    (await decide(push, pushRuling, "allow", owner, { scope: "run" })).status,
    200,
  );
  // The device reads a file outside its folders and uploads it only after the
  // owner allows it (04 9-11). It belongs to no group, so the run's earlier
  // allowance never lets it through.
  const outsideUpload = spec("local.attachment.upload", {
    name: "report.csv",
    size: 8,
    path: "/Users/fixture/report.csv",
    sha256: "a".repeat(64),
  });
  const uploadRuling = await preview(outsideUpload);
  assert.deepEqual(
    [uploadRuling.error, uploadRuling.requiresApproval, uploadRuling.group],
    [undefined, true, undefined],
    JSON.stringify(uploadRuling),
  );
  assert.deepEqual(uploadRuling.effect, {
    command: "local.attachment.upload",
    input: outsideUpload.input,
  });
  assert.equal(
    (
      await preview(
        spec("local.attachment.upload", {
          ...outsideUpload.input,
          sha256: "short",
        }),
      )
    ).error?.code,
    "invalid_input",
  );
  const unlink = spec("local.repo.unlink", { projectId });
  const unlinkRuling = await tool("agent_run_preview_action", {
    ...unlink,
    includeApproval: true,
  });
  assert.deepEqual(
    [unlinkRuling.requiresApproval, unlinkRuling.approval],
    [false, "allowed-for-run"],
    JSON.stringify(unlinkRuling),
  );
  assert.equal(
    (await tool("local_repo_unlink", { projectId })).error?.code,
    "not_found",
  );
  assert.equal(
    (
      await preview(
        spec("local.repo.clearCurrentIssue", { projectId: randomUUID() }),
      )
    ).error?.code,
    "not_found",
  );
  assert.equal(
    (
      await preview(
        spec("local.repo.unlink", { projectId, repoPath: "/private/tmp" }),
      )
    ).error?.code,
    "invalid_input",
  );
  // Access lost after successful application: even a cached result requires current access.
  await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, memberId),
      ),
    );
  assert.equal((await apply(allowed)).error?.code, "not_found");
  assert.equal((await apply(pending)).error?.code, "not_found");
  assert.equal(
    (await tool("projects_issue_get", { threadId: target })).error?.code,
    "not_found",
  );
  assert.equal((await read()).priority, "low");
  await exerciseDelegatedDm({
    db,
    workspaceId,
    memberId,
    authorId,
    owner,
    second,
    get,
    tool,
    spec,
    decide,
    preview,
  });
}
