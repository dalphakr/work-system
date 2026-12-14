import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workSystemSkill } from "../bundled-skills.ts";
import { agentInstructions } from "../src/agent-instructions.ts";
import {
  agentRegistrations,
  readAgentPreferences,
  registeredActionApprovals,
} from "../src/agent-registrations.ts";
import { LocalError } from "../src/http.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { PrivateStore } from "../src/private-store.ts";
import { RunLog } from "../src/run-log.ts";

test("a Work System card offers the approval scopes and records the chosen one", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws action scopes "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  let changed,
    group = "posts";
  const approvals = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd) =>
      cmd === "agentRun.previewAction"
        ? {
            requiresApproval: true,
            inputHash: "1".repeat(64),
            effect: { before: "Old", after: "New" },
            ...(group && { group }),
          }
        : { ok: true },
    human: async (_cmd, p) => {
      approvals.push(p);
      return { decision: p.decision };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  const waitCard = () =>
    new Promise((resolve) => {
      changed = resolve;
    });
  const input = { threadId: "fixture", body: "New" };
  const shown = waitCard(),
    call = actions.call(1, "thread.update", input);
  await shown;
  const [card] = actions.cards();
  assert.deepEqual(card.choices, ["call", "run", "always", "deny"]);
  assert.equal(card.params.group, "posts");
  const form = {
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "allow", scope: "run" },
  };
  await assert.rejects(
    actions.respond({ ...form, result: { decision: "deny", scope: "run" } }),
    { code: "invalid_input" },
  );
  await actions.respond(form);
  await assert.rejects(
    actions.respond({ ...form, result: { decision: "allow", scope: "call" } }),
    { code: "conflict" },
  );
  assert.deepEqual(await call, { ok: true });
  assert.equal(approvals[0].scope, "run");
  const log = new RunLog();
  for (const event of store.events.page({
    threadId: thread.id,
    runId: run.id,
    afterSeq: 0,
    limit: 100,
  }).events)
    log.apply(event);
  const request = log.rows.find((row) => row.entry.kind === "request");
  // The journal lists the offered scopes, so the server accepts the chosen one.
  assert.deepEqual(request.entry.request.scopes, ["call", "run", "always"]);
  assert.deepEqual(
    [
      request.resolution.outcome,
      request.resolution.choiceId,
      request.resolution.scope,
    ],
    ["allowed", "run", "run"],
  );

  // A server without action groups records no scope, so only allow or deny is offered.
  group = undefined;
  const older = waitCard(),
    plain = actions.call(2, "thread.update", input);
  await older;
  const legacy = actions.cards().find((c) => c.requestId !== card.requestId);
  assert.deepEqual(legacy.choices, ["allow", "deny"]);
  await assert.rejects(
    actions.respond({
      ...form,
      requestId: legacy.requestId,
      responseId: randomUUID(),
    }),
    { code: "invalid_input" },
  );
  await actions.respond({
    ...form,
    requestId: legacy.requestId,
    responseId: randomUUID(),
    result: { decision: "allow" },
  });
  assert.deepEqual(await plain, { ok: true });
  assert.equal(approvals[1].scope, undefined);
  actions.close();
});

test("a second call that runs without a card records the server's ruling once in the work log", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws approval basis "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  const previews = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd, body) => {
      if (cmd !== "agentRun.previewAction") return { ok: true };
      previews.push(body);
      return {
        requiresApproval: false,
        inputHash: "1".repeat(64),
        effect: { threadId: "thread-1" },
        group: "posts",
        ...(body.includeApproval && { approval: "always-allowed" }),
      };
    },
    human: async () => assert.fail("No card is shown."),
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const first = { threadId: "thread-1" };
  const second = { ...first, confirm_token: "T1", reason: "Asked" };
  await actions.call(1, "thread.delete", first);
  await actions.call(2, "thread.delete", second);
  // A lost acknowledgment resends the same MCP request.
  await actions.call(2, "thread.delete", second);
  // A one-step command records nothing.
  await actions.call(3, "thread.update", { ...second, body: "New" });
  actions.close();
  // 04 9-15: the server reports the ruling only to a client that asks.
  assert.ok(previews.every((p) => p.includeApproval === true));
  const log = new RunLog();
  for (const event of store.events.page({
    threadId: thread.id,
    runId: run.id,
    afterSeq: 0,
    limit: 100,
  }).events)
    log.apply(event);
  const rulings = log.rows.filter(
    (row) => row.entry.method === "workSystem/action/approvalBasis",
  );
  assert.equal(rulings.length, 1);
  assert.equal(rulings[0].entry.kind, "unknown");
  assert.deepEqual(
    {
      command: rulings[0].entry.detail.command,
      confirmToken: rulings[0].entry.detail.confirmToken,
      group: rulings[0].entry.detail.group,
      approval: rulings[0].entry.detail.approval,
    },
    {
      command: "thread.delete",
      confirmToken: "T1",
      group: "posts",
      approval: "always-allowed",
    },
  );
  assert.equal(rulings[0].resolution, null);
});

