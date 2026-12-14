import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { events } from "@work-system/db/schema/account";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  githubAccounts,
  githubApps,
  projectPulls,
  pullSummaries,
  pullSummaryJobs,
} from "@work-system/db/schema/projects";
import { and, eq } from "drizzle-orm";

export async function exerciseDelegatedDm({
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
}) {
  const input = { memberId: authorId };
  const rows = () =>
    db
      .select({ id: channels.id })
      .from(channels)
      .where(
        and(
          eq(channels.workspaceId, workspaceId),
          eq(channels.directKey, JSON.stringify([memberId, authorId].sort())),
        ),
      );
  assert.deepEqual(await rows(), []);
  // 04 9-7: creating a new DM requires approval in the channels group.
  const deniedCreate = spec("dm.open", input);
  const denyCard = await preview(deniedCreate);
  assert.equal(denyCard.requiresApproval, true);
  assert.equal(denyCard.group, "channels");
  assert.equal(denyCard.effect.existing, false);
  assert.equal(
    (
      await tool("dm_open", {
        ...deniedCreate.input,
        callId: deniedCreate.callId,
      })
    ).error?.code,
    "approval_required",
  );
  assert.equal((await decide(deniedCreate, denyCard, "deny")).status, 200);
  assert.equal(
    (
      await tool("dm_open", {
        ...deniedCreate.input,
        callId: deniedCreate.callId,
      })
    ).error?.code,
    "approval_denied",
  );
  assert.deepEqual(await rows(), []);

  // Allow creates the DM and makes it readable by both members.
  const allowedCreate = spec("dm.open", input);
  const allowCard = await preview(allowedCreate);
  assert.equal(allowCard.requiresApproval, true);
  assert.equal(allowCard.group, "channels");
  assert.equal((await decide(allowedCreate, allowCard, "allow")).status, 200);
  const direct = await tool("dm_open", {
    ...allowedCreate.input,
    callId: allowedCreate.callId,
  });
  assert.ok(direct.id, JSON.stringify(direct));
  assert.equal((await rows()).length, 1);
  // Second member sees the DM when opening by memberId.
  assert.equal((await get(second, "dm.open", { memberId })).id, direct.id);

  // Opening an existing DM is automatic (read-only) and doesn't reopen sidebar.
  await get(owner, "dm.close", { channelId: direct.id });
  const flag = and(
    eq(channelMembers.channelId, direct.id),
    eq(channelMembers.userId, memberId),
  );
  const state = async () => ({
    open: (
      await db
        .select({ open: channelMembers.isOpen })
        .from(channelMembers)
        .where(flag)
    )[0]?.open,
    opened: (
      await db
        .select({ seq: events.sequence })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            eq(events.type, "dm.opened"),
          ),
        )
    ).length,
  });
  const before = await state();
  assert.equal(before.open, false);
  const existingCall = spec("dm.open", input);
  const existingPreview = await preview(existingCall);
  assert.equal(existingPreview.requiresApproval, false);
  assert.equal(
    (
      await tool("dm_open", {
        ...existingCall.input,
        callId: existingCall.callId,
      })
    ).id,
    direct.id,
  );
  assert.ok(!(await tool("dm_list", {})).some((c) => c.id === direct.id));
  assert.deepEqual(await state(), before);
  const [participant] = await db.delete(channelMembers).where(flag).returning();
  assert.equal((await tool("dm_open", input)).error?.code, "not_found");
  await db.insert(channelMembers).values(participant);
  assert.equal((await get(owner, "dm.open", input)).id, direct.id);
  assert.deepEqual(await state(), { open: true, opened: before.opened + 1 });
}

