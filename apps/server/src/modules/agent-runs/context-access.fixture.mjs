import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@work-system/db/connection";
import { members, models, workspaces } from "@work-system/db/schema/account";
import { channelMembers, channels } from "@work-system/db/schema/conversations";
import { eq } from "drizzle-orm";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { signup } from "../../../test/directory-session.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { unavailableAnswerIds } from "./context-access.ts";

export async function fixture(t, peerRole = "member") {
  const dir = await mkdtemp(join(tmpdir(), "ws-context-access-"));
  const host = await openDatabase(join(dir, "db"));
  t.after(async () => {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { db } = host,
    workspaceId = randomUUID(),
    secret = randomBytes(32).toString("hex");
  await db.insert(workspaces).values({ id: workspaceId, name: "Access" });
  const owner = await signup(host, "Owner", workspaceId, secret);
  const member = await signup(host, "Member", workspaceId, secret);
  await db
    .update(members)
    .set({ role: peerRole })
    .where(eq(members.id, member.id));
  const { invoke, origin } = await listenToCommands(
    t,
    db,
    makeRegistry(),
    secret,
  );
  await db.insert(models).values({
    workspaceId,
    creatorId: owner.id,
    modelId: "fixture",
    alias: "Fixture",
    baseUrl: origin,
    secret: "",
    keyLast4: "",
  });
  async function channel(name, type = "workspace") {
    const id = randomUUID();
    await db
      .insert(channels)
      .values({ id, workspaceId, type, name, creatorId: owner.id });
    await db
      .insert(channelMembers)
      .values([owner, member].map((m) => ({ channelId: id, userId: m.id })));
    return id;
  }
  const call = (name, input) => invoke(owner, name, input);
  const post = (channelId, body, parentThreadId) =>
    call("thread.create", { channelId, body, parentThreadId });
  const share = (threadId, channelId, body) =>
    call("thread.share", { threadId, channelId, body });
  const as = (who, fn) =>
    db.transaction((tx) =>
      fn(
        context(tx, {
          workspaceId,
          memberId: who.id,
          role: who === owner ? "admin" : peerRole,
        }),
      ),
    );
  const denied = (ids, policy, who = owner) =>
    as(who, (ctx) => unavailableAnswerIds(ctx, ids, policy));
  const chain = async (type) => {
    const first = await channel("field-ops", type),
      middle = await channel("review-lab"),
      last = await channel("general");
    const start = await post(
      first,
      "Original objective: reach island customers.",
    );
    const decision = await post(
      first,
      "OPS-621: take the Thursday ferry.",
      start.id,
    );
    const review = await share(start.id, middle, "Review this proposal.");
    const evidence = await post(
      middle,
      "Deductible under L-04 is 7 euros.",
      review.id,
    );
    const destination = await share(review.id, last, "Prepare the briefing.");
    return {
      first,
      middle,
      last,
      start,
      decision,
      review,
      evidence,
      destination,
    };
  };
  return {
    db,
    owner,
    member,
    origin,
    async joinReader() {
      const reader = await signup(host, "Guest", workspaceId, secret);
      await db
        .update(members)
        .set({ role: "member" })
        .where(eq(members.id, reader.id));
      return reader;
    },
    invoke,
    call,
    as,
    channel,
    post,
    share,
    denied,
    chain,
  };
}

export async function cloud(f) {
  const { connection, agent } = await f.call("cloudAgent.create", {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  async function request(name, body, credential) {
    const res = await fetch(`${f.origin}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(credential && { authorization: `Bearer ${credential}` }),
      },
      body: JSON.stringify(body),
    });
    const value = await res.json();
    if (!res.ok)
      throw Object.assign(new Error(value.error.message), {
        code: value.error.code,
        status: res.status,
      });
    return value;
  }
  const { credential } = await request("cloudAgent.connect", {
    code: connection.code,
  });
  const run = (name, input) => request(name, input, credential);
  const ask = async (channelId, parentThreadId) => {
    const post = await f.invoke(f.member, "thread.create", {
      channelId,
      parentThreadId,
      body: `[@Dot](agent://${agent.id}) Check again.`,
    });
    const list = await run("cloudAgent.listMentions", {});
    return list.mentions.find((m) => m.threadId === post.id).requestId;
  };
  return {
    ask,
    read: (requestId) => run("cloudAgent.getMentionContext", { requestId }),
    reply: (requestId, body, parentThreadId) =>
      run("thread.replyToAgentMention", { requestId, body, parentThreadId }),
  };
}

export async function bind(f, channelId, anchor, existingRoot) {
  const root = existingRoot ?? randomUUID(),
    answerId = randomUUID();
  if (!existingRoot)
    await f.call("thread.syncPrivate", {
      id: root,
      kind: "thread",
      channelId,
      revision: 1,
      parentThreadId: anchor,
      body: "Local question",
    });
  const binding = {
    runId: randomUUID(),
    deviceKey: randomBytes(32).toString("hex"),
  };
  await f.call("agentRun.bind", {
    ...binding,
    threadId: root,
    answerId,
    harness: "codex",
    startedAt: new Date().toISOString(),
    deviceName: "Device",
  });
  const update = (updateSeq, fields = {}) =>
    f.call("agentRun.update", { ...binding, updateSeq, ...fields });
  return { root, answerId, binding, update };
}

export const allowed = async (f, anchor, cursor) =>
  (await f.call("agentRun.checkPreparedContext", { ...anchor, cursor }))
    .allowed;

export function journalRequest(run, anchor, accessId) {
  return {
    answerId: run.answerId,
    checkContextAccess: { runId: run.binding.runId, accessId, ...anchor },
  };
}