test("a server from before the recorded ruling still previews every call", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws approval basis old "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  const previews = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd, body) => {
      if (cmd !== "agentRun.previewAction") return { ok: true };
      previews.push(body);
      // 0.1.1129 parses the preview input as a strict object.
      if ("includeApproval" in body)
        throw new LocalError(
          "invalid_input",
          'Unrecognized key: "includeApproval"',
          400,
        );
      return {
        requiresApproval: false,
        inputHash: "1".repeat(64),
        effect: { threadId: "thread-1" },
        group: "posts",
      };
    },
    human: async () => assert.fail("No card is shown."),
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const second = { threadId: "thread-1", confirm_token: "T1", reason: "Asked" };
  assert.deepEqual(await actions.call(1, "thread.delete", second), {
    ok: true,
  });
  actions.close();
  assert.deepEqual(
    previews.map((p) => "includeApproval" in p),
    [true, false],
  );
  const log = new RunLog();
  for (const event of store.events.page({
    threadId: thread.id,
    runId: run.id,
    afterSeq: 0,
    limit: 100,
  }).events)
    log.apply(event);
  assert.ok(
    !log.rows.some(
      (row) => row.entry.method === "workSystem/action/approvalBasis",
    ),
  );
});

test("Always allow on a card changes only the run's Agent on this device", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws always allow "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const base = {
    harness: "codex",
    connectionId: "codex-device",
    model: "gpt-fixture",
    alias: "GPT",
    prefix: "Codex",
    efforts: [],
  };
  const register = (agent) =>
    agentRegistrations(
      store.db,
      "local.agent.registrations.add",
      { expectedMemberId: "member", expectedWorkspaceId: "workspace", agent },
      () => "codex-device",
    );
  const used = randomUUID(),
    other = randomUUID();
  register({
    ...base,
    aiModelId: used,
    actionApprovals: { issues_prs: "never" },
  });
  register({ ...base, aiModelId: other });
  const agentOf = (id) =>
    readAgentPreferences(store.db).agents.find((a) => a.aiModelId === id);
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
    connectionId: "codex-device",
    model: "gpt-fixture",
  };
  const settings = {
    harness: "codex",
    model: "gpt-fixture",
    effort: null,
    permissionMode: "ask",
    planMode: false,
    actionApprovals: registeredActionApprovals(store.db, {
      ...thread,
      aiModelId: used,
    }),
  };
  assert.deepEqual(settings.actionApprovals, { issues_prs: "never" });
  const run = store.newRun(
    thread,
    "fixture",
    false,
    settings,
    undefined,
    undefined,
    used,
  );
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  let changed;
  const approvals = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd) =>
      cmd === "agentRun.previewAction"
        ? {
            requiresApproval: true,
            inputHash: "2".repeat(64),
            effect: { command: "channel.create", input: {} },
            group: "channels",
          }
        : { ok: true },
    human: async (_cmd, p) => {
      approvals.push(p);
      return { decision: p.decision };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  const shown = new Promise((resolve) => {
      changed = resolve;
    }),
    call = actions.call(1, "channel.create", { name: "launch" });
  await shown;
  const [card] = actions.cards();
  await actions.respond({
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "allow", scope: "always" },
  });
  assert.deepEqual(await call, { ok: true });
  assert.equal(approvals[0].scope, "always");
  assert.deepEqual(agentOf(used).actionApprovals, {
    issues_prs: "never",
    channels: "always_allow",
  });
  assert.equal(agentOf(other).actionApprovals, undefined);

  // A client that saves the Agent without action settings keeps them.
  register({ ...base, aiModelId: used, permissionMode: "full-access" });
  assert.deepEqual(agentOf(used).actionApprovals, {
    issues_prs: "never",
    channels: "always_allow",
  });
  actions.close();
});

