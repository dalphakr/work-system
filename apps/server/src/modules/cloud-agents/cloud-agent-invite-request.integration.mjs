import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openDatabase } from "@work-system/db/connection";
import {
  invitations,
  members,
  models,
  workspaces,
} from "@work-system/db/schema/account";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { cliScript } from "./cli.ts";

const run = promisify(execFile);

// P-277 / 04 9-17 / 완료 조건 56.1: a Cloud Agent asks to invite a member by
// email and role through a thread approval card. Admin or Owner allows Member
// invites, only Owner allows Admin invites, Deny creates nothing, and retrying
// leaves one invitation.
test("04 9-17 / P-277: a Cloud Agent's workspace invitation request enforces invite roles and idempotency", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws cloud agent invite "));
  const host = await openDatabase(join(dir, "database"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Cloud" });
  const owner = await signup(host, "Owner", workspaceId, secret),
    admin = await signup(host, "Admin", workspaceId, secret),
    member = await signup(host, "Member", workspaceId, secret),
    deactivated = await signup(host, "Former", workspaceId, secret);
  await db
    .update(members)
    .set({ role: "owner" })
    .where(eq(members.id, owner.id));
  await db
    .update(members)
    .set({ role: "admin" })
    .where(eq(members.id, admin.id));
  await db
    .update(members)
    .set({ role: "member" })
    .where(eq(members.id, member.id));
  await db
    .update(members)
    .set({ role: "member", active: false })
    .where(eq(members.id, deactivated.id));
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const general = randomUUID();
  await db.insert(channels).values({
    id: general,
    name: "general",
    creatorId: owner.id,
    type: "workspace",
    workspaceId,
  });
  await db.insert(channelMembers).values([
    { channelId: general, userId: owner.id },
    { channelId: general, userId: admin.id },
    { channelId: general, userId: member.id },
  ]);

  const registry = makeRegistry();
  const { invoke, origin } = await listenToCommands(t, db, registry, secret);
  const cli = join(dir, "work-system");
  await writeFile(cli, cliScript, { mode: 0o755 });
  const agentHome = join(dir, "agent home");
  async function agent(args, stdin = "") {
    const child = run("python3", [cli, ...args], {
      env: { PATH: process.env.PATH, HOME: agentHome },
    });
    child.child.stdin.end(stdin);
    try {
      return JSON.parse((await child).stdout);
    } catch (error) {
      if (!error.stderr) throw error;
      throw Object.assign(new Error(error.stderr), {
        code: JSON.parse(error.stderr).error.code,
      });
    }
  }
  const created = await invoke(member, "cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const dot = created.agent.id;
  await agent(["connect", origin, created.connection.code]);
  const { credential } = JSON.parse(
    await readFile(join(agentHome, ".work-system", "agent.json"), "utf8"),
  );
  const asAgent = (name, input) =>
    fetch(origin + "/api/commands/" + name, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + credential,
      },
      body: JSON.stringify(input),
    });

  async function askInvite(extraArgs, text) {
    await invoke(member, "thread.create", {
      channelId: general,
      body: "[@Dot](agent://" + dot + ") " + text,
    });
    const { mentions } = await agent(["mentions"]);
    assert.equal(mentions.length, 1);
    const id = randomUUID();
    const args = [
      "request-invite",
      mentions[0].requestId,
      ...extraArgs,
      "--reason",
      "Requested in #general.",
      "--id",
      id,
    ];
    const result = await agent(args, "Inviting a member needs approval.");
    assert.equal(result.status, "pending");
    assert.deepEqual((await agent(["mentions"])).mentions, []);
    return { id, args, result };
  }
  const view = async (actor, id) =>
    (await invoke(actor, "cloudAgent.getRequest", { threadId: id })).request;
  const answer = (actor, id, decision) =>
    invoke(actor, "cloudAgent.respondToRequest", { id, decision });
  const invitesFor = (email) =>
    db
      .select()
      .from(invitations)
      .where(
        and(
          eq(invitations.workspaceId, workspaceId),
          eq(invitations.email, email),
        ),
      );

  // 1. Member invite: default role when omitted, Deny creates no invitation.
  const deniedInvite = await askInvite(
    ["Denied.Person@Example.Test"],
    "invite denied person",
  );
  // Retrying the same CLI id posts no duplicate card.
  assert.deepEqual(
    await agent(deniedInvite.args, "Inviting a member needs approval."),
    deniedInvite.result,
  );
  let card = await view(member, deniedInvite.id);
  assert.equal(card.kind, "invitation.create");
  assert.equal(card.title, "Invite denied.person@example.test?");
  assert.equal(card.group, "Members");
  assert.deepEqual(card.invitation, {
    email: "denied.person@example.test",
    role: "member",
  });
  assert.equal(card.canDecide, false);
  assert.equal(card.waitingFor, "Waiting for a workspace owner or admin.");
  await assert.rejects(answer(member, deniedInvite.id, "allow"), {
    code: "forbidden",
  });
  const agentReply = await asAgent("cloudAgent.respondToRequest", {
    id: deniedInvite.id,
    decision: "allow",
  });
  assert.ok(!agentReply.ok, String(agentReply.status));
  assert.equal((await view(admin, deniedInvite.id)).canDecide, true);
  assert.equal((await answer(admin, deniedInvite.id, "deny")).status, "denied");
  assert.deepEqual(await invitesFor("denied.person@example.test"), []);

  // 2. Member invite allowed by Admin creates one invitation; retries keep one.
  const memberInvite = await askInvite(
    ["new.member@example.test", "member"],
    "invite new member",
  );
  const allowedMember = await answer(admin, memberInvite.id, "allow");
  assert.equal(allowedMember.status, "allowed");
  assert.equal(allowedMember.failure, null);
  assert.equal(allowedMember.respondedBy, "Admin");
  const createdMemberInvites = await invitesFor("new.member@example.test");
  assert.equal(createdMemberInvites.length, 1);
  assert.equal(createdMemberInvites[0].role, "member");
  assert.equal(createdMemberInvites[0].status, "pending");
  assert.equal(createdMemberInvites[0].creatorId, admin.id);
  assert.equal(createdMemberInvites[0].requestId, memberInvite.id);
  // Resending Allow and resending CLI request keep the exact same single invite.
  assert.equal(
    (await answer(admin, memberInvite.id, "allow")).status,
    "allowed",
  );
  assert.equal((await agent(memberInvite.args, "retry")).status, "allowed");
  const afterMemberRetry = await invitesFor("new.member@example.test");
  assert.equal(afterMemberRetry.length, 1);
  assert.equal(afterMemberRetry[0].id, createdMemberInvites[0].id);

  // 3. Admin invite: Admin cannot approve, Owner approves, retry keeps one.
  const adminInvite = await askInvite(
    ["new.admin@example.test", "admin"],
    "invite new admin",
  );
  card = await view(admin, adminInvite.id);
  assert.equal(card.title, "Invite new.admin@example.test?");
  assert.deepEqual(card.invitation, {
    email: "new.admin@example.test",
    role: "admin",
  });
  assert.equal(card.canDecide, false);
  assert.equal(card.waitingFor, "Waiting for the workspace owner.");
  await assert.rejects(answer(admin, adminInvite.id, "allow"), {
    code: "forbidden",
  });
  assert.equal((await view(owner, adminInvite.id)).canDecide, true);
  const allowedAdmin = await answer(owner, adminInvite.id, "allow");
  assert.equal(allowedAdmin.status, "allowed");
  assert.equal(allowedAdmin.failure, null);
  assert.equal(allowedAdmin.respondedBy, "Owner");
  const createdAdminInvites = await invitesFor("new.admin@example.test");
  assert.equal(createdAdminInvites.length, 1);
  assert.equal(createdAdminInvites[0].role, "admin");
  assert.equal(createdAdminInvites[0].status, "pending");
  assert.equal(createdAdminInvites[0].creatorId, owner.id);
  // Resending Allow and CLI request leaves one admin invite.
  assert.equal(
    (await answer(owner, adminInvite.id, "allow")).status,
    "allowed",
  );
  assert.equal((await agent(adminInvite.args, "retry")).status, "allowed");
  const afterAdminRetry = await invitesFor("new.admin@example.test");
  assert.equal(afterAdminRetry.length, 1);
  assert.equal(afterAdminRetry[0].id, createdAdminInvites[0].id);
  // The invitation list shows both invites to Owner.
  const { invites } = await invoke(owner, "invitation.list", {});
  assert.ok(
    invites.some(
      (i) => i.email === "new.member@example.test" && i.role === "member",
    ),
  );
  assert.ok(
    invites.some(
      (i) => i.email === "new.admin@example.test" && i.role === "admin",
    ),
  );

  // 4. Existing active or deactivated member emails are refused at request time
  // and leave the mention waiting for an answer.
  await invoke(member, "thread.create", {
    channelId: general,
    body: "[@Dot](agent://" + dot + ") invite existing",
  });
  const existingMention = (await agent(["mentions"])).mentions[0];
  await assert.rejects(
    agent(
      [
        "request-invite",
        existingMention.requestId,
        "member@example.test",
        "member",
        "--reason",
        "x",
      ],
      "y",
    ),
    { code: "already_a_member" },
  );
  await assert.rejects(
    agent(
      [
        "request-invite",
        existingMention.requestId,
        "former@example.test",
        "member",
        "--reason",
        "x",
      ],
      "y",
    ),
    { code: "member_deactivated" },
  );
  await agent(
    ["reply", existingMention.requestId],
    "They already belong to the workspace.",
  );

  // 5. Execution-time re-check: Admin cannot replace a pending Admin invite
  // created after the Member invite card was posted.
  const replaceBlocked = await askInvite(
    ["new.admin@example.test", "member"],
    "invite as member instead",
  );
  const failedReplace = await answer(admin, replaceBlocked.id, "allow");
  assert.equal(failedReplace.status, "allowed");
  assert.equal(
    failedReplace.failure,
    "Couldn't invite new.admin@example.test. Only the owner may replace an admin invitation.",
  );
  const stillAdmin = await invitesFor("new.admin@example.test");
  assert.equal(stillAdmin.length, 1);
  assert.equal(stillAdmin[0].role, "admin");
  assert.equal(stillAdmin[0].status, "pending");

  // 6. Disconnecting the Agent cancels its waiting invitation requests.
  const waiting = await askInvite(
    ["waiting@example.test", "member"],
    "invite waiting",
  );
  await invoke(member, "cloudAgent.disconnect", { id: dot });
  assert.equal((await view(owner, waiting.id)).status, "canceled");
  assert.equal((await view(owner, waiting.id)).canDecide, false);
});
