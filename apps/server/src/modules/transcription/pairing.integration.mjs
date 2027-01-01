import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import {
  members,
  session,
  user,
  workspaces,
} from "@work-system/db/schema/account";
import {
  channelMembers,
  transcriptPosts,
} from "@work-system/db/schema/conversations";
import { eq, sql } from "drizzle-orm";
import { makeRegistry } from "../../commands.ts";
import { context } from "../../context.ts";
import { requests } from "../account/request.ts";
import { interruptMissingDevices } from "./interrupted.ts";
import { personalModel } from "./model.fixture.mjs";

test("a recorder controls a single meeting across two signed-in devices", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "meeting-pair-"));
  const dbHandle = await openDatabase(dir);
  const { db } = dbHandle;
  t.after(async () => {
    await dbHandle.close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspaceId = randomUUID(),
    memberId = randomUUID(),
    hostId = randomUUID(),
    rootId = randomUUID();
  const who = { workspaceId, memberId };
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: "Weekly conversations" });
  const registry = makeRegistry();
  const secret = randomUUID();
  let stopPermit = "";
  const actor = { ...who, role: "owner" };
  async function device(person) {
    const sessionId = randomUUID();
    await db.insert(session).values({
      id: sessionId,
      userId: person.memberId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 600000),
    });
    return {
      sessionId,
      run: (name, input = {}) =>
        requests.run({ sessionId, secret }, () =>
          db.transaction((tx) =>
            registry.commands.get(name).run(input, context(tx, person)),
          ),
        ),
    };
  }
  async function add(person) {
    await db.insert(user).values({
      id: person.memberId,
      email: person.memberId + "@example.test",
      name: "Colleague",
    });
    await db
      .insert(members)
      .values({ id: person.memberId, workspaceId, role: person.role });
  }
  await add(actor);
  const model = await personalModel(db, workspaceId, memberId);
  const laptop = await device(actor),
    phone = await device(actor),
    other = await device(actor);
  const friend = { workspaceId, memberId: randomUUID(), role: "member" };
  await add(friend);
  const peer = await device(friend);
  const { id: channelId } = await phone.run("channel.create", {
    name: "planning",
  });
  const host = { ...who, hostId, name: "My Mac" };
  const start = { ...who, channelId, hostId, rootId, isPrivate: true };
  const key = { ...who, rootId };
  const poll = (device, action, extra = {}) =>
    device.run("transcription.sync", { ...key, action, ...extra });
  const missing = { code: "unavailable" };
  const denied = { code: "forbidden" };
  await t.test(
    "the host confirms each request and only those two logins see captions",
    async () => {
      assert.deepEqual(await phone.run("transcription.available", who), {});
      assert.deepEqual(await laptop.run("transcription.host", host), {});
      assert.deepEqual(await phone.run("transcription.available", who), {
        hostId,
        macName: host.name,
      });
      assert.deepEqual(
        await peer.run("transcription.available", {
          workspaceId,
          memberId: friend.memberId,
        }),
        {},
      );
      await assert.rejects(peer.run("transcription.request", start), denied);
      await assert.rejects(laptop.run("transcription.request", start), missing);
      await phone.run("transcription.request", start);
      await phone.run("transcription.request", start);
      assert.equal(
        (await laptop.run("transcription.host", host)).request.channelId,
        channelId,
      );
      await assert.rejects(poll(other), missing);
      await assert.rejects(poll(phone, "accept"), denied);
      assert.equal((await poll(phone)).phase, "requesting");
      assert.equal(
        (await poll(laptop, "accept", { isPrivate: false })).isPrivate,
        true,
      );
      const captions = [
        {
          id: "first",
          speaker: "s1",
          startMs: 300,
          endMs: 760,
          text: "A tentative date?",
        },
      ];
      await assert.rejects(poll(phone, undefined, { captions }), denied);
      await assert.rejects(poll(laptop, undefined, { pcm: "not allowed" }), {
        code: "invalid_input",
      });
      await poll(laptop, undefined, { captions, elapsedMs: 800 });
      assert.deepEqual((await poll(phone)).captions, captions);
      assert.equal(
        (await poll(phone, undefined, { since: 1 })).captions,
        undefined,
      );
      assert.equal((await poll(phone, "pause")).phase, "paused");
      assert.equal((await poll(laptop, "resume")).phase, "recording");
      await Promise.all([poll(phone, "stop"), poll(laptop, "stop")]);
      assert.equal((await poll(phone)).phase, "stopping");
      await assert.rejects(poll(laptop, "posted"), { code: "conflict" });
      stopPermit = (await poll(laptop, "stop")).stopPermit;
      assert.ok(stopPermit);
      assert.equal((await poll(phone)).stopPermit, undefined);
      await assert.rejects(poll(phone, "discard"), { code: "conflict" });
      assert.deepEqual(await db.select().from(transcriptPosts), []);
    },
  );
  await t.test(
    "one receipt survives an interruption and can be retried only by its recorder",
    async () => {
      const input = {
        ...key,
        channelId,
        source: "mac",
        model,
        stopPermit,
        durationMs: 1200,
        isPrivate: true,
      };
      await assert.rejects(phone.run("transcription.create", input), denied);
      const stop = () => laptop.run("transcription.create", input);
      await Promise.all([stop(), stop()]);
      assert.equal((await db.select().from(transcriptPosts)).length, 1);
      assert.equal((await poll(laptop, "posted")).phase, "posted");
      assert.equal((await poll(phone)).captions, undefined);
      await assert.rejects(stopWithOtherAudience(), denied);
      function stopWithOtherAudience() {
        return laptop.run("transcription.create", {
          ...input,
          isPrivate: false,
        });
      }
      await phone.run("transcription.advance", {
        ...key,
        status: "separating",
      });
      assert.equal(await interruptMissingDevices(db), 0);
      await db
        .update(transcriptPosts)
        .set({ progressAt: sql`now() - interval '10 minutes'` })
        .where(eq(transcriptPosts.rootId, rootId));
      await interruptMissingDevices(db);
      const [post] = await db.select().from(transcriptPosts);
      assert.equal(post.status, "failed");
      await assert.rejects(peer.run("transcription.retry", { rootId }), {
        code: "not_found",
      });
      await phone.run("transcription.retry", { rootId });
      assert.equal((await stop()).status, "receiving");
    },
  );
  await t.test(
    "an old signed Stop can reopen only the receipt accepted from the same Mac",
    async (t) => {
      const create = (input) => laptop.run("transcription.create", input);
      const issue = async () => {
        const id = randomUUID();
        const scope = { ...who, rootId: id };
        await laptop.run("transcription.host", host);
        await phone.run("transcription.request", { ...start, rootId: id });
        await laptop.run("transcription.sync", { ...scope, action: "accept" });
        const { stopPermit } = await laptop.run("transcription.sync", {
          ...scope,
          action: "stop",
        });
        return {
          ...scope,
          channelId,
          source: "mac",
          durationMs: 1200,
          isPrivate: true,
          model: null,
          stopPermit,
        };
      };
      const day = 86_400_000;
      let time = Date.now() - 45 * day;
      const clock = t.mock.method(Date, "now", () => time);
      const pending = await issue();
      await create(pending);
      time += day;
      const legacy = await issue();
      await create(legacy);
      const match = eq(transcriptPosts.rootId, legacy.rootId);
      await db
        .update(transcriptPosts)
        .set({
          status: "failed",
          error: "The recording expired before a model was selected.",
          progressAt: sql`now() - interval '43 days'`,
        })
        .where(match);
      time += day;
      const unclaimed = await issue();
      clock.mock.restore();
      await assert.rejects(create(unclaimed), denied);
      await assert.rejects(create({ ...unclaimed, model }), denied);
      assert.deepEqual(
        await db
          .select()
          .from(transcriptPosts)
          .where(eq(transcriptPosts.rootId, unclaimed.rootId)),
        [],
      );
      for (const item of [pending, legacy]) {
        const choice = { ...item, model };
        assert.equal((await create(item)).status, "selecting");
        await assert.rejects(phone.run("transcription.create", choice), denied);
        await assert.rejects(create({ ...choice, isPrivate: false }), denied);
        await assert.rejects(create({ ...choice, durationMs: 1201 }), denied);
        await assert.rejects(
          create({ ...choice, stopPermit: item.stopPermit + "x" }),
          denied,
        );
        assert.equal((await create(choice)).status, "receiving");
        assert.equal((await create(item)).status, "receiving");
      }
      await db
        .update(transcriptPosts)
        .set({ stopPermitHash: null })
        .where(match);
      await assert.rejects(create({ ...legacy, model }), denied);
    },
  );
  await t.test(
    "a linked recording needs a fresh controller and an acknowledged discard",
    async () => {
      const id = randomUUID();
      const sync = (d, action) =>
        d.run("transcription.sync", { ...who, rootId: id, action });
      await laptop.run("transcription.host", host);
      await phone.run("transcription.request", { ...start, rootId: id });
      await sync(laptop, "accept");
      await sync(phone, "pause");
      assert.equal((await sync(phone, "resume")).phase, "paused");
      assert.equal((await sync(laptop)).resumeRequested, true);
      assert.equal((await sync(laptop, "resume")).phase, "recording");
      const now = Date.now;
      try {
        const later = now() + 16_000;
        Date.now = () => later;
        assert.equal((await sync(laptop)).phase, "paused");
      } finally {
        Date.now = now;
      }
      assert.equal((await sync(phone, "discard")).phase, "discarding");
      assert.equal((await sync(laptop, "stop")).phase, "discarding");
      assert.equal((await sync(laptop, "discarded")).phase, "discarded");
      assert.equal((await sync(phone)).phase, "discarded");
    },
  );
  await t.test(
    "only the recording Mac can report consent pending on a private remote stop",
    async () => {
      const request = async (isPrivate) => {
        const id = randomUUID();
        await laptop.run("transcription.host", host);
        await phone.run("transcription.request", {
          ...start,
          rootId: id,
          isPrivate,
        });
        const sync = (d, input = {}) =>
          d.run("transcription.sync", { ...who, rootId: id, ...input });
        await sync(laptop, { action: "accept" });
        return { id, sync };
      };
      const waiting = { awaitingMacConsent: true };
      const { id, sync } = await request(false);
      assert.equal((await sync(laptop, waiting)).awaitingMacConsent, undefined);
      await sync(phone, { action: "pause", isPrivate: true });
      assert.equal(
        (await sync(laptop, { action: "resume", ...waiting }))
          .awaitingMacConsent,
        undefined,
      );
      await sync(phone, { action: "stop" });
      assert.equal((await sync(phone)).awaitingMacConsent, undefined);
      const state = await sync(laptop, { action: "stop" });
      assert.ok(state.stopPermit);
      assert.equal((await sync(laptop, waiting)).awaitingMacConsent, true);
      assert.equal((await sync(phone)).awaitingMacConsent, true);
      assert.equal((await sync(phone)).stopPermit, undefined);
      for (const awaitingMacConsent of [true, false])
        await assert.rejects(sync(phone, { awaitingMacConsent }), denied);
      await assert.rejects(sync(other), missing);
      await assert.rejects(sync(phone, { action: "discarded" }), denied);
      assert.equal(
        (await sync(phone, { action: "resume" })).awaitingMacConsent,
        true,
      );
      const input = {
        ...who,
        rootId: id,
        channelId,
        source: "mac",
        stopPermit: state.stopPermit,
        isPrivate: true,
        durationMs: 1200,
        model,
      };
      await assert.rejects(phone.run("transcription.create", input), denied);
      await assert.rejects(
        laptop.run("transcription.create", {
          ...input,
          model: { scope: "workspace" },
        }),
        { code: "confirmation_required" },
      );
      await sync(laptop, { awaitingMacConsent: false });
      assert.equal((await sync(phone)).awaitingMacConsent, undefined);
      await laptop.run("transcription.create", input);
      assert.equal((await sync(laptop, waiting)).awaitingMacConsent, undefined);
      assert.equal(
        (await sync(laptop, { action: "posted", ...waiting })).phase,
        "posted",
      );
      assert.equal((await sync(phone)).awaitingMacConsent, undefined);

      const cancelled = await request(true);
      await cancelled.sync(phone, { action: "stop" });
      const pending = await cancelled.sync(laptop, waiting);
      assert.equal(pending.awaitingMacConsent, true);
      await cancelled.sync(laptop, { action: "discarded" });
      const final = await cancelled.sync(phone);
      assert.equal(final.phase, "discarded");
      assert.equal(final.awaitingMacConsent, undefined);
      await assert.rejects(
        laptop.run("transcription.create", {
          ...input,
          rootId: cancelled.id,
          stopPermit: pending.stopPermit,
        }),
        denied,
      );

      for (const privateStop of [false, true]) {
        const next = await request(privateStop);
        await next.sync(privateStop ? laptop : phone, { action: "stop" });
        assert.equal(
          (await next.sync(laptop, waiting)).awaitingMacConsent,
          undefined,
        );
        const permit = await next.sync(laptop);
        await laptop.run("transcription.create", {
          ...input,
          rootId: next.id,
          isPrivate: privateStop,
          stopPermit: permit.stopPermit,
        });
        await next.sync(laptop, { action: "posted" });
      }
    },
  );
  await t.test(
    "a public Stop while the Mac is down cannot publish interrupted audio on recovery",
    async () => {
      const id = randomUUID();
      const sync = (d, input) =>
        d.run("transcription.sync", { ...who, rootId: id, ...input });
      await laptop.run("transcription.host", host);
      await phone.run("transcription.request", {
        ...start,
        rootId: id,
        isPrivate: false,
      });
      await sync(laptop, { action: "accept" });
      const before = (await db.select().from(transcriptPosts)).length;
      await sync(phone, { action: "stop" });
      const recovered = {
        action: "pause",
        recovering: true,
        isPrivate: true,
        cannotResume: true,
      };
      await assert.rejects(sync(phone, recovered), denied);
      await assert.rejects(sync(laptop, { action: "pause", isPrivate: true }), {
        code: "conflict",
      });
      await assert.rejects(sync(laptop, recovered), missing);
      await assert.rejects(sync(phone, {}), missing);
      assert.equal((await db.select().from(transcriptPosts)).length, before);
      const fresh = randomUUID();
      const receipt = await laptop.run("transcription.create", {
        ...who,
        rootId: fresh,
        source: "call",
        model,
        isPrivate: true,
        incomplete: true,
        durationMs: 9500,
        channelId,
      });
      assert.equal(receipt.rootId, fresh);
    },
  );
  await t.test(
    "a revoked controller cannot leave an open link or read more captions",
    async () => {
      const id = randomUUID();
      await phone.run("transcription.request", { ...start, rootId: id });
      await laptop.run("transcription.sync", {
        ...who,
        rootId: id,
        action: "accept",
      });
      await db.delete(session).where(eq(session.id, phone.sessionId));
      await assert.rejects(
        laptop.run("transcription.sync", { ...who, rootId: id }),
        missing,
      );
      await db
        .delete(channelMembers)
        .where(eq(channelMembers.channelId, channelId));
      await assert.rejects(
        laptop.run("transcription.check", { ...who, channelId }),
        denied,
      );
    },
  );
});