test("only the live MCP request consumes its decision and a lost acknowledgment keeps its original identity", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws action requests "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  let changed,
    fail = true;
  const requests = [],
    applied = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd, p) => {
      if (cmd === "agentRun.previewAction") {
        requests.push(p);
        return {
          requiresApproval: true,
          inputHash: "1".repeat(64),
          effect: { before: "low", after: "high" },
        };
      }
      applied.push(p);
      return { ok: true };
    },
    human: async (_cmd, p) => {
      if (fail) {
        fail = false;
        throw new Error("Lost decision acknowledgment");
      }
      return { decision: p.decision };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  const waitCard = () =>
    new Promise((resolve) => {
      changed = resolve;
    });
  const name = "projects.issue.update",
    input = { threadId: "fixture", priority: "high" };
  const first = waitCard(),
    call = actions.call(1, name, input);
  await first;
  const a = actions.cards()[0];
  const form = {
    requestId: a.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "allow" },
  };
  await assert.rejects(actions.respond(form), /Lost decision/);
  await assert.rejects(
    actions.respond({ ...form, result: { decision: "deny" } }),
    { code: "conflict" },
  );
  const second = waitCard(),
    other = actions.call("1", name, input);
  await second;
  const b = actions.cards()[1];
  assert.notEqual(a.requestId, b.requestId);
  await assert.rejects(actions.respond({ ...form, requestId: b.requestId }), {
    code: "conflict",
  });
  await actions.respond(form);
  await actions.respond(form);
  assert.deepEqual(await call, { ok: true });
  assert.deepEqual(applied, [{ ...input, callId: a.params.callId }]);
  actions.cancel("1");
  await assert.rejects(other, { code: "request_expired" });
  await assert.rejects(
    actions.respond({
      ...form,
      responseId: randomUUID(),
      requestId: b.requestId,
    }),
  );
  actions.cancel(10);
  await assert.rejects(actions.call(10, name, input), {
    code: "request_expired",
  });
  assert.equal(requests.length, 2);
  actions.close();
});

