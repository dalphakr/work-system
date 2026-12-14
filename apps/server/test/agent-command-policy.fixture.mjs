import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
  agentActionConfirmations,
  agentRuns,
} from "@work-system/db/schema/agent-runs";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import {
  agentToolName,
  localRepoInputs,
} from "@work-system/protocol/agent-runs";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

// agentRun.previewAction output as desktop 0.1.1129 parses it
// (packages/protocol/src/agent-runs.ts at e85e1a67).
const releasedPreviewOutput = z.strictObject({
  inputHash: z.hash("sha256"),
  requiresApproval: z.boolean(),
  effect: z.record(z.string(), z.json()),
  group: z
    .enum([
      "posts",
      "issues_prs",
      "channels",
      "projects",
      "local_git",
      "workspace",
      "data",
      "plugin_tools",
    ])
    .optional(),
});

// Runs in Private AI threads call through the server's Agent command table
// (04 9-7) over MCP and over HTTP with the same delegation. An Ask run holds
// public changes for approval, a Full access run applies them at once (9-13).
export async function exerciseAgentCommandPolicy({
  db,
  owner,
  second,
  get,
  fails,
  rpc,
}) {
  const { id: channelId } = await get(owner, "channel.create", {
    name: "Agent policy",
  });
  await get(second, "channel.join", { channelId });
  const { id: published } = await get(owner, "thread.create", {
    channelId,
    body: "Owner public post",
  });
  const { id: foreign } = await get(second, "thread.create", {
    channelId,
    body: "Second member post",
  });

  async function startRun(member, permissionMode, actionApprovals) {
    const rootId = randomUUID(),
      answerId = randomUUID(),
      runId = randomUUID(),
      deviceKey = randomBytes(32).toString("hex");
    await get(member, "thread.syncPrivate", {
      channelId,
      id: rootId,
      kind: "thread",
      revision: 1,
      body: `Agent policy run (${permissionMode})`,
    });
    await get(member, "agentRun.bind", {
      runId,
      answerId,
      threadId: rootId,
      deviceKey,
      startedAt: new Date().toISOString(),
      harness: "codex",
      deviceName: "Policy device",
      settings: {
        harness: "codex",
        model: null,
        effort: null,
        permissionMode,
        planMode: false,
        ...(actionApprovals && { actionApprovals }),
      },
      settingsRevision: 0,
    });
    const [run] = await db
      .select({ settings: agentRuns.promptSettings })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId));
    assert.equal(run?.settings?.permissionMode, permissionMode);
    const { token } = await get(member, "auth.delegate", {
      agentId: "policy-agent",
      deviceKey,
      run: { id: runId, answerId, threadId: rootId, tools: [] },
    });
    const tool = async (name, args) => {
      const { body } = await rpc(token, "tools/call", {
        name,
        arguments: args,
      });
      return JSON.parse(body.result.content[0].text);
    };
    const delegated = (name, input) =>
      member.call(name, input, { authorization: `Bearer ${token}` });
    const call = (command, input) => ({
      runId,
      callId: randomUUID(),
      command,
      input,
    });
    const preview = (s) =>
      tool("agent_run_preview_action", { ...s, includeApproval: true });
    // The preview as desktop 0.1.1129 sends it, over HTTP without includeApproval.
    const releasedPreview = async (s) => {
      const { status, value } = await delegated("agentRun.previewAction", s);
      assert.equal(status, 200, JSON.stringify(value));
      return value;
    };
    const apply = (s) =>
      tool(s.command.replaceAll(".", "_"), { ...s.input, callId: s.callId });
    const decision = (s, card) => ({
      runId,
      deviceKey,
      callId: s.callId,
      command: s.command,
      inputHash: card.inputHash,
      decision: "allow",
    });
    const approve = (s, card) =>
      get(member, "agentRun.approveAction", decision(s, card));
    const deny = (s, card) =>
      get(member, "agentRun.approveAction", {
        ...decision(s, card),
        decision: "deny",
      });
    // The second call of a two-step action (04 9-15).
    const confirmed = (s, confirm_token, reason) => ({
      ...s,
      input: { ...s.input, confirm_token, reason },
    });
    return {
      rootId,
      token,
      tool,
      delegated,
      call,
      preview,
      apply,
      releasedPreview,
      decision,
      approve,
      deny,
      confirmed,
    };
  }

  // 04 9-7: both RDB membership changes use the data approval group.
  const participant = await startRun(second, "ask");
  const rdbId = (await get(second, "rdb.list")).rdbs[0].id;
  for (const command of ["rdb.join", "rdb.leave"]) {
    const action = participant.call(command, { rdbId });
    const card = await participant.preview(action);
    assert.deepEqual([card.group, card.requiresApproval], ["data", true]);
    assert.equal(
      (await participant.apply(action)).error?.code,
      "approval_required",
    );
    await participant.approve(action, card);
    const expected = {
      rdbId,
      my_role: command === "rdb.join" ? "member" : null,
      changed: true,
    };
    assert.deepEqual(await participant.apply(action), expected);
    assert.deepEqual(await participant.apply(action), expected);
    assert.equal(
      (await get(second, "rdb.get", { rdbId })).my_role,
      expected.my_role,
    );
  }

  // Ask when needed
  const ask = await startRun(owner, "ask");
  const listed = (await rpc(ask.token, "tools/list", {})).body.result.tools;
  const byCommand = new Map(
    listed.map((t) => [t._meta?.["work-system/command"], t]),
  );
  const toggle = ask.call("rdb.update", { rdbId, require_review: false });
  const toggleCard = await ask.preview(toggle);
  assert.deepEqual(
    [toggleCard.group, toggleCard.requiresApproval],
    ["data", true],
  );
  assert.equal((await ask.apply(toggle)).error?.code, "approval_required");
  await ask.approve(toggle, toggleCard);
  assert.equal((await ask.apply(toggle)).require_review, false);
  await get(owner, "rdb.update", { rdbId, require_review: true });
  const readTableChannel = byCommand.get("dataChannel.get");
  const ensureTableChannel = byCommand.get("dataChannel.ensure");
  assert.equal(readTableChannel.annotations.readOnlyHint, true);
  assert.match(readTableChannel.description, /data channel comment count/);
  assert.deepEqual(ensureTableChannel.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
  });
  assert.match(ensureTableChannel.description, /No post is created/);
  for (const entry of [readTableChannel, ensureTableChannel])
    assert.equal(entry._meta["work-system/approval"], undefined);
  // A first table post uses the same public/Private approval rule as channel posts.
  const destination = { rdb: rdbId, schema: "work_system", table: "members" };
  const publicTable = ask.call("thread.create", {
    data_channel: destination,
    body: "Table question",
    visibility: "public",
  });
  const privateTable = ask.call("thread.create", {
    data_channel: destination,
    body: "Table note",
    visibility: "private",
  });
  assert.equal((await ask.preview(publicTable)).requiresApproval, true);
  assert.equal((await ask.apply(publicTable)).error?.code, "approval_required");
  assert.equal((await ask.preview(privateTable)).requiresApproval, false);
  assert.equal((await ask.apply(privateTable)).body, "Table note");
  for (const name of [
    "projects.review.deletePrivate",
    "projects.pull.cancelDescription",
    "aiModel.startServerLogin",
    "workspace.transferOwnership",
    "agentRun.approveAction",
  ])
    assert.equal(byCommand.has(name), false, name);
  for (const name of [
    "thread.create",
    "thread.update",
    "thread.delete",
    "thread.publish",
    "reaction.add",
    "channel.create",
    "channel.archive",
    "channel.unarchive",
    "channel.move",
    "channel.setMain",
    "dm.open",
    "member.setRole",
    "invitation.create",
    "projects.issue.createFromThread",
    "projects.issue.create",
    "projects.issue.update",
    "projects.issue.remove",
    "projects.issue.ensureBranch",
    "projects.pull.create",
    "projects.pull.change",
    "projects.pull.summary",
    "projects.pull.merge",
    "pullRequest.merge",
    "pullRequest.update",
    "pullRequest.addDataChanges",
    "pullRequest.checkData",
    "pullRequest.resolveDataConflict",
    "pullRequest.applyData",
    "projects.pull.requestReview",
    "projects.review.submit",
    "plugin.add",
    "context.editThread",
    "aiModel.create",
    "aiModel.connect",
    "aiModel.update",
    "aiModel.setWorkspaceDefault",
  ]) {
    const entry = byCommand.get(name);
    assert.equal(entry?._meta["work-system/approval"], "preview", name);
    assert.ok(entry.inputSchema.required.includes("callId"), name);
  }
  // 04 9-8: secret and account-connection fields are omitted from MCP tool schemas.
  for (const [name, stripped] of [
    ["aiModel.create", ["apiKey", "grant", "loginId"]],
    ["aiModel.connect", ["apiKey"]],
    ["aiModel.update", ["apiKey", "grant"]],
  ]) {
    const props = byCommand.get(name)?.inputSchema.properties ?? {};
    for (const field of stripped)
      assert.equal(props[field], undefined, `${name}.${field}`);
  }
  // Two-step tools take the token and reason of the second call (9-15).
  for (const name of [
    "thread.delete",
    "thread.publish",
    "plugin.remove",
    "projects.review.publishPrivate",
    "projects.review.submit",
    "projects.pull.merge",
    "pullRequest.merge",
    "pullRequest.applyData",
    "projects.pull.change",
    "projects.issue.update",
    "projects.archive",
    "channel.archive",
  ])
    assert.deepEqual(
      [
        byCommand.get(name)?.inputSchema.properties.confirm_token?.type,
        byCommand.get(name)?.inputSchema.properties.reason?.type,
      ],
      ["string", "string"],
      name,
    );
  assert.equal(
    byCommand.get("thread.update")?.inputSchema.properties.confirm_token,
    undefined,
  );
  // 04 9-16: annotations and the first sentences of the descriptions.
  assert.deepEqual(byCommand.get("thread.get")?.annotations, {
    readOnlyHint: true,
  });
  assert.match(
    byCommand.get("thread.get").description,
    /^Reads Work System data\. Nothing changes, and only you see the result\. /,
  );
  assert.deepEqual(byCommand.get("thread.delete")?.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  });
  assert.match(
    byCommand.get("thread.delete").description,
    /^Deletes your post for everyone who can see it\. This can't be undone\. Work System actions group: Posts\. /,
  );
  assert.deepEqual(byCommand.get("thread.update")?.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
  });
  assert.match(
    byCommand.get("projects.pull.change").description,
    / Work System actions group: Issues and pull requests\. /,
  );
  assert.match(
    byCommand.get("projects.update").description,
    / Work System actions group: Projects\. /,
  );
  assert.equal(
    byCommand.get("projects.update").annotations.destructiveHint,
    true,
  );
  assert.doesNotMatch(
    byCommand.get("thread.markRead").description,
    /Work System actions group/,
  );
  for (const tool of listed) {
    assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", tool.name);
    assert.match(tool.description, /^[A-Z][^.]*\. /, tool.name);
  }
  // Every code span in the work-system skill is a tool name this server lists
  // (agentToolName, so renamed commands or aliases break this), a reply code or
  // input field, or a tool the device answers itself.
  const skill = await readFile(
    new URL("../../local/skills/work-system/SKILL.md", import.meta.url),
    "utf8",
  );
  const listedNames = new Set(listed.map((tool) => tool.name));
  const codesAndFields = new Set([
    "approval_required",
    "confirmation_required",
    "agent_action_off",
    "invalid_input",
    "forbidden",
    "confirm_token",
    "reason",
    "effect",
    "visibility",
    "data_targets",
  ]);
  assert.equal(byCommand.get("pullRequest.update").inputSchema.properties.data_targets.type, "array");
  const localTools = new Set([
    ...Object.keys(localRepoInputs),
    "local.plugin.loadDev",
    "local.plugin.unloadDev",
  ].map(agentToolName));
  for (const name of localTools) assert.ok(!listedNames.has(name), name);
  for (const [, span] of skill.matchAll(/`([^`]+)`/g))
    assert.ok(
      listedNames.has(span) || codesAndFields.has(span) || localTools.has(span),
      span,
    );
  for (const name of [
    "fileChannel.ensure",
    "projects.pull.createPrivate",
    "pullRequest.createFromThread",
    "review.createFromThread",
    "projects.review.savePrivate",
    "projects.pull.refresh",
    "thread.follow",
    "notification.markAllRead",
    "thread.get",
  ])
    assert.equal(
      byCommand.get(name)?._meta["work-system/approval"],
      undefined,
      name,
    );

  // 04 9-7: server.getInfo, projects.pull.mergeOptions,
  // pullRequest.getDataChanges, and dataDiff.get are exposed as read-only tools.
  for (const name of [
    "server.getInfo",
    "projects.pull.mergeOptions",
    "pullRequest.getDataChanges",
    "dataDiff.get",
  ]) {
    assert.equal(byCommand.get(name)?.annotations?.readOnlyHint, true, name);
  }
  // Refused: absent from the MCP list and forbidden over delegated HTTP (04 9-8, completion 47).
  assert.equal(
    (await ask.tool("projects_review_deletePrivate", { pullId: randomUUID() }))
      .error?.code,
    "not_found",
  );
  for (const [name, input] of [
    ["projects.review.deletePrivate", { pullId: randomUUID() }],
    ["workspace.transferOwnership", { memberId: randomUUID() }],
    ["agentRun.approveAction", { runId: randomUUID() }],
    ["auth.changePassword", { currentPassword: "x", newPassword: "y" }],
    ["rdb.connect", {}],
  ]) {
    const r = await ask.delegated(name, input);
    assert.deepEqual([r.status, r.value.error?.code], [403, "forbidden"], name);
  }

  // Automatic: a post without a visibility is Private, personal state applies.
  // An Issue needs a project channel before it can wait for approval (9-4,
  // issue-action.fixture covers the approval itself).
  const before = await db.select({ id: threads.id }).from(threads);
  assert.equal(
    (
      await ask.delegated("projects.issue.create", {
        channelId,
        body: "Public issue?",
        visibility: "public",
      })
    ).value.error?.code,
    "thread_not_eligible",
  );
  assert.equal(
    (await db.select({ id: threads.id }).from(threads)).length,
    before.length,
  );
  const draft = await ask.tool("thread_create", {
    channelId,
    body: "Agent draft",
  });
  assert.equal(draft.error, undefined, JSON.stringify(draft));
  const [stored] = await db
    .select({ isPrivate: threads.isPrivate })
    .from(threads)
    .where(eq(threads.id, draft.id));
  assert.equal(stored?.isPrivate, true);
  await fails(second, "thread.get", { threadId: draft.id }, "not_found");
  assert.equal(
    (await ask.tool("thread_follow", { threadId: published })).error,
    undefined,
  );

  // Approval: a public post needs the owner's approval, a Private one does not.
  const privateEdit = ask.call("thread.update", {
    threadId: draft.id,
    body: "Agent draft, edited",
  });
  // The preview says why a call runs without a card (04 9-15, Approval).
  const basisOf = ({ requiresApproval, approval }) => [
    requiresApproval,
    approval,
  ];
  assert.deepEqual(basisOf(await ask.preview(privateEdit)), [
    false,
    "not-needed",
  ]);
  assert.equal((await ask.apply(privateEdit)).body, "Agent draft, edited");

  const publicEdit = ask.call("thread.update", {
    threadId: published,
    body: "Owner public post, edited by Agent",
  });
  const card = await ask.preview(publicEdit);
  assert.equal(card.requiresApproval, true);
  assert.equal(card.approval, undefined);
  assert.deepEqual(card.effect, {
    threadId: published,
    channelId,
    before: "Owner public post",
    after: "Owner public post, edited by Agent",
  });
  assert.equal((await ask.apply(publicEdit)).error?.code, "approval_required");
  assert.equal(
    (
      await ask.delegated("thread.update", {
        ...publicEdit.input,
        callId: publicEdit.callId,
      })
    ).value.error?.code,
    "approval_required",
  );
  await fails(
    second,
    "agentRun.approveAction",
    ask.decision(publicEdit, card),
    "not_found",
  );
  assert.equal(
    (await get(second, "thread.get", { threadId: published })).thread.body,
    "Owner public post",
  );
  await ask.approve(publicEdit, card);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await ask.apply(publicEdit)).body,
      "Owner public post, edited by Agent",
    );
  assert.equal(
    (await get(second, "thread.get", { threadId: published })).thread.body,
    "Owner public post, edited by Agent",
  );
  assert.equal(
    (
      await ask.preview(
        ask.call("thread.update", { threadId: foreign, body: "Not yours" }),
      )
    ).error?.code,
    "forbidden",
  );

  // A public post and a reaction wait for approval, a Private reply does not.
  const publicPost = ask.call("thread.create", {
    channelId,
    body: "Agent public post",
    visibility: "public",
  });
  const postCard = await ask.preview(publicPost);
  assert.equal(postCard.requiresApproval, true);
  assert.equal((await ask.apply(publicPost)).error?.code, "approval_required");
  const privateReply = ask.call("thread.create", {
    parentThreadId: published,
    body: "Agent private reply",
    visibility: "private",
  });
  assert.equal((await ask.preview(privateReply)).requiresApproval, false);
  assert.equal((await ask.apply(privateReply)).error, undefined);
  const reaction = ask.call("reaction.add", {
    threadId: published,
    emoji: "👍",
  });
  const reactionCard = await ask.preview(reaction);
  assert.deepEqual(
    [reactionCard.requiresApproval, reactionCard.effect],
    [true, { command: "reaction.add", input: reaction.input }],
  );
  assert.equal((await ask.apply(reaction)).error?.code, "approval_required");
  await ask.approve(publicPost, postCard);
  const posted = await ask.apply(publicPost);
  assert.equal(
    (await get(second, "thread.get", { threadId: posted.id })).thread.body,
    "Agent public post",
  );
  // 9-15: deleting takes two calls even when it needs no approval. The first
  // call returns the effect and a token and changes nothing.
  const deletedAt = async (threadId) =>
    (
      await db
        .select({ deletedAt: threads.deletedAt })
        .from(threads)
        .where(eq(threads.id, threadId))
    )[0]?.deletedAt ?? null;
  const ownDelete = ask.call("thread.delete", { threadId: draft.id });
  const draftEffect = {
    threadId: draft.id,
    channelId,
    before: "Agent draft, edited",
  };
  const deletePreview = await ask.preview(ownDelete);
  assert.deepEqual(
    [deletePreview.error?.code, deletePreview.error?.effect],
    ["confirmation_required", draftEffect],
  );
  const firstDelete = await ask.apply(ownDelete);
  assert.deepEqual(
    [firstDelete.error?.code, firstDelete.error?.effect],
    ["confirmation_required", draftEffect],
  );
  const deleteToken = firstDelete.error.confirm_token;
  assert.equal(typeof deleteToken, "string");
  assert.notEqual(deleteToken, deletePreview.error.confirm_token);
  assert.equal(await deletedAt(draft.id), null);
  const reason = "The owner asked to remove the draft.";
  for (const empty of [undefined, "", "   "])
    assert.equal(
      (await ask.apply(ask.confirmed(ownDelete, deleteToken, empty))).error
        ?.code,
      "invalid_input",
    );
  // A token works only for the input it was issued for.
  const otherDraft = await ask.tool("thread_create", {
    channelId,
    body: "Second Agent draft",
  });
  const otherDelete = ask.call("thread.delete", { threadId: otherDraft.id });
  const misused = await ask.apply(
    ask.confirmed(otherDelete, deleteToken, reason),
  );
  assert.equal(misused.error?.code, "confirmation_required");
  assert.notEqual(misused.error.confirm_token, deleteToken);
  assert.equal(await deletedAt(otherDraft.id), null);
  // An empty token is a first call. A token with another form or from another
  // run is refused, and each refusal issues a new token.
  for (const token of [null, "", `${deleteToken}.x`]) {
    const refused = await ask.apply(ask.confirmed(ownDelete, token, reason));
    assert.equal(refused.error?.code, "confirmation_required", String(token));
    assert.notEqual(refused.error.confirm_token, deleteToken);
  }
  const otherRun = await startRun(owner, "ask");
  const crossRun = await otherRun.apply(
    otherRun.confirmed(
      otherRun.call("thread.delete", { threadId: draft.id }),
      deleteToken,
      reason,
    ),
  );
  assert.equal(crossRun.error?.code, "confirmation_required");
  assert.equal(await deletedAt(draft.id), null);
  // Archiving a project takes two steps, restoring it takes one call (9-7).
  const projectId = randomUUID();
  const archive = await ask.preview(
    ask.call("projects.archive", { projectId, archived: true }),
  );
  assert.equal(archive.error?.code, "confirmation_required");
  const restore = await ask.preview(
    ask.call("projects.archive", { projectId, archived: false }),
  );
  assert.deepEqual(
    [restore.error, restore.requiresApproval],
    [undefined, true],
    JSON.stringify(restore),
  );
  // A preview checks the token without using it, then the call runs once.
  assert.equal(
    (await ask.preview(ask.confirmed(ownDelete, deleteToken, reason)))
      .requiresApproval,
    false,
  );
  assert.deepEqual(
    await ask.apply(ask.confirmed(ownDelete, deleteToken, reason)),
    { ok: true },
  );
  assert.notEqual(await deletedAt(draft.id), null);
  // A resent call after a lost response gets the first result, though the
  // post is gone (V-12). The preview repeats the stored one. Another input
  // under the same call ID still conflicts.
  assert.deepEqual(
    await ask.apply(ask.confirmed(ownDelete, deleteToken, reason)),
    { ok: true },
  );
  const resentPreview = await ask.preview(
    ask.confirmed(ownDelete, deleteToken, reason),
  );
  assert.deepEqual(
    [
      resentPreview.requiresApproval,
      resentPreview.effect,
      resentPreview.approval,
    ],
    [false, draftEffect, "not-needed"],
    JSON.stringify(resentPreview),
  );
  assert.equal(
    (
      await ask.apply({
        ...ownDelete,
        input: { threadId: otherDraft.id, confirm_token: deleteToken, reason },
      })
    ).error?.code,
    "conflict",
  );
  const used = await db
    .select()
    .from(agentActionConfirmations)
    .where(eq(agentActionConfirmations.runId, ownDelete.runId));
  assert.deepEqual(
    used.map((row) => [row.callId, row.command, row.reason, row.effect]),
    [[ownDelete.callId, "thread.delete", reason, draftEffect]],
  );
  // A resent delete rechecks the owner's access (#651). While the owner can't
  // read the channel, the receipt isn't returned.
  const ownerId = (await get(owner, "me.get")).member.id;
  const secondId = (await get(second, "me.get")).member.id;
  const { id: dmId } = await get(owner, "dm.open", { memberId: secondId });
  const dmDraft = await ask.tool("thread_create", {
    channelId: dmId,
    body: "Agent draft in a DM",
  });
  assert.equal(dmDraft.error, undefined, JSON.stringify(dmDraft));
  const dmDelete = ask.call("thread.delete", { threadId: dmDraft.id });
  const dmToken = (await ask.apply(dmDelete)).error?.confirm_token;
  assert.equal(typeof dmToken, "string");
  const dmConfirmed = ask.confirmed(dmDelete, dmToken, reason);
  assert.deepEqual(await ask.apply(dmConfirmed), { ok: true });
  const ownerSeat = and(
    eq(channelMembers.channelId, dmId),
    eq(channelMembers.userId, ownerId),
  );
  const [seat] = await db.select().from(channelMembers).where(ownerSeat);
  assert.ok(seat);
  await db.delete(channelMembers).where(ownerSeat);
  for (const resent of [
    await ask.apply(dmConfirmed),
    await ask.preview(dmConfirmed),
  ])
    assert.equal(resent.error?.code, "not_found", JSON.stringify(resent));
  await db.insert(channelMembers).values(seat);
  assert.deepEqual(await ask.apply(dmConfirmed), { ok: true });
  // A public post's delete confirms first, then waits for the card, which
  // shows the reason the local runtime passes on.
  const publicDelete = ask.call("thread.delete", { threadId: posted.id });
  const publicToken = (await ask.apply(publicDelete)).error?.confirm_token;
  assert.equal(typeof publicToken, "string");
  const confirmedPublic = ask.confirmed(publicDelete, publicToken, reason);
  const deleteCard = await ask.preview(confirmedPublic);
  assert.deepEqual(
    [deleteCard.requiresApproval, deleteCard.group, deleteCard.effect],
    [
      true,
      "posts",
      { threadId: posted.id, channelId, before: "Agent public post" },
    ],
  );
  assert.equal(
    (await ask.apply(confirmedPublic)).error?.code,
    "approval_required",
  );
  assert.equal(await deletedAt(posted.id), null);
  await ask.approve(publicDelete, deleteCard);
  assert.deepEqual(await ask.apply(confirmedPublic), { ok: true });
  assert.notEqual(await deletedAt(posted.id), null);
  assert.deepEqual(await ask.apply(confirmedPublic), { ok: true });
  assert.deepEqual(await ask.approve(publicDelete, deleteCard), {
    decision: "allow",
  });
  // Archiving a channel confirms first, then waits for the card. Restoring it
  // takes the card alone (01 C-09, 04 9-7, 9-15).
  const { id: shelfId } = await get(owner, "channel.create", {
    name: "Agent shelf",
  });
  const shelfArchived = async () =>
    (await get(owner, "channel.get", { channelId: shelfId })).archived;
  const shelfArchive = ask.call("channel.archive", { channelId: shelfId });
  const shelfToken = (await ask.apply(shelfArchive)).error?.confirm_token;
  assert.equal(typeof shelfToken, "string");
  const confirmedShelf = ask.confirmed(
    shelfArchive,
    shelfToken,
    "The owner asked to close the shelf channel.",
  );
  const shelfCard = await ask.preview(confirmedShelf);
  assert.deepEqual(
    [shelfCard.requiresApproval, shelfCard.group],
    [true, "channels"],
  );
  assert.equal(
    (await ask.apply(confirmedShelf)).error?.code,
    "approval_required",
  );
  assert.equal(await shelfArchived(), false);
  await ask.approve(shelfArchive, shelfCard);
  assert.equal((await ask.apply(confirmedShelf)).archived, true);
  assert.equal(await shelfArchived(), true);
  const shelfRestore = ask.call("channel.unarchive", { channelId: shelfId });
  const restoreCard = await ask.preview(shelfRestore);
  assert.deepEqual(
    [restoreCard.error, restoreCard.requiresApproval, restoreCard.group],
    [undefined, true, "channels"],
  );
  assert.equal(
    (await ask.apply(shelfRestore)).error?.code,
    "approval_required",
  );
  await ask.approve(shelfRestore, restoreCard);
  assert.equal((await ask.apply(shelfRestore)).archived, false);
  assert.equal(await shelfArchived(), false);

  // Allow for this run and Always allow skip the card for later calls of the
  // same group in that run only (04 9-5). Other groups and runs still ask.
  const scoped = await startRun(owner, "ask");
  const onceEdit = scoped.call("thread.update", {
    threadId: published,
    body: "Edited once",
  });
  const onceCard = await scoped.preview(onceEdit);
  await scoped.approve(onceEdit, onceCard);
  assert.equal((await scoped.apply(onceEdit)).body, "Edited once");
  const firstEdit = scoped.call("thread.update", {
    threadId: published,
    body: "Edited for this run",
  });
  const firstCard = await scoped.preview(firstEdit);
  assert.deepEqual(
    [firstCard.requiresApproval, firstCard.group],
    [true, "posts"],
  );
  await get(owner, "agentRun.approveAction", {
    ...scoped.decision(firstEdit, firstCard),
    scope: "run",
  });
  await fails(
    owner,
    "agentRun.approveAction",
    { ...scoped.decision(firstEdit, firstCard), scope: "always" },
    "conflict",
  );
  assert.equal((await scoped.apply(firstEdit)).body, "Edited for this run");
  // A call the card decided keeps answering with the card when resent (V-12).
  // A later "Allow for this run" doesn't change it.
  for (const decided of [firstEdit, onceEdit])
    assert.deepEqual(basisOf(await scoped.preview(decided)), [true, undefined]);
  const laterEdit = scoped.call("thread.update", {
    threadId: published,
    body: "Edited again in this run",
  });
  const laterCard = await scoped.preview(laterEdit);
  assert.deepEqual(basisOf(laterCard), [false, "allowed-for-run"]);
  assert.equal(
    (await scoped.apply(laterEdit)).body,
    "Edited again in this run",
  );
  // A call that ran without a card takes no decision afterwards.
  await fails(
    owner,
    "agentRun.approveAction",
    scoped.decision(laterEdit, laterCard),
    "conflict",
  );
  assert.deepEqual(basisOf(await scoped.preview(laterEdit)), [
    false,
    "allowed-for-run",
  ]);
  // Desktop 0.1.1129 sends no includeApproval and parses the output strictly.
  // A first and a resent preview leave approval out for it.
  const releasedEdit = scoped.call("thread.update", {
    threadId: published,
    body: "Edited by an older desktop",
  });
  for (const sent of [releasedEdit, releasedEdit, laterEdit]) {
    const output = await scoped.releasedPreview(sent);
    assert.equal(releasedPreviewOutput.parse(output).requiresApproval, false);
    assert.equal(Object.hasOwn(output, "approval"), false, sent.callId);
  }
  assert.equal(
    (await scoped.apply(releasedEdit)).body,
    "Edited by an older desktop",
  );
  const laterReaction = scoped.call("reaction.add", {
    threadId: foreign,
    emoji: "🎉",
  });
  assert.equal((await scoped.apply(laterReaction)).error, undefined);
  const firstChannel = scoped.call("channel.create", { name: "Run scope one" });
  const channelCard = await scoped.preview(firstChannel);
  assert.deepEqual(
    [channelCard.requiresApproval, channelCard.group],
    [true, "channels"],
  );
  assert.equal(
    (await scoped.apply(firstChannel)).error?.code,
    "approval_required",
  );
  await get(owner, "agentRun.approveAction", {
    ...scoped.decision(firstChannel, channelCard),
    scope: "always",
  });
  assert.equal((await scoped.apply(firstChannel)).error, undefined);
  const laterChannel = scoped.call("channel.create", { name: "Run scope two" });
  assert.deepEqual(basisOf(await scoped.preview(laterChannel)), [
    false,
    "always-allowed",
  ]);
  assert.equal((await scoped.apply(laterChannel)).error, undefined);
  const otherRunEdit = ask.call("thread.update", {
    threadId: published,
    body: "Another run",
  });
  assert.equal((await ask.preview(otherRunEdit)).requiresApproval, true);
  assert.equal(
    (await ask.apply(otherRunEdit)).error?.code,
    "approval_required",
  );

  // Full access: the same public changes run without a card.
  const full = await startRun(owner, "full-access");
  const fullEdit = full.call("thread.update", {
    threadId: published,
    body: "Edited in Full access",
  });
  // Full access shows as not needed (04 completion 45).
  assert.deepEqual(basisOf(await full.preview(fullEdit)), [
    false,
    "not-needed",
  ]);
  assert.equal((await full.apply(fullEdit)).body, "Edited in Full access");
  assert.equal(
    (await get(second, "thread.get", { threadId: published })).thread.body,
    "Edited in Full access",
  );
  const fullPost = await full.apply(
    full.call("thread.create", {
      channelId,
      body: "Full access public post",
      visibility: "public",
    }),
  );
  assert.equal(fullPost.error, undefined, JSON.stringify(fullPost));
  assert.equal(
    (await get(second, "thread.get", { threadId: fullPost.id })).thread.body,
    "Full access public post",
  );
  const fullReaction = full.call("reaction.add", {
    threadId: foreign,
    emoji: "👍",
  });
  assert.equal((await full.apply(fullReaction)).error, undefined);
  // Full access skips the card but still takes two calls (04 9-15, D-42).
  // Over HTTP the first call's details carry the token and effect.
  const fullDelete = full.call("thread.delete", { threadId: fullPost.id });
  const fullFirst = await full.delegated("thread.delete", {
    ...fullDelete.input,
    callId: fullDelete.callId,
  });
  const fullEffect = {
    threadId: fullPost.id,
    channelId,
    before: "Full access public post",
  };
  assert.deepEqual(
    [fullFirst.status, fullFirst.value.error?.code],
    [409, "confirmation_required"],
  );
  assert.deepEqual(fullFirst.value.error.details.effect, fullEffect);
  const fullConfirmed = full.confirmed(
    fullDelete,
    fullFirst.value.error.details.confirm_token,
    "The owner asked to delete the post.",
  );
  assert.equal((await full.preview(fullConfirmed)).requiresApproval, false);
  assert.deepEqual(await full.apply(fullConfirmed), { ok: true });
  assert.notEqual(await deletedAt(fullPost.id), null);
  // A used token can't run the same input again.
  const fullDraft = await full.tool("thread_create", {
    channelId,
    body: "Full access draft to publish",
  });
  const publishCall = () =>
    full.call("thread.publish", { threadId: fullDraft.id });
  const firstPublish = publishCall();
  const publishToken = (await full.apply(firstPublish)).error?.confirm_token;
  assert.equal(typeof publishToken, "string");
  const published_ = await full.apply(
    full.confirmed(firstPublish, publishToken, "The owner asked to publish."),
  );
  assert.equal(published_.error, undefined, JSON.stringify(published_));
  assert.equal(
    (await get(second, "thread.get", { threadId: fullDraft.id })).thread.body,
    "Full access draft to publish",
  );
  const reused = await full.apply(
    full.confirmed(publishCall(), publishToken, "The owner asked again."),
  );
  assert.equal(reused.error?.code, "confirmation_required");
  assert.notEqual(reused.error.confirm_token, publishToken);

  // 9-13, 9-14: a Never group refuses its visible changes in either permission
  // mode, over MCP and HTTP, while its Private changes stay automatic.
  for (const mode of ["ask", "full-access"]) {
    const off = await startRun(owner, mode, { posts: "never" });
    const offPost = off.call("thread.create", {
      channelId,
      body: `Turned off in ${mode}`,
      visibility: "public",
    });
    for (const result of [await off.preview(offPost), await off.apply(offPost)])
      assert.deepEqual(
        [result.error?.code, result.error?.reason],
        ["forbidden", "agent_action_off"],
        mode,
      );
    // Never refuses before the two-step confirmation (9-14).
    const offDelete = await off.apply(
      off.call("thread.delete", { threadId: published }),
    );
    assert.deepEqual(
      [offDelete.error?.code, offDelete.error?.reason],
      ["forbidden", "agent_action_off"],
      mode,
    );
    const http = await off.delegated("thread.create", {
      ...offPost.input,
      callId: randomUUID(),
    });
    assert.deepEqual(
      [http.status, http.value.error?.code, http.value.error?.details?.reason],
      [403, "forbidden", "agent_action_off"],
      mode,
    );
    const privatePost = await off.apply(
      off.call("thread.create", { channelId, body: `Private in ${mode}` }),
    );
    assert.equal(privatePost.error, undefined, JSON.stringify(privatePost));
  }
  // Always allow runs the group's changes without a card in Ask when needed.
  const allowed = await startRun(owner, "ask", { channels: "always_allow" });
  const allowedChannel = allowed.call("channel.create", {
    name: "Always allowed",
  });
  assert.deepEqual(basisOf(await allowed.preview(allowedChannel)), [
    false,
    "always-allowed",
  ]);
  assert.equal((await allowed.apply(allowedChannel)).error, undefined);
  // A resent proposal answers with its first basis. A Private edit that needed
  // no card stays "not needed" after the post turns public (V-12).
  const postsAllowed = await startRun(owner, "ask", { posts: "always_allow" });
  const turnsPublic = await postsAllowed.tool("thread_create", {
    channelId,
    body: "Agent draft that turns public",
  });
  const draftEdit = postsAllowed.call("thread.update", {
    threadId: turnsPublic.id,
    body: "Edited while Private",
  });
  assert.deepEqual(basisOf(await postsAllowed.preview(draftEdit)), [
    false,
    "not-needed",
  ]);
  assert.equal(
    (await postsAllowed.apply(draftEdit)).body,
    "Edited while Private",
  );
  await get(owner, "thread.publish", { threadId: turnsPublic.id });
  assert.deepEqual(basisOf(await postsAllowed.preview(draftEdit)), [
    false,
    "not-needed",
  ]);
  // The setting belongs to the run. The thread defaults leave it out.
  const defaults = await get(owner, "aiThread.getPromptSettings", {
    aiThreadId: allowed.rootId,
  });
  assert.equal(defaults.settings.permissionMode, "ask");
  assert.equal(defaults.settings.actionApprovals, undefined);

  // P-215, 04 9-7/9-8 and D-51: only the newly applied invitation gets a link.
  const inviter = await startRun(owner, "ask");
  const invitation = inviter.call("invitation.create", {
    email: "agent-invite@example.test",
    request_id: randomUUID(),
  });
  const inviteCard = await inviter.preview(invitation);
  assert.equal(inviteCard.requiresApproval, true);
  assert.doesNotMatch(JSON.stringify(inviteCard), /\/invite\//);
  assert.equal(
    (await inviter.apply(invitation)).error?.code,
    "approval_required",
  );
  assert.ok(
    !(await get(owner, "invitation.list")).invites.some(
      (item) => item.email === invitation.input.email,
    ),
  );
  await inviter.approve(invitation, inviteCard);
  const invited = await inviter.apply(invitation);
  assert.equal(invited.status, "pending");
  assert.equal(invited.emailStatus, "disabled");
  assert.match(invited.link ?? "", /\/invite\//);

  const screenLink = (await get(owner, "invitation.list")).invites.find(
    (i) => i.id === invited.id,
  ).link;
  assert.equal(screenLink, invited.link);
  const callReplay = await inviter.apply(invitation);
  assert.deepEqual(callReplay, { ...invited, link: null });

  const sameRequest = full.call("invitation.create", invitation.input);
  assert.deepEqual(await full.apply(sameRequest), { ...invited, link: null });

  const agentLists = [
    await inviter.tool("invitation_list", {}),
    (await inviter.delegated("invitation.list", {})).value,
  ];
  for (const { invites } of agentLists) {
    assert.ok(invites.some((i) => i.id === invited.id));
    assert.ok(invites.every((i) => i.link === null));
  }

  // A Member's Full access run cannot do what the Member cannot do (9-6).
  const memberRun = await startRun(second, "full-access");
  const roleChange = memberRun.call("member.setRole", {
    memberId: (await get(owner, "me.get")).member.id,
    role: "member",
  });
  assert.equal((await memberRun.preview(roleChange)).requiresApproval, false);
  assert.equal((await memberRun.apply(roleChange)).error?.code, "forbidden");

  // 04 9-7, 9-8: aiModel.create, aiModel.connect, and aiModel.update.
  // Secret/account-connection inputs are rejected with 403 forbidden; personal
  // models run automatically; workspace models require workspace approval.
  const localLlm = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") {
      res.end(JSON.stringify({ data: [{ id: "local-policy-model" }] }));
      return;
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "OK" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    );
  });
  await new Promise((resolve) => localLlm.listen(0, "127.0.0.1", resolve));
  const { port: llmPort } = localLlm.address();
  const llmUrl = `http://127.0.0.1:${llmPort}/v1`;
  try {
    // 1. Secret / credential / login_id inputs are forbidden over delegated HTTP & preview.
    for (const [cmd, input] of [
      [
        "aiModel.create",
        {
          provider: "openai",
          method: "api_key",
          scope: "workspace",
          apiKey: "sk-secret",
          models: [{ modelId: "gpt-4.1", alias: "Secret Key" }],
        },
      ],
      [
        "aiModel.create",
        {
          provider: "chatgpt",
          method: "subscription",
          scope: "workspace",
          loginId: randomUUID(),
          models: [{ modelId: "gpt-5", alias: "Secret Login" }],
        },
      ],
      [
        "aiModel.create",
        {
          provider: "chatgpt",
          method: "subscription",
          scope: "workspace",
          login_id: randomUUID(),
          models: [{ modelId: "gpt-5", alias: "Secret Login Snake" }],
        },
      ],
      [
        "aiModel.create",
        {
          provider: "chatgpt",
          method: "subscription",
          scope: "workspace",
          models: [{ modelId: "gpt-5", alias: "Implicit Sub" }],
        },
      ],
      [
        "aiModel.create",
        {
          provider: "openai",
          method: "api_key",
          scope: "personal",
          grant: { token: "secret" },
          models: [{ modelId: "gpt-4.1", alias: "Secret Grant" }],
        },
      ],
      [
        "aiModel.connect",
        {
          provider: "openai",
          method: "api_key",
          scope: "workspace",
          apiKey: "sk-connect",
        },
      ],
      [
        "aiModel.update",
        {
          aiModelId: randomUUID(),
          apiKey: "sk-update",
        },
      ],
      [
        "aiModel.update",
        {
          aiModelId: randomUUID(),
          grant: { token: "secret" },
        },
      ],
    ]) {
      const direct = await ask.delegated(cmd, { ...input, callId: randomUUID() });
      assert.deepEqual(
        [direct.status, direct.value.error?.code],
        [403, "forbidden"],
        `${cmd} direct`,
      );
      const previewed = await ask.preview(ask.call(cmd, input));
      assert.equal(previewed.error?.code, "forbidden", `${cmd} preview`);
    }

    // 2. Personal model create & update run automatically even when workspace: "never".
    const wsOff = await startRun(owner, "ask", { workspace: "never" });
    const personalCreate = wsOff.call("aiModel.create", {
      provider: "openai",
      method: "api_key",
      scope: "personal",
      models: [{ modelId: "gpt-4.1", alias: "Agent Personal Model" }],
    });
    assert.deepEqual(basisOf(await wsOff.preview(personalCreate)), [
      false,
      "not-needed",
    ]);
    const personalCreated = await wsOff.apply(personalCreate);
    assert.equal(personalCreated.scope, "personal");
    const personalUpdate = wsOff.call("aiModel.update", {
      aiModelId: personalCreated.id,
      models: [{ modelId: "gpt-4.1", alias: "Agent Personal Updated" }],
    });
    assert.deepEqual(basisOf(await wsOff.preview(personalUpdate)), [
      false,
      "not-needed",
    ]);
    const personalUpdated = await wsOff.apply(personalUpdate);
    assert.equal(personalUpdated.models[0]?.alias, "Agent Personal Updated");

    // Another member cannot preview or update owner's personal model (404).
    const foreignPersonal = memberRun.call("aiModel.update", {
      aiModelId: personalCreated.id,
      models: [{ modelId: "gpt-4.1", alias: "Hijack" }],
    });
    assert.equal(
      (await memberRun.preview(foreignPersonal)).error?.code,
      "not_found",
    );

    // 3. Workspace connect/create/update are blocked when workspace: "never".
    const wsConnectOff = wsOff.call("aiModel.connect", {
      provider: "compatible",
      method: "local_llm",
      scope: "workspace",
      baseUrl: llmUrl,
    });
    const wsConnectOffRes = await wsOff.preview(wsConnectOff);
    assert.deepEqual(
      [wsConnectOffRes.error?.code, wsConnectOffRes.error?.reason],
      ["forbidden", "agent_action_off"],
    );

    // 4. Workspace connect, create, update require workspace approval (Allow & Deny).
    const wsConnect = ask.call("aiModel.connect", {
      provider: "compatible",
      method: "local_llm",
      scope: "workspace",
      baseUrl: llmUrl,
    });
    const wsConnectCard = await ask.preview(wsConnect);
    assert.equal(wsConnectCard.requiresApproval, true);
    assert.equal(wsConnectCard.group, "workspace");
    assert.equal(
      (await ask.apply(wsConnect)).error?.code,
      "approval_required",
    );
    await ask.approve(wsConnect, wsConnectCard);
    const connected = await ask.apply(wsConnect);
    assert.equal(connected.models[0]?.id, "local-policy-model");

    const wsCreateDenied = ask.call("aiModel.create", {
      provider: "compatible",
      method: "local_llm",
      scope: "workspace",
      baseUrl: llmUrl,
      models: [{ modelId: "local-policy-model", alias: "Denied WS Local" }],
    });
    const wsCreateDeniedCard = await ask.preview(wsCreateDenied);
    assert.equal(wsCreateDeniedCard.requiresApproval, true);
    assert.equal(wsCreateDeniedCard.group, "workspace");
    await ask.deny(wsCreateDenied, wsCreateDeniedCard);
    assert.equal(
      (await ask.apply(wsCreateDenied)).error?.code,
      "approval_denied",
    );

    const wsCreate = ask.call("aiModel.create", {
      provider: "compatible",
      method: "local_llm",
      scope: "workspace",
      baseUrl: llmUrl,
      models: [{ modelId: "local-policy-model", alias: "Agent WS Local" }],
    });
    const wsCreateCard = await ask.preview(wsCreate);
    assert.equal(wsCreateCard.requiresApproval, true);
    assert.equal(wsCreateCard.group, "workspace");
    await ask.approve(wsCreate, wsCreateCard);
    const wsCreated = await ask.apply(wsCreate);
    assert.equal(wsCreated.scope, "workspace");

    // Non-admin member cannot preview/update owner's workspace model (403 forbidden).
    const foreignWsUpdate = memberRun.call("aiModel.update", {
      aiModelId: wsCreated.id,
      monthlyLimit: 500,
    });
    assert.equal(
      (await memberRun.preview(foreignWsUpdate)).error?.code,
      "forbidden",
    );

    // Owner updating workspace model requires workspace approval.
    const wsUpdate = ask.call("aiModel.update", {
      aiModelId: wsCreated.id,
      monthlyLimit: 12345,
    });
    const wsUpdateCard = await ask.preview(wsUpdate);
    assert.equal(wsUpdateCard.requiresApproval, true);
    assert.equal(wsUpdateCard.group, "workspace");
    assert.equal((await ask.apply(wsUpdate)).error?.code, "approval_required");
    await ask.approve(wsUpdate, wsUpdateCard);
    const wsUpdated = await ask.apply(wsUpdate);
    assert.equal(wsUpdated.monthlyLimit, 12345);
  } finally {
    await new Promise((resolve) => localLlm.close(resolve));
  }
}
