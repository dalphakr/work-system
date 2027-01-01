import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { events, models, modelUsage } from "@work-system/db/schema/account";
import {
  channelMembers,
  threads,
  transcriptBatches,
  transcriptPersonalGrants,
  transcriptPosts,
} from "@work-system/db/schema/conversations";
import { composeTranscript } from "@work-system/protocol/transcription-organizer";
import { and, eq, sql } from "drizzle-orm";
import { interruptMissingDevices } from "./interrupted.ts";
import { checkPersonal, personalModel } from "./model.fixture.mjs";

import { recordingServer } from "./recording-http.fixture.mjs";

const conflict = { code: "conflict" };
const expiredChoice = "The recording expired before a model was selected.";
test("Stop creates a durable processing post independently of the model picker", async (t) => {
  const {
    db,
    owner: run,
    workspace,
    member,
    login,
    device,
    restart,
  } = await recordingServer(t);
  const who = { workspaceId: workspace.id, memberId: member.id };
  const [channel] = await run("channel.list", { joinedOnly: true });
  const channelId = channel.id;
  const receipt = () => ({
    ...who,
    channelId,
    rootId: randomUUID(),
    source: "room",
    durationMs: 1200,
    recordedAt: new Date().toISOString(),
    isPrivate: true,
    model: null,
  });
  const stop = receipt();
  const { rootId } = stop;
  const scoped = { ...who, rootId };
  const create = (input) => run("transcription.create", input);
  const get = async (id) => (await run("thread.get", { threadId: id })).thread;
  const row = async (id) =>
    (
      await db
        .select()
        .from(transcriptPosts)
        .where(eq(transcriptPosts.rootId, id))
    )[0];
  const postEvents = async (id = rootId) =>
    (await db.select().from(events)).filter((e) => e.payload.threadId === id);
  const age = (id, changes = {}) =>
    db
      .update(transcriptPosts)
      .set({ progressAt: sql`now() - interval '45 days'`, ...changes })
      .where(eq(transcriptPosts.rootId, id));
  const turns = [
    {
      speaker: "s1",
      startMs: 20,
      endMs: 900,
      text: "I will review the draft.",
    },
  ];
  let batch;
  const result = await composeTranscript({ turns }, async (value) => {
    batch = value;
    return JSON.stringify({
      title: "Review",
      topics: [[0, "Review", [0]]],
      edits: [],
    });
  });

  await t.test(
    "a Stop survives 45 days and a restart before setup has any model",
    async () => {
      assert.equal((await db.select().from(models)).length, 0);
      await assert.rejects(
        run("invitation.create", { email: "someone@example.test" }),
        { code: "workspace_model_required" },
      );
      assert.deepEqual(
        await run("transcription.check", { ...who, channelId }),
        { allowed: true },
      );
      assert.deepEqual(
        await run("transcription.models", { ...who, channelId }),
        { personal: [] },
      );
      await assert.rejects(create({ ...stop, model: undefined }), {
        code: "invalid_input",
      });
      const expected = { rootId, status: "selecting" };
      assert.deepEqual(await Promise.all([create(stop), create(stop)]), [
        expected,
        expected,
      ]);
      const saved = await row(rootId);
      for (const field of [
        "modelScope",
        "aiModelId",
        "modelId",
        "selectionKey",
        "personalPending",
      ])
        assert.equal(saved[field], null, field);
      assert.equal(saved.allowPrivate, false);
      assert.equal(saved.confirmedCost, false);
      assert.equal(
        (await postEvents()).filter((e) => e.type === "thread.created").length,
        1,
      );
      const first = await get(rootId);
      assert.equal(first.isPrivate, true);
      assert.equal(first.transcription.canManage, true);
      assert.equal(first.transcription.status, "selecting");
      assert.equal(first.replyCount, 0);
      assert.doesNotMatch(
        JSON.stringify(first),
        /modelScope|aiModelId|selectionKey|stopPermit/,
      );
      await age(rootId);
      const opened = (await row(rootId)).progressAt;
      assert.equal(await interruptMissingDevices(db), 0);
      await restart();
      assert.deepEqual(await create(stop), expected);
      assert.equal((await row(rootId)).progressAt, opened);
      assert.equal((await get(rootId)).transcription.status, "selecting");
      const list = await run("thread.listInChannel", { channelId });
      assert.equal(
        list.threads.find((post) => post.id === rootId).transcription.status,
        "selecting",
      );
      await assert.rejects(
        create({ ...stop, model: { scope: "workspace", allowPrivate: true } }),
        { code: "model_unavailable" },
      );
    },
  );

  const model = await personalModel(db, workspace.id, member.id);
  const choose = { ...stop, model };
  await t.test(
    "selection gates every processing command even after a model becomes available",
    async () => {
      const { aiModelId, modelId } = model;
      const grant = { ...scoped, aiModelId, modelId, callId: randomUUID() };
      for (const [command, input] of [
        ["advance", { ...scoped, status: "separating" }],
        ["advance", { ...scoped, status: "organizing" }],
        ["advance", { ...scoped, status: "failed", reason: "interrupted" }],
        ["retry", { rootId }],
        ["complete", { ...scoped, result }],
        ["personal", grant],
        ["personalUsage", { ...grant, inputTokens: 1, outputTokens: 1 }],
        ["organize", { ...scoped, batch }],
      ])
        await assert.rejects(run("transcription." + command, input), conflict);
      assert.equal((await row(rootId)).status, "selecting");
      for (const table of [
        modelUsage,
        transcriptPersonalGrants,
        transcriptBatches,
      ])
        assert.deepEqual(await db.select().from(table), []);
      assert.equal(
        (await postEvents()).filter((e) => e.type === "thread.updated").length,
        0,
      );
    },
  );
  await t.test(
    "a choice checks the original recording and current access before binding once",
    async () => {
      for (const change of [
        { durationMs: 1201 },
        { isPrivate: false },
        { source: "file" },
        { incomplete: true },
        { recordedAt: new Date(Date.parse(stop.recordedAt) + 1).toISOString() },
      ])
        await assert.rejects(create({ ...choose, ...change }), conflict);
      const signedOut = device();
      await signedOut("auth.signIn", login);
      await signedOut("auth.signOut");
      await assert.rejects(signedOut("transcription.create", choose), {
        code: "unauthenticated",
      });
      const membership = and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.userId, member.id),
      );
      await db.delete(channelMembers).where(membership);
      try {
        await assert.rejects(create(choose), { code: "forbidden" });
      } finally {
        await db
          .insert(channelMembers)
          .values({ channelId, userId: member.id });
      }
      assert.equal((await row(rootId)).status, "selecting");
      const expected = { rootId, status: "receiving" };
      assert.deepEqual(await Promise.all([create(choose), create(choose)]), [
        expected,
        expected,
      ]);
      assert.deepEqual(await create(stop), expected);
      const saved = await row(rootId);
      assert.equal(saved.aiModelId, model.aiModelId);
      assert.equal(saved.personalCalls, 0);
      assert.equal(
        (await postEvents()).filter((e) => e.type === "thread.updated").length,
        1,
      );
      const other = await personalModel(db, workspace.id, member.id);
      await assert.rejects(create({ ...stop, model: other }), conflict);
      await checkPersonal(run, scoped, model);
      await run("transcription.complete", { ...scoped, result });
      assert.deepEqual(await create(stop), { rootId, status: "ready" });
      assert.deepEqual(await create(choose), { rootId, status: "ready" });
      const original = await run("transcription.get", { rootId });
      assert.equal(original.turns[0].text, turns[0].text);
      assert.equal(
        (await db.select().from(threads).where(eq(threads.rootId, rootId)))
          .length,
        3,
      );
    },
  );
  await t.test(
    "only one of two competing choices can bind the same Stop",
    async () => {
      const item = receipt();
      await create(item);
      const picks = [model, await personalModel(db, workspace.id, member.id)];
      const results = await Promise.allSettled(
        picks.map((pick) => create({ ...item, model: pick })),
      );
      const winners = results.filter((r) => r.status === "fulfilled");
      assert.equal(winners.length, 1);
      const winner = results.findIndex((r) => r.status === "fulfilled");
      assert.equal(results[1 - winner].reason.code, "conflict");
      assert.equal((await row(item.rootId)).aiModelId, picks[winner].aiModelId);
      assert.equal((await create(item)).status, "receiving");
    },
  );

  await t.test(
    "a paired choice requires the exact Mac stop even between server restarts",
    async () => {
      const phone = device();
      await phone("auth.signIn", login);
      const item = { ...receipt(), source: "mac" };
      const key = { ...who, rootId: item.rootId };
      const hostId = randomUUID();
      const permit = async () => {
        await run("transcription.host", { ...who, hostId, name: "Test Mac" });
        await phone("transcription.request", {
          ...key,
          hostId,
          channelId,
          isPrivate: true,
        });
        await run("transcription.sync", { ...key, action: "accept" });
        await phone("transcription.sync", { ...key, action: "stop" });
        return (await run("transcription.sync", key)).stopPermit;
      };
      const stopPermit = await permit();
      await restart();
      const reissued = await permit();
      assert.notEqual(reissued, stopPermit);
      const initial = { ...item, stopPermit: reissued };
      assert.equal((await create(initial)).status, "selecting");
      assert.equal(
        (await run("transcription.sync", { ...key, action: "posted" })).phase,
        "posted",
      );
      assert.equal(
        (await phone("transcription.sync", key)).stopPermit,
        undefined,
      );
      const saved = await row(item.rootId);
      assert.ok(saved.stopPermitHash);
      assert.ok(!JSON.stringify(saved).includes(reissued));
      await restart();
      const selected = { ...initial, model };
      await assert.rejects(phone("transcription.create", selected), {
        code: "forbidden",
      });
      await assert.rejects(create({ ...selected, stopPermit }), {
        code: "forbidden",
      });
      await assert.rejects(create({ ...selected, stopPermit: undefined }), {
        code: "forbidden",
      });
      await assert.rejects(create({ ...selected, durationMs: 1201 }), conflict);
      assert.equal((await create(initial)).status, "selecting");
      assert.equal((await create(selected)).status, "receiving");
      assert.equal((await create(initial)).status, "receiving");
      await assert.rejects(create({ ...selected, stopPermit }), {
        code: "forbidden",
      });
    },
  );

  await t.test(
    "a delayed Stop cannot reset a choice that arrived first",
    async () => {
      const item = receipt();
      await create({ ...item, model });
      await run("transcription.advance", {
        ...who,
        rootId: item.rootId,
        status: "organizing",
      });
      assert.equal((await create(item)).status, "organizing");
      assert.equal((await row(item.rootId)).aiModelId, model.aiModelId);
    },
  );
  await t.test(
    "a legacy timeout reopens only for the same unbound recording and a permitted choice",
    async () => {
      const item = { ...receipt(), incomplete: true, source: "call" };
      const { rootId } = item;
      await create(item);
      await age(rootId, { status: "failed", error: expiredChoice });
      const saved = await row(rootId);
      await restart();
      const view = (await get(rootId)).transcription;
      assert.equal(view.status, "selecting");
      assert.equal(view.canManage, true);
      assert.equal(view.incomplete, true);
      assert.equal(view.error, undefined);
      const list = await run("thread.listInChannel", { channelId });
      assert.deepEqual(
        list.threads.find((post) => post.id === rootId).transcription,
        view,
      );
      assert.deepEqual(await create(item), { rootId, status: "selecting" });
      await assert.rejects(run("transcription.retry", { rootId }), conflict);
      await assert.rejects(
        run("transcription.advance", { ...who, rootId, status: "organizing" }),
        conflict,
      );
      for (const change of [
        { incomplete: false },
        { durationMs: item.durationMs + 1 },
        { recordedAt: undefined },
        { source: "room" },
        { isPrivate: false },
      ])
        await assert.rejects(create({ ...item, model, ...change }), conflict);
      await assert.rejects(create({ ...item, model: { scope: "workspace" } }), {
        code: "confirmation_required",
      });
      await assert.rejects(
        create({ ...item, model: { ...model, aiModelId: randomUUID() } }),
        { code: "model_unavailable" },
      );
      assert.deepEqual(await row(rootId), saved);
      assert.equal((await postEvents(rootId)).length, 1);
      const selected = { ...item, model };
      const expected = { rootId, status: "receiving" };
      assert.deepEqual(
        await Promise.all([create(selected), create(selected)]),
        [expected, expected],
      );
      assert.deepEqual(await create(item), expected);
      const accepted = await row(rootId);
      assert.equal(accepted.error, null);
      assert.equal(accepted.aiModelId, model.aiModelId);
      assert.equal(accepted.recordedAt, saved.recordedAt);
      assert.equal(accepted.incomplete, true);
      assert.equal(accepted.attempt, 0);
      assert.equal(accepted.personalCalls, 0);
      assert.equal(await interruptMissingDevices(db), 0);
      assert.deepEqual(
        (await postEvents(rootId)).map((event) => event.type),
        ["thread.created", "thread.updated"],
      );
      await checkPersonal(run, { ...who, rootId }, model);
      await run("transcription.complete", { ...who, rootId, result });
      assert.equal((await create(item)).status, "ready");
      const original = await run("transcription.get", { rootId });
      assert.equal(original.turns[0].text, turns[0].text);
    },
  );
  await t.test(
    "the watchdog interrupts only active work and leaves failures paused until explicit retry",
    async () => {
      const pending = receipt();
      const active = { ...receipt(), model };
      const unrelated = receipt();
      const bound = { ...receipt(), model };
      for (const item of [pending, active, unrelated, bound])
        await create(item);
      await age(pending.rootId);
      await age(active.rootId);
      await age(unrelated.rootId, { status: "failed", error: "Discarded." });
      await age(bound.rootId, { status: "failed", error: expiredChoice });
      assert.equal(await interruptMissingDevices(db), 1);
      const paused = await row(active.rootId);
      assert.equal(paused.status, "failed");
      assert.match(paused.error, /disconnected/);
      await restart();
      assert.equal((await create(pending)).status, "selecting");
      assert.equal((await create(active)).status, "failed");
      assert.deepEqual(await row(active.rootId), paused);
      assert.equal((await create(unrelated)).status, "failed");
      assert.equal(
        (await get(unrelated.rootId)).transcription.canManage,
        false,
      );
      await assert.rejects(create({ ...unrelated, model }), conflict);
      assert.equal((await create({ ...bound, model: null })).status, "failed");
      assert.equal(
        (await get(bound.rootId)).transcription.error,
        expiredChoice,
      );
      const other = await personalModel(db, workspace.id, member.id);
      await assert.rejects(create({ ...bound, model: other }), conflict);
      await run("transcription.retry", { rootId: active.rootId });
      const resumed = await row(active.rootId);
      assert.equal(resumed.status, "receiving");
      assert.equal(resumed.attempt, paused.attempt + 1);
      assert.equal(resumed.aiModelId, paused.aiModelId);
      assert.equal(resumed.personalCalls, 0);
      assert.equal(await interruptMissingDevices(db), 0);
    },
  );
});