test("a pending action request recorded before the native session id still expires on restart", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws action restart "));
  let store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = { id: randomUUID(), channelId: "fixture", harness: "claude" };
  const run = store.newRun(thread, "fixture");
  store.events.append(
    run,
    "request",
    "workSystem/action/requestApproval",
    { key: "call" },
    { threadId: null, requestId: "call", itemId: "call" },
  );
  store.db.close();
  store = new PrivateStore(dir);
  assert.equal(store.runs(thread.id)[0].state, "interrupted");
  const events = store.events.page({
    runId: run.id,
    threadId: thread.id,
    afterSeq: 0,
    limit: 10,
  }).events;
  assert.deepEqual(
    events.map((e) => [e.kind, e.nativeThreadId, e.nativeRequestId]),
    [
      ["request", null, "call"],
      ["expired", null, "call"],
    ],
  );
  store.db.close();
  store = new PrivateStore(dir);
  assert.equal(
    store.events.page({
      runId: run.id,
      threadId: thread.id,
      afterSeq: 0,
      limit: 10,
    }).events.length,
    2,
  );
});
test("the run context states the permission mode and the turned-off action groups", () => {
  const full = agentInstructions(
    {
      permissionMode: "full-access",
      actionApprovals: {
        data: "never",
        issues_prs: "never",
        posts: "always_allow",
      },
    },
    false,
  );
  assert.match(
    full,
    /Changes in Work System run without the owner's approval\./,
  );
  assert.doesNotMatch(full, /may wait for the owner's approval/);
  assert.match(
    full,
    /turned off for you in this run: Issues and pull requests, Structured Data\. Don't call their tools\./,
  );
  assert.match(full, /Don't use the shell, the GitHub CLI, or other tools/);
  const ask = agentInstructions({ permissionMode: "ask" }, true);
  assert.match(ask, /may wait for the owner's approval/);
  assert.match(ask, /You are in a side conversation\./);
  assert.doesNotMatch(ask, /turned off for you in this run/);
  // 04 9-16: both modes name the skill, the two-step rule and the skill path.
  for (const instructions of [full, ask]) {
    assert.match(
      instructions,
      /Read the work-system skill before you change anything other people can see\./,
    );
    assert.match(
      instructions,
      /The first call returns the effect and a confirm_token\. Check the effect, then call again with the confirm_token and a reason that names the owner's request\./,
    );
    assert.ok(
      instructions.includes(
        `The work-system skill's SKILL.md is at ${JSON.stringify(workSystemSkill.path)}.`,
      ),
    );
  }
});

test("local folder and Git tools take the server's ruling and this device's confirm token", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws local repo tools "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const previews = [],
    repoCalls = [],
    approvals = [];
  let ruling = "ask";
  let repoOffline = false;
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd, input) => {
      assert.equal(cmd, "agentRun.previewAction");
      if (ruling === "offline")
        throw new TypeError("fetch failed", {
          cause: { code: "ECONNREFUSED" },
        });
      if (ruling === "never")
        throw new LocalError(
          "forbidden",
          "This action is turned off.",
          403,
          "agent_action_off",
        );
      previews.push(input);
      return {
        requiresApproval: true,
        inputHash: createHash("sha256")
          .update(JSON.stringify(input.input))
          .digest("hex"),
        effect: { command: input.command, input: input.input },
        group: "local_git",
      };
    },
    human: async (_cmd, p) => {
      approvals.push(p);
      return { decision: p.decision };
    },
    repo: async (name, input) => {
      if (repoOffline)
        throw new TypeError("fetch failed", {
          cause: { code: "ECONNREFUSED" },
        });
      repoCalls.push([name, input]);
      return { name };
    },
  };
  let changed;
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  const waitCard = () =>
    new Promise((resolve) => {
      changed = resolve;
    });
  const projectId = randomUUID();

  const listed = new Map(
    actions.localCommandTools().map((tool) => [tool.name, tool]),
  );
  assert.deepEqual([...listed.keys()].sort(), [
    "attachment_upload",
    "local_plugin_loadDev",
    "local_plugin_unloadDev",
    "local_repo_abort_base_merge",
    "local_repo_cleanup_merged",
    "local_repo_clear_current_issue",
    "local_repo_commit_and_push",
    "local_repo_complete_base_merge",
    "local_repo_get_diff",
    "local_repo_get_file_diff",
    "local_repo_get_status",
    "local_repo_link",
    "local_repo_set_current_issue",
    "local_repo_start_base_merge",
    "local_repo_unlink",
    "local_repo_write_resolution",
  ]);
  assert.deepEqual(listed.get("local_repo_get_status").annotations, {
    readOnlyHint: true,
  });
  assert.deepEqual(listed.get("local_repo_commit_and_push").annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  });
  assert.equal(
    listed.get("local_repo_clear_current_issue").annotations.destructiveHint,
    false,
  );
  assert.match(
    listed.get("local_repo_unlink").description,
    /^[A-Z][^.]*\. .* Work System actions group: Local folder and Git\.$/,
  );
  assert.ok(
    listed.get("local_repo_unlink").inputSchema.properties.confirm_token,
  );
  assert.equal(
    listed.get("local_repo_clear_current_issue").inputSchema.properties
      .confirm_token,
    undefined,
  );
  const withoutRepo = new IssueActions(
    store,
    thread,
    run,
    { ...access, repo: undefined },
    () => {},
  );
  assert.deepEqual(
    withoutRepo.localCommandTools().map((tool) => tool.name),
    ["attachment_upload"],
  );
  assert.equal(withoutRepo.isLocalCommandTool("local_repo_get_status"), false);
  withoutRepo.close();

  // Reads run on this device without a ruling.
  assert.deepEqual(
    await actions.callLocalCommand(1, "local_repo_get_status", { projectId }),
    { name: "local.getStatus" },
  );
  await assert.rejects(
    actions.callLocalCommand(2, "local_repo_get_file_diff", { projectId }),
    { code: "invalid_input" },
  );
  assert.deepEqual(repoCalls, [["local.getStatus", { projectId }]]);
  assert.equal(previews.length, 0);
  // The local commands' stricter checks fail before a ruling or a card, and a
  // one-step tool takes no token.
  await assert.rejects(
    actions.callLocalCommand(20, "local_repo_get_file_diff", {
      projectId,
      path: "../secret",
    }),
    { code: "invalid_input" },
  );
  await assert.rejects(
    actions.callLocalCommand(21, "local_repo_commit_and_push", {
      projectId,
      branch: "main",
      paths: ["README.md"],
      message: "Fixture commit",
    }),
    { code: "invalid_input" },
  );
  await assert.rejects(
    actions.callLocalCommand(22, "local_repo_clear_current_issue", {
      projectId,
      confirm_token: "x",
      reason: "y",
    }),
    { code: "invalid_input" },
  );
  // A read that can't check the owner's access with the server is unavailable.
  repoOffline = true;
  await assert.rejects(
    actions.callLocalCommand(23, "local_repo_get_file_diff", {
      projectId,
      path: "README.md",
    }),
    { code: "unavailable", status: 503 },
  );
  repoOffline = false;
  assert.deepEqual(repoCalls, [["local.getStatus", { projectId }]]);
  assert.equal(previews.length, 0);

  // The first call of a two-step tool runs nothing and returns the effect
  // with a token (04 9-15).
  const push = {
    projectId,
    branch: "aprv-1-fixture",
    paths: ["README.md"],
    message: "Fixture commit",
  };
  const first = await actions
    .callLocalCommand(3, "local_repo_commit_and_push", push)
    .catch((error) => error);
  assert.equal(first.code, "confirmation_required");
  assert.deepEqual(first.confirmation.effect, {
    command: "local.repo.commitAndPush",
    input: push,
  });
  const token = first.confirmation.confirm_token;
  assert.equal(actions.cards().length, 0);
  const reason = "The owner asked me to push the README fix.";
  await assert.rejects(
    actions.callLocalCommand(4, "local_repo_commit_and_push", {
      ...push,
      confirm_token: token,
      reason: " ",
    }),
    { code: "invalid_input" },
  );
  const otherInput = await actions
    .callLocalCommand(5, "local_repo_commit_and_push", {
      ...push,
      message: "Other message",
      confirm_token: token,
      reason,
    })
    .catch((error) => error);
  assert.equal(otherInput.code, "confirmation_required");
  assert.notEqual(otherInput.confirmation.confirm_token, token);
  assert.equal(repoCalls.length, 1);

  // The second call shows the card with the reason, then runs once.
  const shown = waitCard();
  const second = actions.callLocalCommand(6, "local_repo_commit_and_push", {
    ...push,
    confirm_token: token,
    reason,
  });
  await shown;
  const [card] = actions.cards();
  assert.equal(card.params.command, "local.repo.commitAndPush");
  assert.equal(card.params.reason, reason);
  assert.equal(card.params.group, "local_git");
  // The server rules on the input without the device's token and reason.
  assert.deepEqual(previews.at(-1).input, push);
  await actions.respond({
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "allow", scope: "call" },
  });
  assert.deepEqual(await second, { name: "local.commitAndPush" });
  assert.deepEqual(repoCalls.at(-1), ["local.commitAndPush", push]);
  assert.equal(approvals[0].command, "local.repo.commitAndPush");
  // A replay of the same call returns its result without running it again.
  assert.deepEqual(
    await actions.callLocalCommand(6, "local_repo_commit_and_push", {
      ...push,
      confirm_token: token,
      reason,
    }),
    { name: "local.commitAndPush" },
  );
  assert.equal(repoCalls.length, 2);
  // A token works once.
  const reused = await actions
    .callLocalCommand(7, "local_repo_commit_and_push", {
      ...push,
      confirm_token: token,
      reason,
    })
    .catch((error) => error);
  assert.equal(reused.code, "confirmation_required");
  assert.equal(repoCalls.length, 2);

  // A one-step change waits for the card, and a denied call doesn't run.
  const clearCard = waitCard();
  const clear = actions.callLocalCommand(8, "local_repo_clear_current_issue", {
    projectId,
    changes: "bring",
  });
  await clearCard;
  const pending = actions
    .cards()
    .find((c) => c.params.command === "local.repo.clearCurrentIssue");
  await actions.respond({
    requestId: pending.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { decision: "deny" },
  });
  await assert.rejects(clear, { code: "approval_denied" });
  assert.equal(repoCalls.length, 2);

  // Without the server there is no ruling, and Never is passed through.
  ruling = "offline";
  await assert.rejects(
    actions.callLocalCommand(9, "local_repo_unlink", { projectId }),
    { code: "unavailable", status: 503 },
  );
  ruling = "never";
  await assert.rejects(
    actions.callLocalCommand(10, "local_repo_unlink", { projectId }),
    { code: "forbidden", reason: "agent_action_off" },
  );
  assert.equal(repoCalls.length, 2);

  // A token ends with its run.
  ruling = "ask";
  const unlinkFirst = await actions
    .callLocalCommand(11, "local_repo_unlink", { projectId })
    .catch((error) => error);
  assert.equal(unlinkFirst.code, "confirmation_required");
  actions.close();
  await assert.rejects(
    actions.callLocalCommand(12, "local_repo_unlink", {
      projectId,
      confirm_token: unlinkFirst.confirmation.confirm_token,
      reason,
    }),
  );
  assert.equal(repoCalls.length, 2);
});

