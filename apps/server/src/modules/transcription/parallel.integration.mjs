import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { models, modelUsage } from "@work-system/db/schema/account";
import {
  channelMembers,
  threads,
  transcriptBatches,
  transcriptPosts,
} from "@work-system/db/schema/conversations";
import { composeTranscript } from "@work-system/protocol/transcription-organizer";
import { and, eq, inArray, sql } from "drizzle-orm";
import { context } from "../../context.ts";
import { callWorkspaceModel, checkModelRecovery } from "../account/model.ts";
import { withRecordingSlot } from "./admission.ts";
import { recordingServer } from "./recording-http.fixture.mjs";

async function until(condition, message) {
  const deadline = Date.now() + 5000;
  while (!(await condition())) {
    if (Date.now() > deadline) assert.fail(message);
    await delay(15);
  }
}

const answer = JSON.stringify({
  title: "Review",
  topics: [[0, "Review", [0]]],
  edits: [],
});

async function batch(text) {
  let prompt;
  const result = await composeTranscript(
    { turns: [{ speaker: "s1", startMs: 0, endMs: 700, text }] },
    async (value) => {
      prompt = value;
      return answer;
    },
  );
  return { prompt, result };
}

test("recording admission bounds the queue and releases slots after errors", async () => {
  const id = randomUUID();
  const start = [];
  const held = Promise.withResolvers();
  const jobs = Promise.allSettled(
    Array.from({ length: 30 }, (_, i) =>
      withRecordingSlot(id, async () => {
        start.push(i);
        await held.promise;
        if (i === 0) throw new Error("Provider failed");
      }),
    ),
  );
  try {
    assert.equal(start.length, 10);
    await assert.rejects(
      withRecordingSlot(id, async () => {}),
      { code: "model_busy" },
    );
    assert.equal(
      await withRecordingSlot(randomUUID(), async () => "other"),
      "other",
    );
  } finally {
    held.resolve();
  }
  assert.equal(
    (await jobs).filter((job) => job.status === "rejected").length,
    1,
  );
  assert.deepEqual(
    start,
    Array.from({ length: 30 }, (_, i) => i),
  );
});