export async function exerciseDelegatedDraft({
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
  issueId,
}) {
  const pull = await get(owner, "thread.create", {
    channelId,
    parentThreadId: issueId,
    body: "PR approval fixture",
  });
  const pullId = pull.id;
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await db.transaction(async (tx) => {
    await tx.update(threads).set({ type: "pr" }).where(eq(threads.id, pullId));
    await tx
      .insert(githubApps)
      .values({
        workspaceId,
        appId: "999",
        installationId: "999",
        clientId: "fixture-client",
        clientSecret: "fixture-secret",
        privateKey: privateKey
          .export({ type: "pkcs8", format: "pem" })
          .toString(),
        organization: "fixture",
        callback: "https://example.test/github/callback",
      })
      .onConflictDoNothing();
    await tx.insert(githubAccounts).values({
      workspaceId,
      memberId,
      githubId: "draft-fixture",
      login: "fixture",
      token: "fixture-draft-token",
    });
    await tx.insert(projectPulls).values({
      threadId: pullId,
      issueId,
      projectId,
      number: 11,
      authorId: memberId,
      nodeId: "fixture-draft-node",
      title: "Delegated draft",
      url: "https://example.test/fixture/approvals/pull/11",
      state: "draft",
      headSha: "1".repeat(40),
      headBranch: "topic",
      baseBranch: "main",
      mergeability: "clean",
      additions: 1,
      deletions: 0,
      changedFiles: 1,
    });
  });
  const command = "projects.pull.change",
    wire = "projects_pull_change";
  assert.deepEqual(
    calls.find((t) => t.name === wire).inputSchema.properties.action.enum,
    ["ready", "draft", "close", "reopen"],
  );
  const transition = (action) => spec(command, { pullId, action });
  const send = (s) => tool(wire, { ...s.input, callId: s.callId });
  const state = async () =>
    (await get(owner, "projects.pull.get", { pullId })).state;
  const inspectIssue = async () =>
    (await get(owner, "projects.issue.get", { threadId: issueId })).status;
  const readEvents = async () =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.workspaceId, workspaceId),
            eq(events.type, "projects.pull.updated"),
          ),
        )
        .orderBy(events.sequence)
    ).filter((e) => e.payload.threadId === pullId);

  // Ready/draft transition: Deny leaves draft unchanged, stale headSha fails, Allow succeeds.
  const denied = transition("ready");
  const card = await preview(denied);
  assert.equal(card.requiresApproval, true, JSON.stringify(card));
  assert.equal((await send(denied)).error?.code, "approval_required");
  assert.equal((await decide(denied, card, "deny")).status, 200);
  assert.equal((await send(denied)).error?.code, "approval_denied");
  assert.equal(await state(), "draft");
  const stale = transition("ready");
  assert.equal(
    (await decide(stale, await preview(stale), "allow")).status,
    200,
  );
  const setHead = (headSha) =>
    db
      .update(projectPulls)
      .set({ headSha })
      .where(eq(projectPulls.threadId, pullId));
  await setHead("2".repeat(40));
  assert.equal((await send(stale)).error?.code, "pull_request_changed");
  await setHead("1".repeat(40));
  assert.equal(await state(), "draft");
  for (const [action, next] of [
    ["ready", "open"],
    ["draft", "draft"],
  ]) {
    const before = {
      pullState: await state(),
      issueStatus: await inspectIssue(),
    };
    const after = {
      pullState: next,
      issueStatus: next === "open" ? "need_review" : "in_progress",
    };
    const eventCount = (await readEvents()).length;
    const allowed = transition(action);
    const proposal = await preview(allowed);
    assert.equal(proposal.requiresApproval, true);
    assert.deepEqual(proposal.effect, {
      projectId,
      pullId,
      issueId,
      number: 11,
      headSha: "1".repeat(40),
      dataVersion: 0,
      before,
      after,
    });
    assert.equal((await decide(allowed, proposal, "allow")).status, 200);
    const applied = await send(allowed);
    assert.equal(applied.state, next, JSON.stringify(applied));
    assert.deepEqual(await send(allowed), applied);
    assert.equal(await state(), next);
    assert.equal(await inspectIssue(), after.issueStatus);
    assert.deepEqual((await readEvents()).slice(eventCount), [
      {
        payload: {
          threadId: pullId,
          issueId,
          memberId,
          agentId: "approval-agent",
          runId: allowed.runId,
        },
      },
    ]);
  }

  // 04 9-7: pullRequest.update on a Private PR draft is automatic; on a published PR requires approval.
  await get(owner, "projects.issue.update", {
    threadId: issueId,
    status: "in_progress",
  });
  const privatePullId = randomUUID();
  await db
    .update(projectPulls)
    .set({ state: "draft" })
    .where(eq(projectPulls.threadId, pullId));
  // Create a Private PR draft (needs issue.branch).
  await db.execute(
    `UPDATE work_system_internal.project_issues SET branch = 'topic' WHERE thread_id = '${issueId}'`,
  );
  const createdPrivate = await tool("projects_pull_createPrivate", {
    id: privatePullId,
    issueId,
    branch: "topic",
    body: "Initial private draft",
    draft: true,
    paths: ["README.md"],
  });
  assert.equal(createdPrivate.threadId, privatePullId);
  const privateTarget = "01971862-90a9-7abc-a890-9a191c84c246";
  const privUpdate = spec("pullRequest.update", {
    pullRequestId: privatePullId,
    draft: false,
    body: "Updated private draft",
    data_targets: [privateTarget],
    paths: ["README.md", "docs/guide.md"],
  });
  const privPreview = await preview(privUpdate);
  assert.equal(privPreview.requiresApproval, false);
  const privResult = await tool("pullRequest_update", {
    ...privUpdate.input,
    callId: privUpdate.callId,
  });
  assert.equal(privResult.private, true);
  assert.deepEqual(privResult.data_targets, [privateTarget]);
  assert.equal(privResult.draft, false);
  assert.equal(privResult.body, "Updated private draft");
  assert.deepEqual(privResult.paths, ["README.md", "docs/guide.md"]);

  // Published GitHub PR title update: Deny keeps old title, Allow updates it.
  const denyTitle = spec("pullRequest.update", {
    pullRequestId: pullId,
    title: "Denied title",
  });
  const denyTitleCard = await preview(denyTitle);
  assert.equal(denyTitleCard.requiresApproval, true);
  assert.equal(denyTitleCard.group, "issues_prs");
  assert.equal((await decide(denyTitle, denyTitleCard, "deny")).status, 200);
  assert.equal(
    (
      await tool("pullRequest_update", {
        ...denyTitle.input,
        callId: denyTitle.callId,
      })
    ).error?.code,
    "approval_denied",
  );
  assert.equal(
    (await get(owner, "projects.pull.get", { pullId })).title,
    "Delegated draft",
  );
  const allowTitle = spec("pullRequest.update", {
    pullRequestId: pullId,
    title: "Updated PR title",
  });
  const allowTitleCard = await preview(allowTitle);
  assert.equal((await decide(allowTitle, allowTitleCard, "allow")).status, 200);
  const updatedPull = await tool("pullRequest_update", {
    ...allowTitle.input,
    callId: allowTitle.callId,
  });
  assert.equal(updatedPull.title, "Updated PR title");

  // 04 9-7 & 9-15: projects.pull.change(close) is two-step + approval.
  const closeCall = transition("close");
  const closeFirst = await preview(closeCall);
  assert.equal(closeFirst.error?.code, "confirmation_required");
  assert.equal(closeFirst.error?.effect?.after?.pullState, "closed");
  const closeConfirmed = {
    ...closeCall,
    input: {
      ...closeCall.input,
      confirm_token: closeFirst.error.confirm_token,
      reason: "Owner asked to close the PR.",
    },
  };
  const closeCard = await preview(closeConfirmed);
  assert.equal(closeCard.requiresApproval, true);
  assert.equal(closeCard.group, "issues_prs");
  assert.equal((await send(closeConfirmed)).error?.code, "approval_required");
  assert.equal((await decide(closeConfirmed, closeCard, "allow")).status, 200);
  assert.equal((await send(closeConfirmed)).state, "closed");
  assert.equal(await state(), "closed");

  // 04 9-7: projects.pull.change(reopen) is 1-step + approval.
  const reopenCall = transition("reopen");
  const reopenCard = await preview(reopenCall);
  assert.equal(reopenCard.requiresApproval, true);
  assert.equal(reopenCard.group, "issues_prs");
  assert.equal((await decide(reopenCall, reopenCard, "allow")).status, 200);
  assert.equal((await send(reopenCall)).state, "draft");
  assert.equal(await state(), "draft");

  // 04 9-7 & 03 ST-10: issue.update(status: "closed") with open PR is two-step + approval.
  const closeIssue = spec("projects.issue.update", {
    threadId: issueId,
    status: "closed",
  });
  const closeIssueStep1 = await preview(closeIssue);
  assert.equal(closeIssueStep1.error?.code, "confirmation_required");
  assert.equal(closeIssueStep1.error?.effect?.closePulls?.[0]?.pullId, pullId);
  const closeIssueStep2 = {
    ...closeIssue,
    input: {
      ...closeIssue.input,
      confirm_token: closeIssueStep1.error.confirm_token,
      reason: "Owner asked to close this issue.",
    },
  };
  const closeIssueCard = await preview(closeIssueStep2);
  assert.equal(closeIssueCard.requiresApproval, true);
  assert.equal(
    (await decide(closeIssueStep2, closeIssueCard, "deny")).status,
    200,
  );
  assert.equal(
    (
      await tool("issue_update", {
        ...closeIssueStep2.input,
        callId: closeIssueStep2.callId,
      })
    ).error?.code,
    "approval_denied",
  );
  // Deny left both PR and Issue untouched.
  assert.equal(await state(), "draft");
  assert.notEqual(await inspectIssue(), "closed");

  // 04 9-7: projects.pull.summary read (regenerate: false) is automatic even
  // when issues_prs is Never; regenerate: true requires issues_prs approval.
  await db.insert(pullSummaries).values({
    pullId,
    headSha: "1".repeat(40),
    sections: [
      {
        title: "Cached summary",
        description: "Existing cached PR summary.",
        changes: [],
      },
    ],
  });
  const readSummary = spec("projects.pull.summary", {
    pullId,
    regenerate: false,
  });
  assert.equal((await preview(readSummary)).requiresApproval, false);
  const summaryDirect = await tool("projects_pull_summary", { pullId });
  assert.equal(summaryDirect.state, "ready", JSON.stringify(summaryDirect));
  assert.equal(summaryDirect.sections[0]?.title, "Cached summary");
  const summaryWithCall = await tool("projects_pull_summary", {
    ...readSummary.input,
    callId: readSummary.callId,
  });
  assert.equal(summaryWithCall.state, "ready", JSON.stringify(summaryWithCall));

  // Verify Never blocks regenerate: true with agent_action_off while read still works.
  const offRunId = randomUUID(),
    offAnswerId = randomUUID(),
    offThreadId = randomUUID(),
    offDeviceKey = randomBytes(32).toString("hex");
  await get(owner, "thread.syncPrivate", {
    channelId,
    id: offThreadId,
    kind: "thread",
    revision: 1,
    body: "Pull summary Never test",
  });
  await get(owner, "agentRun.bind", {
    runId: offRunId,
    answerId: offAnswerId,
    threadId: offThreadId,
    deviceKey: offDeviceKey,
    startedAt: new Date().toISOString(),
    harness: "codex",
    deviceName: "Summary Never device",
    settings: {
      harness: "codex",
      model: null,
      effort: null,
      permissionMode: "ask",
      planMode: false,
      actionApprovals: { issues_prs: "never" },
    },
    settingsRevision: 0,
  });
  const { token: offToken } = await get(owner, "auth.delegate", {
    agentId: "summary-never-agent",
    deviceKey: offDeviceKey,
    run: { id: offRunId, answerId: offAnswerId, threadId: offThreadId, tools: [] },
  });
  const offTool = async (name, args) => {
    const { body } = await rpc(offToken, "tools/call", {
      name,
      arguments: args,
    });
    return JSON.parse(body.result.content[0].text);
  };
  assert.equal(
    (await offTool("projects_pull_summary", { pullId, regenerate: false }))
      .state,
    "ready",
  );
  const offRegenPreview = await offTool("agent_run_preview_action", {
    runId: offRunId,
    callId: randomUUID(),
    command: "projects.pull.summary",
    input: { pullId, regenerate: true },
  });
  assert.deepEqual(
    [offRegenPreview.error?.code, offRegenPreview.error?.reason],
    ["forbidden", "agent_action_off"],
  );
  const offRegenDirect = await offTool("projects_pull_summary", {
    pullId,
    regenerate: true,
    callId: randomUUID(),
  });
  assert.deepEqual(
    [offRegenDirect.error?.code, offRegenDirect.error?.reason],
    ["forbidden", "agent_action_off"],
  );

  // Ask mode: regenerate: true requires issues_prs approval (Deny leaves no job, Allow schedules it).
  const denyRegen = spec("projects.pull.summary", { pullId, regenerate: true });
  const denyRegenCard = await preview(denyRegen);
  assert.equal(denyRegenCard.requiresApproval, true);
  assert.equal(denyRegenCard.group, "issues_prs");
  assert.equal(denyRegenCard.effect.regenerate, true);
  assert.equal(
    (
      await tool("projects_pull_summary", {
        ...denyRegen.input,
        callId: denyRegen.callId,
      })
    ).error?.code,
    "approval_required",
  );
  assert.equal((await decide(denyRegen, denyRegenCard, "deny")).status, 200);
  assert.equal(
    (
      await tool("projects_pull_summary", {
        ...denyRegen.input,
        callId: denyRegen.callId,
      })
    ).error?.code,
    "approval_denied",
  );
  assert.equal(
    (await db.select().from(pullSummaryJobs).where(eq(pullSummaryJobs.pullId, pullId)))
      .length,
    0,
  );
  const allowRegen = spec("projects.pull.summary", {
    pullId,
    regenerate: true,
  });
  const allowRegenCard = await preview(allowRegen);
  assert.equal(allowRegenCard.requiresApproval, true);
  assert.equal(allowRegenCard.group, "issues_prs");
  assert.equal((await decide(allowRegen, allowRegenCard, "allow")).status, 200);
  const regenResult = await tool("projects_pull_summary", {
    ...allowRegen.input,
    callId: allowRegen.callId,
  });
  assert.equal(regenResult.state, "updating", JSON.stringify(regenResult));
  const [regenJob] = await db
    .select()
    .from(pullSummaryJobs)
    .where(eq(pullSummaryJobs.pullId, pullId));
  assert.equal(regenJob?.requireWrite, true);
  await db.delete(pullSummaryJobs).where(eq(pullSummaryJobs.pullId, pullId));
  await db.delete(pullSummaries).where(eq(pullSummaries.pullId, pullId));

  // Ready the PR so we can test issue.update(status: "completed") two-step merge Deny & projects.pull.merge Allow!
  const markReady = transition("ready");
  assert.equal(
    (await decide(markReady, await preview(markReady), "allow")).status,
    200,
  );
  assert.equal((await send(markReady)).state, "open");

  // 04 9-7 & completion 32: issue.update(status: "completed") with open PR -> two-step + Deny leaves PR open!
  const completeIssue = spec("projects.issue.update", {
    threadId: issueId,
    status: "completed",
  });
  const completeStep1 = await preview(completeIssue);
  assert.equal(completeStep1.error?.code, "confirmation_required");
  assert.equal(completeStep1.error?.effect?.mergePulls?.[0]?.pullId, pullId);
  const completeStep2 = {
    ...completeIssue,
    input: {
      ...completeIssue.input,
      confirm_token: completeStep1.error.confirm_token,
      reason: "Owner asked to complete this issue.",
    },
  };
  const completeCard = await preview(completeStep2);
  assert.equal(completeCard.requiresApproval, true);
  assert.equal(completeCard.effect.mergePulls?.[0]?.pullId, pullId);
  assert.equal((await decide(completeStep2, completeCard, "deny")).status, 200);
  assert.equal(
    (
      await tool("issue_update", {
        ...completeStep2.input,
        callId: completeStep2.callId,
      })
    ).error?.code,
    "approval_denied",
  );
  assert.equal(await state(), "open");

  // 04 9-7 & completion 45: projects.pull.merge -> two-step confirmation + Allow merges PR & completes Issue!
  const mergeOpts = await tool("projects_pull_mergeOptions", { pullId });
  assert.equal(mergeOpts.mergeAllowed, true, JSON.stringify(mergeOpts));
  const mergeCall = spec("projects.pull.merge", {
    pullId,
    headSha: mergeOpts.headSha,
    method: "squash",
  });
  const mergeStep1 = await preview(mergeCall);
  assert.equal(mergeStep1.error?.code, "confirmation_required");
  assert.equal(mergeStep1.error?.effect?.method, "squash");
  assert.equal(mergeStep1.error?.effect?.after?.issueStatus, "completed");
  const mergeStep2 = {
    ...mergeCall,
    input: {
      ...mergeCall.input,
      confirm_token: mergeStep1.error.confirm_token,
      reason: "Owner asked to squash and merge the PR.",
    },
  };
  const mergeCard = await preview(mergeStep2);
  assert.equal(mergeCard.requiresApproval, true);
  assert.equal(mergeCard.group, "issues_prs");
  assert.equal(
    (
      await tool("projects_pull_merge", {
        ...mergeStep2.input,
        callId: mergeStep2.callId,
      })
    ).error?.code,
    "approval_required",
  );
  assert.equal((await decide(mergeStep2, mergeCard, "allow")).status, 200);
  const merged = await tool("projects_pull_merge", {
    ...mergeStep2.input,
    callId: mergeStep2.callId,
  });
  assert.equal(merged.state, "merged", JSON.stringify(merged));
  assert.equal(await state(), "merged");
  assert.equal(await inspectIssue(), "completed");

  // Restore issue to in_progress so subsequent assertions in exerciseIssueActions stay intact.
  await get(owner, "projects.issue.update", {
    threadId: issueId,
    status: "in_progress",
  });
  await db
    .delete(githubAccounts)
    .where(
      and(
        eq(githubAccounts.workspaceId, workspaceId),
        eq(githubAccounts.memberId, memberId),
      ),
    );
  await db
    .delete(githubApps)
    .where(
      and(eq(githubApps.workspaceId, workspaceId), eq(githubApps.appId, "999")),
    );
}