test("Full access runs local Git changes without a card, and two-step tools still take a token", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws local repo full access "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const repoCalls = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, _cmd, input) => ({
      requiresApproval: false,
      inputHash: createHash("sha256")
        .update(JSON.stringify(input.input))
        .digest("hex"),
      effect: { command: input.command, input: input.input },
      group: "local_git",
      approval: "not-needed",
    }),
    human: async () => assert.fail("Full access shows no card"),
    repo: async (name, input) => {
      repoCalls.push([name, input]);
      return { name };
    },
  };
  const actions = new IssueActions(store, thread, run, access, () => {});
  const projectId = randomUUID();
  const switching = {
    projectId,
    issueKey: "APRV-1",
    branch: "aprv-1-fixture",
    changes: "leave",
  };
  assert.deepEqual(
    await actions.callLocalCommand(
      1,
      "local_repo_set_current_issue",
      switching,
    ),
    { name: "local.setCurrentIssue" },
  );
  assert.deepEqual(repoCalls, [["local.setCurrentIssue", switching]]);
  const push = {
    projectId,
    branch: "aprv-1-fixture",
    paths: ["README.md"],
    message: "Fixture commit",
  };
  const first = await actions
    .callLocalCommand(2, "local_repo_commit_and_push", push)
    .catch((error) => error);
  assert.equal(first.code, "confirmation_required");
  assert.equal(repoCalls.length, 1);
  assert.deepEqual(
    await actions.callLocalCommand(3, "local_repo_commit_and_push", {
      ...push,
      confirm_token: first.confirmation.confirm_token,
      reason: "The owner asked me to push the README fix.",
    }),
    { name: "local.commitAndPush" },
  );
  assert.equal(actions.cards().length, 0);
  assert.deepEqual(repoCalls.at(-1), ["local.commitAndPush", push]);
  actions.close();
});