test("HTTP recording dispatch shares one registered API without holding command connections", async (t) => {
  const { db, owner, member, workspace, device, beforeNextCommand } =
    await recordingServer(t);
  const requests = [];
  let hold = false;
  const provider = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer synthetic-test-key");
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models")
      return res.end(
        JSON.stringify({
          data: [
            { id: "test-editor" },
            { id: "alternate" },
            { id: "embedding" },
          ],
        }),
      );
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const prompt = body.messages[0].content;
    const respond = (status = 200) => {
      if (res.writableEnded) return;
      if (status === 429) res.setHeader("retry-after", "60");
      res.writeHead(status).end(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: answer },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 6, completion_tokens: 4 },
        }),
      );
    };
    if (prompt === "Reply with OK." || prompt === "Issue title")
      return respond();
    requests.push({ model: body.model, prompt, respond });
    if (!hold) respond();
  });
  t.after(async () => {
    hold = false;
    provider.closeAllConnections();
    await new Promise((done) => provider.close(done));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const actor = {
    workspaceId: workspace.id,
    memberId: member.id,
    role: "owner",
  };
  const model = await owner("aiModel.create", {
    scope: "workspace",
    method: "api_key",
    provider: "compatible",
    apiKey: "synthetic-test-key",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    models: [
      { modelId: "test-editor", alias: "Editor" },
      { modelId: "alternate", alias: "Other" },
      { modelId: "embedding", alias: "Index" },
    ],
  });
  const recorder = device();
  const email = "recorder@example.test";
  const invite = await owner("invitation.create", { email, role: "member" });
  const identity = await recorder("invitation.accept", {
    token: new URL(invite.link).pathname.split("/").at(-1),
    name: "Recorder",
    password: randomUUID(),
  });
  const who = { workspaceId: workspace.id, memberId: identity.member.id };
  const { id: channelId } = await owner("channel.create", { name: "Reviews" });
  await recorder("channel.join", { channelId });
  async function create() {
    const { workspace: choice } = await recorder("transcription.models", {
      ...who,
      channelId,
    });
    const rootId = randomUUID();
    await recorder("transcription.create", {
      ...who,
      rootId,
      channelId,
      source: "room",
      durationMs: 10000,
      isPrivate: true,
      model: {
        scope: "workspace",
        allowPrivate: true,
        selectionKey: choice.selectionKey,
        ...(choice.costNotice && { confirmedCost: true }),
      },
    });
    return rootId;
  }
  const { prompt, result: organized } = await batch("I will review the draft.");
  const send = (rootId, value = prompt, signal) =>
    recorder(
      "transcription.organize",
      { ...who, rootId, batch: value },
      signal,
    );
  const inflight = (rootId) =>
    db
      .select()
      .from(transcriptBatches)
      .where(eq(transcriptBatches.rootId, rootId));
  const charges = (ids) =>
    db.select().from(modelUsage).where(inArray(modelUsage.targetId, ids));
  const issue = () =>
    db.transaction((tx) =>
      callWorkspaceModel(context(tx, actor), {
        purpose: "issue_title",
        prompt: "Issue title",
        id: model.id,
      }),
    );
  const update = (change) =>
    db.update(models).set(change).where(eq(models.id, model.id));
  const registration = async () =>
    (await db.select().from(models).where(eq(models.id, model.id)))[0];

  await t.test(
    "ten held calls, a duplicate, queued consent withdrawal and live chat",
    async () => {
      const roots = await Promise.all(Array.from({ length: 11 }, create));
      const first = roots.slice(0, 10);
      const queued = roots[10];
      hold = true;
      const results = Promise.allSettled(first.map((id) => send(id)));
      try {
        await until(
          () => requests.length === 10,
          "ten requests must reach the provider before any reply",
        );
        assert.ok(
          requests.every(
            (r) => r.model === "test-editor" && r.prompt === prompt,
          ),
        );
        const waiting = Promise.allSettled([send(first[0]), send(queued)]);
        await until(
          async () => (await inflight(queued)).length,
          "queued recording was not admitted",
        );
        await assert.rejects(
          send(first[0], (await batch("I will review another draft.")).prompt),
          { code: "model_busy" },
        );
        await db
          .update(transcriptPosts)
          .set({ allowPrivate: false })
          .where(eq(transcriptPosts.rootId, queued));
        const chat = await recorder("thread.create", {
          channelId,
          body: "Still here.",
        });
        assert.ok(chat.id);
        assert.equal(await issue(), answer);
        await until(async () => {
          const open = await db.execute(
            sql`select pid from pg_stat_activity where datname = current_database() and state = 'idle in transaction'`,
          );
          return open.length === 0;
        }, "database transactions held during inference");
        assert.equal(requests.length, 10);
        hold = false;
        for (const request of requests) request.respond();
        const [duplicate, revoked] = await waiting;
        assert.deepEqual(duplicate, {
          status: "fulfilled",
          value: { text: answer },
        });
        assert.equal(revoked.reason?.code, "forbidden");
        for (const outcome of await results)
          assert.deepEqual(outcome, {
            status: "fulfilled",
            value: { text: answer },
          });
        assert.deepEqual(await send(first[0]), { text: answer });
        assert.equal(requests.length, 10);
        const rows = await charges(roots);
        assert.equal(rows.length, 10);
        assert.deepEqual(new Set(rows.map((r) => r.targetId)), new Set(first));
        assert.ok(
          rows.every(
            (r) =>
              r.memberId === who.memberId &&
              r.inputTokens === 6 &&
              r.outputTokens === 4,
          ),
        );
        assert.deepEqual(await inflight(queued), []);
        t.diagnostic(
          "10 held provider requests, 0 idle transactions, 10 distinct usage rows",
        );
      } finally {
        if (hold) {
          hold = false;
          for (const request of requests) request.respond();
        }
        await results;
      }
    },
  );

  await t.test(
    "disconnecting the eleventh HTTP request cancels admission without a charge",
    async () => {
      const roots = await Promise.all(Array.from({ length: 11 }, create));
      const count = requests.length;
      const queued = roots[10];
      hold = true;
      const running = Promise.allSettled(
        roots.slice(0, 10).map((id) => send(id)),
      );
      try {
        await until(
          () => requests.length === count + 10,
          "all slots must be held",
        );
        const disconnected = new AbortController();
        let serverSignal;
        beforeNextCommand("transcription.organize", (request) => {
          serverSignal = request.signal;
        });
        const cancelled = assert.rejects(
          send(queued, prompt, disconnected.signal),
          { name: "AbortError" },
        );
        await until(
          async () => (await inflight(queued)).some((r) => r.startTurn === -1),
          "request did not join the queue",
        );
        disconnected.abort();
        await cancelled;
        await until(
          () => serverSignal?.aborted,
          "server did not see the HTTP disconnect",
        );
        await until(
          async () => (await inflight(queued)).length === 0,
          "disconnect did not remove the queued claim before admission",
        );
      } finally {
        hold = false;
        for (const request of requests.slice(count)) request.respond();
        await running;
      }
      assert.deepEqual(
        {
          calls: requests.length - count - 10,
          charges: (await charges([queued])).length,
          receipts: (await inflight(queued)).length,
        },
        { calls: 0, charges: 0, receipts: 0 },
      );
      assert.equal(
        (await running).filter((r) => r.status === "fulfilled").length,
        10,
      );
    },
  );

  await t.test(
    "a disconnect after dispatch retains the paid receipt",
    async () => {
      const id = await create();
      const count = requests.length;
      const controller = new AbortController();
      hold = true;
      const lost = assert.rejects(send(id, prompt, controller.signal), {
        name: "AbortError",
      });
      try {
        await until(
          () => requests.length === count + 1,
          "provider not reached",
        );
        controller.abort();
        await lost;
      } finally {
        hold = false;
        requests[count]?.respond();
      }
      assert.deepEqual(await send(id), { text: answer });
      assert.equal(requests.length, count + 1);
      assert.equal((await charges([id])).length, 1);
    },
  );

  await t.test(
    "a private pending root binds only its recorder's confirmed nondefault choice",
    async () => {
      const count = requests.length;
      const rootId = randomUUID();
      const stop = {
        ...who,
        rootId,
        channelId,
        source: "room",
        isPrivate: true,
        durationMs: 1500,
        model: null,
      };
      const post = (model) =>
        recorder("transcription.create", { ...stop, model });
      await post(null);
      const { workspace, workspaceChoices } = await recorder(
        "transcription.models",
        { ...who, channelId },
      );
      assert.deepEqual(workspaceChoices[0], workspace);
      assert.equal(workspaceChoices[1].name, "Other");
      assert.equal(workspaceChoices[1].costNotice, "unpriced");
      const selected = {
        scope: "workspace",
        selectionKey: workspaceChoices[1].selectionKey,
      };
      const accepted = { ...selected, allowPrivate: true, confirmedCost: true };
      await assert.rejects(post({ ...selected, confirmedCost: true }), {
        code: "confirmation_required",
      });
      await assert.rejects(post({ ...selected, allowPrivate: true }), {
        code: "confirmation_required",
      });
      await assert.rejects(post({ ...accepted, selectionKey: "wrong" }), {
        code: "model_unavailable",
      });
      await assert.rejects(
        owner("transcription.create", {
          ...stop,
          memberId: member.id,
          model: accepted,
        }),
        { code: "conflict" },
      );
      const other = await recorder("channel.create", { name: "Second room" });
      await assert.rejects(
        recorder("transcription.create", {
          ...stop,
          channelId: other.id,
          model: accepted,
        }),
        { code: "conflict" },
      );
      assert.equal((await post(null)).status, "selecting");
      const chosen = { rootId, status: "receiving" };
      assert.deepEqual(await Promise.all([post(accepted), post(accepted)]), [
        chosen,
        chosen,
      ]);
      assert.deepEqual(await post(null), chosen);
      await assert.rejects(
        post({ ...accepted, selectionKey: workspace.selectionKey }),
        { code: "model_unavailable" },
      );
      assert.equal(requests.length, count);
      assert.deepEqual(await charges([rootId]), []);
      assert.deepEqual(await send(rootId), { text: answer });
      assert.equal(requests.length, count + 1);
      assert.equal(requests[count].model, "alternate");
      assert.equal((await charges([rootId]))[0].modelId, "alternate");
    },
  );

  async function held(change, error) {
    const rootId = await create();
    const count = requests.length;
    hold = true;
    const done = assert.rejects(send(rootId), error);
    try {
      await until(() => requests.length > count, "provider not reached");
      await change(rootId);
    } finally {
      hold = false;
      requests[count]?.respond();
    }
    await done;
    assert.equal((await charges([rootId])).length, 1);
    assert.deepEqual(await inflight(rootId), []);
    return rootId;
  }

  await t.test(
    "late loss of channel access or consent and superseded attempts withhold receipts but preserve billing",
    async () => {
      const membership = and(
        eq(channelMembers.userId, who.memberId),
        eq(channelMembers.channelId, channelId),
      );
      try {
        await held(() => db.delete(channelMembers).where(membership), {
          code: "forbidden",
        });
      } finally {
        await db
          .insert(channelMembers)
          .values({ userId: who.memberId, channelId })
          .onConflictDoNothing();
      }
      await held(
        (id) =>
          db
            .update(transcriptPosts)
            .set({ allowPrivate: false })
            .where(eq(transcriptPosts.rootId, id)),
        { code: "forbidden" },
      );
      await held(
        (id) =>
          db
            .update(threads)
            .set({ isPrivate: false })
            .where(eq(threads.id, id)),
        { code: "not_found" },
      );
      await held(
        (id) =>
          db
            .update(transcriptPosts)
            .set({ revision: 1 })
            .where(eq(transcriptPosts.rootId, id)),
        { code: "conflict" },
      );
      await held(
        async (rootId) => {
          await recorder("transcription.advance", {
            ...who,
            rootId,
            status: "failed",
            reason: "model",
          });
          await recorder("transcription.retry", { rootId });
        },
        { code: "conflict" },
      );
    },
  );

  await t.test(
    "an expired call cannot release or remove a newer claim",
    async () => {
      const rootId = await create();
      const count = requests.length;
      hold = true;
      const original = Promise.allSettled([send(rootId)]);
      let replacement;
      try {
        await until(
          () => requests.length === count + 1,
          "first call did not start",
        );
        await db
          .update(transcriptBatches)
          .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(eq(transcriptBatches.rootId, rootId));
        replacement = Promise.allSettled([send(rootId)]);
        await until(
          () => requests.length === count + 2,
          "abandoned claim was not recovered",
        );
        requests[count].respond();
        assert.equal((await original)[0].reason?.code, "conflict");
        assert.equal((await inflight(rootId)).length, 1);
      } finally {
        hold = false;
        for (const request of requests.slice(count)) request.respond();
      }
      assert.deepEqual((await replacement)[0], {
        status: "fulfilled",
        value: { text: answer },
      });
      assert.deepEqual(await send(rootId), { text: answer });
      assert.equal(requests.length, count + 2);
      assert.equal((await charges([rootId])).length, 2);
    },
  );

  const choose = (modelId) =>
    owner("aiModel.setWorkspaceDefault", { aiModelId: model.id, modelId });
  await t.test(
    "a pinned text choice may differ from the general default on the same connection",
    async () => {
      await choose("embedding");
      try {
        const rootId = await create();
        assert.deepEqual(await send(rootId), { text: answer });
        assert.equal(requests.at(-1).model, "test-editor");
        assert.equal((await charges([rootId]))[0].modelId, "test-editor");
      } finally {
        await choose("test-editor");
      }
    },
  );

  await t.test(
    "a changed default cannot redirect or release a pending recording",
    async () => {
      try {
        await held(() => choose("alternate"), {
          code: "default_model_changed",
        });
      } finally {
        await choose("test-editor");
      }
    },
  );

  await t.test(
    "a concurrent 429 preserves an authorized 200 and its receipt across recovery",
    async () => {
      const [a, b] = await Promise.all([create(), create()]);
      const count = requests.length;
      hold = true;
      const first = Promise.allSettled([send(a)]);
      let second;
      try {
        await until(
          () => requests.length === count + 1,
          "first request did not start",
        );
        second = Promise.allSettled([send(b)]);
        await until(
          () => requests.length === count + 2,
          "second request did not overlap",
        );
        requests[count].respond(429);
        assert.equal((await first)[0].reason?.code, "model_unavailable");
      } finally {
        hold = false;
        for (const request of requests.slice(count)) request.respond();
      }
      const [result] = await second;
      const { attentionReason, resumesAt } = await registration();
      assert.equal(attentionReason, "usage_limit");
      const before = (await inflight(b)).length;
      const [replay] = await Promise.allSettled([send(b)]);
      await checkModelRecovery(db, new Date(resumesAt.getTime() + 1));
      assert.deepEqual(await send(b), { text: answer });
      const accepted = { status: "fulfilled", value: { text: answer } };
      assert.deepEqual(
        {
          firstReply: result.reason?.code ?? result,
          replay: replay.reason?.code ?? replay,
          receiptsDuringCooldown: before,
          calls: requests.length - count,
          charges: (await charges([b])).length,
        },
        {
          firstReply: accepted,
          replay: accepted,
          receiptsDuringCooldown: 1,
          calls: 2,
          charges: 1,
        },
      );
      const published = await recorder("transcription.complete", {
        ...who,
        rootId: b,
        result: organized,
      });
      assert.equal(published.status, "ready");
      assert.deepEqual(await inflight(b), []);
      const original = await recorder("transcription.get", { rootId: b });
      assert.equal(original.turns[0].text, "I will review the draft.");
      assert.equal((await charges([b])).length, 1);
      assert.equal(requests.length, count + 2);
    },
  );

  const backup = await owner("aiModel.create", {
    scope: "workspace",
    method: "api_key",
    provider: "compatible",
    apiKey: "synthetic-test-key",
    baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
    models: [{ modelId: "alternate", alias: "Second registration" }],
  });

  await t.test(
    "a cooldown with a fallback preserves a paid result and never redirects pending work",
    async (subtest) => {
      await owner("aiModel.setWorkspaceFallbackOrder", {
        order: [{ aiModelId: backup.id, modelId: "alternate" }],
      });
      subtest.after(() =>
        owner("aiModel.setWorkspaceFallbackOrder", { order: [] }),
      );
      const ids = await Promise.all([create(), create(), create(), create()]);
      const count = requests.length;
      hold = true;
      const limited = assert.rejects(send(ids[0]), {
        code: "model_unavailable",
      });
      await until(
        () => requests.length === count + 1,
        "first provider call not reached",
      );
      const other = Promise.allSettled([send(ids[1]), send(ids[2])]);
      try {
        await until(
          () => requests.length === count + 3,
          "overlapping calls not reached",
        );
        requests[count].respond(429);
        await limited;
      } finally {
        hold = false;
        requests[count + 1]?.respond();
        requests[count + 2]?.respond(503);
      }
      const answers = await other;
      const winner = answers.findIndex((r) => r.status === "fulfilled");
      assert.ok(winner >= 0);
      assert.equal(answers[1 - winner].reason.code, "model_unavailable");
      assert.deepEqual(await send(ids[winner + 1]), { text: answer });
      const row = await registration();
      assert.equal(row.attentionReason, "usage_limit");
      assert.ok(row.resumesAt > new Date());
      const { workspace } = await recorder("transcription.models", {
        ...who,
        channelId,
      });
      assert.equal(workspace.name, "Second registration");
      await assert.rejects(send(ids[3]), { code: "default_model_changed" });
      assert.equal(requests.length, count + 3);
      await assert.rejects(issue(), { code: "model_limit_reached" });
      assert.ok(
        requests.slice(count).every((item) => item.model === "test-editor"),
      );
      assert.equal((await charges(ids)).length, 1);
      await checkModelRecovery(db, new Date(row.resumesAt.getTime() + 1));
      assert.deepEqual(await send(ids[3]), { text: answer });
    },
  );

  await t.test(
    "local model registrations retain exclusive provider calls",
    async () => {
      await update({ method: "local_llm" });
      try {
        const ids = await Promise.all([create(), create()]);
        const count = requests.length;
        hold = true;
        const results = Promise.allSettled(ids.map((id) => send(id)));
        try {
          await until(
            () => requests.length === count + 1,
            "local model not called",
          );
          await until(
            async () =>
              (await db.execute(sql`select 1 from pg_locks where not granted`))
                .length,
            "second local call did not wait for the model lock",
          );
          assert.equal(requests.length, count + 1);
        } finally {
          hold = false;
          for (const request of requests.slice(count)) request.respond();
        }
        for (const result of await results)
          assert.equal(result.status, "fulfilled");
        assert.equal(requests.length, count + 2);
      } finally {
        await update({ method: "api_key" });
      }
    },
  );

  async function usedTokens() {
    const usage = await db
      .select()
      .from(modelUsage)
      .where(eq(modelUsage.aiModelId, model.id));
    return usage.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0);
  }
  const resetLimit = () =>
    update({ monthlyLimit: null, attentionReason: null, resumesAt: null });

  await t.test(
    "a newly applied cap counts a paid call and blocks only fresh work",
    async () => {
      const [paid, queued] = await Promise.all([create(), create()]);
      const count = requests.length;
      hold = true;
      const done = Promise.allSettled([send(paid)]);
      try {
        await until(() => requests.length > count, "provider not reached");
        await update({ monthlyLimit: (await usedTokens()) + 1 });
        requests[count].respond();
        hold = false;
        assert.deepEqual((await done)[0], {
          status: "fulfilled",
          value: { text: answer },
        });
        assert.equal((await registration()).attentionReason, "monthly_limit");
        assert.deepEqual(await send(paid), { text: answer });
        await owner("aiModel.setWorkspaceDefault", {
          aiModelId: backup.id,
          modelId: "alternate",
        });
        try {
          await assert.rejects(send(paid), { code: "default_model_changed" });
        } finally {
          await choose("test-editor");
        }
        assert.deepEqual(await send(paid), { text: answer });
        await assert.rejects(send(queued), { code: "default_model_changed" });
        assert.equal(requests.length, count + 1);
        assert.equal((await charges([paid, queued])).length, 1);
      } finally {
        hold = false;
        requests[count]?.respond();
        await done;
        await resetLimit();
      }
    },
  );

  await t.test(
    "reaching the cap cannot bypass a default registration switch before delivery",
    async () => {
      const switchToBackup = () =>
        owner("aiModel.setWorkspaceDefault", {
          aiModelId: backup.id,
          modelId: "alternate",
        });
      const id = await create();
      const count = requests.length;
      await update({ monthlyLimit: (await usedTokens()) + 1 });
      hold = true;
      const done = Promise.allSettled([send(id)]);
      try {
        await until(() => requests.length > count, "capped call not attempted");
        await db.transaction(async (tx) => {
          await tx
            .select()
            .from(transcriptPosts)
            .where(eq(transcriptPosts.rootId, id))
            .for("update");
          requests[count].respond();
          await until(
            async () => (await charges([id])).length === 1,
            "usage not committed",
          );
          assert.equal((await registration()).attentionReason, "monthly_limit");
          await switchToBackup();
        });
        assert.equal((await done)[0].reason?.code, "default_model_changed");
        assert.deepEqual(await inflight(id), []);
        assert.equal(requests.length, count + 1);
      } finally {
        hold = false;
        requests[count]?.respond();
        await done;
        await choose("test-editor");
        await resetLimit();
      }
    },
  );

  await t.test(
    "a capped registration remains serialized across recordings and other workspace calls",
    async () => {
      const ids = await Promise.all([create(), create()]);
      const count = requests.length;
      const total = await usedTokens();
      await update({ monthlyLimit: total + 1 });
      hold = true;
      const first = send(ids[0]);
      await until(
        () => requests.length > count,
        "capped registration not called",
      );
      const blocked = Promise.allSettled([send(ids[1]), issue()]);
      try {
        await until(
          async () => (await inflight(ids[1])).length,
          "second recording not queued",
        );
        assert.equal(requests.length, count + 1);
      } finally {
        hold = false;
        requests[count].respond();
      }
      assert.deepEqual(await first, { text: answer });
      for (const result of await blocked)
        assert.equal(result.status, "rejected");
      assert.equal((await registration()).attentionReason, "monthly_limit");
      assert.equal(requests.length, count + 1);
      assert.equal((await charges(ids)).length, 1);
      assert.deepEqual(await send(ids[0]), { text: answer });
    },
  );
});