test("Always allow in this thread lets a device plugin tool run without a card for the rest of the thread", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws plugin thread allow "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const tool = {
    pluginId: randomUUID(),
    pluginName: "crm",
    releaseId: randomUUID(),
    toolName: "add_note",
    resource: null,
    runOn: "device",
    inputSchema: { type: "object" },
  };
  const invoked = [];
  const access = {
    delegate: async () => "fixture",
    call: async () => ({ ok: true }),
    human: async () => assert.fail("A device plugin tool asks no server."),
    deviceTools: {
      preview: async (_tool, input) => ({
        requiresApproval: true,
        inputHash: createHash("sha256")
          .update(JSON.stringify(input))
          .digest("hex"),
        effect: { toolName: tool.toolName },
      }),
      invoke: async (_tool, input) => {
        invoked.push(input);
        return { content: [] };
      },
    },
  };
  const open = (thread) => {
    const run = store.newRun(thread, "fixture");
    let changed;
    const actions = new IssueActions(store, thread, run, access, () =>
      changed?.(),
    );
    const card = () =>
      new Promise((resolve) => {
        changed = () => resolve(actions.cards()[0]);
      });
    return { run, actions, card };
  };
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const raw = (body) => ({
    pluginId: tool.pluginId,
    toolName: tool.toolName,
    input: { body },
  });

  const first = open(thread);
  const shown = first.card();
  const call = first.actions.call(1, "plugin.callRunTool", raw("One"), tool);
  const card = await shown;
  assert.deepEqual(card.choices, ["allow", "thread", "deny"]);
  await first.actions.respond({
    requestId: card.requestId,
    runId: first.run.id,
    responseId: randomUUID(),
    result: { decision: "allow", scope: "thread" },
  });
  assert.deepEqual(await call, { content: [] });
  // The journal names the thread choice, so the server accepts the answer.
  const log = new RunLog();
  for (const event of store.events.page({
    threadId: thread.id,
    runId: first.run.id,
    afterSeq: 0,
    limit: 100,
  }).events)
    log.apply(event);
  const request = log.rows.find((row) => row.entry.kind === "request");
  assert.deepEqual(request.entry.request.scopes, ["thread"]);
  assert.deepEqual(
    [request.resolution.choiceId, request.resolution.scope],
    ["thread", "thread"],
  );
  first.actions.close();

  // A later run of the same thread calls the tool without a card.
  const later = open(thread);
  assert.deepEqual(
    await later.actions.call(1, "plugin.callRunTool", raw("Two"), tool),
    { content: [] },
  );
  assert.equal(later.actions.cards().length, 0);
  assert.deepEqual(invoked, [{ body: "One" }, { body: "Two" }]);
  later.actions.close();

  // Another thread still asks.
  const other = open({ ...thread, id: randomUUID() });
  const asked = other.card();
  void other.actions
    .call(1, "plugin.callRunTool", raw("Three"), tool)
    .catch(() => {});
  assert.deepEqual((await asked).choices, ["allow", "thread", "deny"]);
  other.actions.close();
});

test("Always allow in this thread lets a server plugin tool run after the server records the allow", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws server plugin thread allow "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const pluginId = randomUUID();
  const approvals = [];
  const ran = [];
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd, input) => {
      if (cmd === "agentRun.previewAction")
        return {
          requiresApproval: true,
          inputHash: "1".repeat(64),
          effect: { toolName: "add_note" },
          group: "plugin_tools",
        };
      ran.push(input.input.body);
      return { content: [] };
    },
    human: async (cmd, p) => {
      // The call also looks for input the plugin asks for (07 PB-09).
      if (cmd === "plugin.inputRequests") return { requests: [] };
      approvals.push(p);
      return { decision: p.decision };
    },
  };
  const open = (thread) => {
    const run = store.newRun(thread, "fixture");
    store.db
      .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
      .run(run.id);
    let changed;
    const actions = new IssueActions(store, thread, run, access, () =>
      changed?.(),
    );
    const card = () =>
      new Promise((resolve) => {
        changed = () => resolve(actions.cards()[0]);
      });
    return { run, actions, card };
  };
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const raw = (body) => ({ pluginId, toolName: "add_note", input: { body } });

  const first = open(thread);
  const shown = first.card();
  const call = first.actions.call(1, "plugin.callRunTool", raw("One"));
  const card = await shown;
  assert.deepEqual(card.choices, ["allow", "thread", "deny"]);
  await first.actions.respond({
    requestId: card.requestId,
    runId: first.run.id,
    responseId: randomUUID(),
    result: { decision: "allow", scope: "thread" },
  });
  await call;
  // The server records a plain allow. The thread scope stays on this device.
  assert.equal(approvals[0].decision, "allow");
  assert.equal(approvals[0].scope, undefined);
  first.actions.close();

  // A later run of the same thread asks the server to record the allow
  // without showing a card.
  const later = open(thread);
  await later.actions.call(1, "plugin.callRunTool", raw("Two"));
  assert.equal(later.actions.cards().length, 0);
  assert.equal(approvals.length, 2);
  assert.equal(approvals[1].runId, later.run.id);
  assert.deepEqual(ran, ["One", "Two"]);
  later.actions.close();

  // Another tool of the plugin still asks.
  const other = open(thread);
  const asked = other.card();
  void other.actions
    .call(1, "plugin.callRunTool", { ...raw("Three"), toolName: "delete" })
    .catch(() => {});
  assert.deepEqual((await asked).choices, ["allow", "thread", "deny"]);
  other.actions.close();
});

test("a device plugin tool's request for input shows as a card in the reply and its answer goes back to the tool (07 PB-09)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws plugin input "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const tool = {
    pluginId: randomUUID(),
    pluginName: "cad",
    releaseId: randomUUID(),
    toolName: "pick_file",
    resource: null,
    runOn: "device",
    inputSchema: { type: "object" },
  };
  const requestedSchema = {
    type: "object",
    properties: { name: { type: "string", title: "Name" } },
    required: ["name"],
  };
  const answers = [];
  const access = {
    delegate: async () => "fixture",
    call: async () => ({ ok: true }),
    human: async () => assert.fail("A device plugin tool asks no server."),
    deviceTools: {
      preview: async () => ({
        requiresApproval: false,
        inputHash: "1".repeat(64),
        effect: { toolName: tool.toolName },
      }),
      invoke: async (
        _tool,
        _input,
        _hash,
        _agent,
        _ctx,
        _signal,
        dispatch,
        askInput,
      ) =>
        dispatch(async () => {
          const ask = askInput({ pluginId: tool.pluginId, displayName: "CAD" });
          assert.equal(ask("files/read", {}), undefined);
          const answer = await ask("elicitation/create", {
            mode: "form",
            message: "Which part?",
            requestedSchema,
          });
          answers.push(answer);
          return { content: [] };
        }),
    },
  };
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const open = () => {
    const run = store.newRun(thread, "fixture");
    let changed;
    const actions = new IssueActions(store, thread, run, access, () =>
      changed?.(),
    );
    const card = () =>
      new Promise((resolve) => {
        changed = () => {
          const shown = actions.cards()[0];
          if (shown) resolve(shown);
        };
      });
    return { run, actions, card };
  };
  const call = (actions) =>
    actions.call(
      1,
      "plugin.callRunTool",
      { pluginId: tool.pluginId, toolName: tool.toolName, input: {} },
      tool,
    );

  const first = open();
  const shown = first.card();
  const running = call(first.actions);
  const card = await shown;
  assert.equal(card.kind, "elicitation");
  assert.deepEqual(card.choices, ["accept", "decline", "cancel"]);
  assert.equal(card.params.serverName, "CAD");
  assert.equal(card.params.pluginId, tool.pluginId);
  assert.equal(card.params.message, "Which part?");
  // An answer the form does not accept stays on the card.
  await assert.rejects(
    first.actions.respond({
      requestId: card.requestId,
      runId: first.run.id,
      responseId: randomUUID(),
      result: { action: "accept", content: { name: 3 }, _meta: null },
    }),
  );
  await first.actions.respond({
    requestId: card.requestId,
    runId: first.run.id,
    responseId: randomUUID(),
    result: { action: "accept", content: { name: "Bracket" }, _meta: null },
  });
  assert.deepEqual(await running, { content: [] });
  assert.deepEqual(answers, [
    { action: "accept", content: { name: "Bracket" } },
  ]);
  assert.equal(first.actions.cards().length, 0);
  // The reply keeps the request and the member's answer as an MCP input row.
  const log = new RunLog();
  for (const event of store.events.page({
    threadId: thread.id,
    runId: first.run.id,
    afterSeq: 0,
    limit: 100,
  }).events)
    log.apply(event);
  const row = log.rows.find(
    (r) => r.entry.kind === "request" && r.entry.request.kind === "mcp_input",
  );
  assert.ok(row, "The reply shows the plugin's request.");
  assert.ok(row.resolution, "The reply shows the member's answer.");
  first.actions.close();

  // Decline returns no content.
  const second = open();
  const declined = second.card();
  const declining = call(second.actions);
  await second.actions.respond({
    requestId: (await declined).requestId,
    runId: second.run.id,
    responseId: randomUUID(),
    result: { action: "decline", content: null, _meta: null },
  });
  await declining;
  assert.deepEqual(answers[1], { action: "decline" });
  second.actions.close();

  // When the run ends before the member answers, the tool gets cancel.
  const third = open();
  const unanswered = third.card();
  const canceled = call(third.actions).catch(() => {});
  await unanswered;
  third.actions.close();
  await canceled;
  assert.deepEqual(answers[2], { action: "cancel" });
});

test("a server plugin tool's request for input is relayed to a card while the call runs (07 PB-09)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws server plugin input "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const pluginId = randomUUID();
  const waiting = {
    requestId: randomUUID(),
    pluginId,
    displayName: "CAD",
    message: "Which part?",
    requestedSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  let pending = [waiting];
  let answered;
  const done = new Promise((resolve) => {
    answered = resolve;
  });
  const access = {
    delegate: async () => "fixture",
    call: async (_token, cmd) => {
      if (cmd === "agentRun.previewAction")
        return {
          requiresApproval: false,
          inputHash: "1".repeat(64),
          effect: { toolName: "pick_file" },
          group: "plugin_tools",
        };
      return { content: [{ type: "text", text: JSON.stringify(await done) }] };
    },
    human: async (cmd, p) => {
      if (cmd === "plugin.inputRequests") return { requests: pending };
      assert.equal(cmd, "plugin.answerInput");
      pending = [];
      answered(p);
      return { ok: true };
    },
  };
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  let changed;
  const actions = new IssueActions(store, thread, run, access, () =>
    changed?.(),
  );
  t.after(() => actions.close());
  const shown = new Promise((resolve) => {
    changed = () => {
      const card = actions.cards()[0];
      if (card) resolve(card);
    };
  });
  const running = actions.call(1, "plugin.callRunTool", {
    pluginId,
    toolName: "pick_file",
    input: {},
  });
  const card = await shown;
  assert.equal(card.kind, "elicitation");
  assert.equal(card.params.serverName, "CAD");
  await actions.respond({
    requestId: card.requestId,
    runId: run.id,
    responseId: randomUUID(),
    result: { action: "accept", content: { name: "Bracket" }, _meta: null },
  });
  const result = await running;
  assert.deepEqual(JSON.parse(result.content[0].text), {
    requestId: waiting.requestId,
    action: "accept",
    content: { name: "Bracket" },
  });
  assert.equal(actions.cards().length, 0);
});
