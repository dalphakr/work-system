import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { transcriptionClient } from "../src/transcription-client.ts";
import { transcriptionCommands as commands } from "../src/transcriptions.ts";

const room = { channelId: "review", source: "room", isPrivate: true };
const workspace = {
  scope: "workspace",
  selectionKey: "chosen",
  allowPrivate: true,
  confirmedCost: true,
};
const publicWorkspace = {
  scope: "workspace",
  selectionKey: "chosen",
  confirmedCost: true,
};
const personal = {
  scope: "personal",
  aiModelId: crypto.randomUUID(),
  modelId: "fixture",
  confirmedCost: true,
};
const samples = Int16Array.from(
  { length: 16_000 },
  (_, i) => Math.sin(i / 4) * 5000,
);
const plan = JSON.stringify({
  title: "Release",
  topics: [[0, "Release", [0]]],
  edits: [],
});
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await setImmediate();
  }
  assert.fail("Expected client transition did not finish.");
}

function recorder(t, platform = "mac") {
  const saved = new Map();
  const writes = [];
  const prompts = [];
  const posts = [];
  const events = [];
  const page = new EventTarget();
  let captureId;
  const state = {
    final: 0,
    stops: 0,
    prepares: 0,
    reads: 0,
    personal: [],
    phase: "requesting",
    pairedPrivate: true,
    pairedId: crypto.randomUUID(),
    async create({ model }) {
      return model ? "receiving" : "selecting";
    },
  };
  const host = {
    async devices() {
      return { microphones: [], apps: [], permission: "granted" };
    },
    async prepareSpeech() {
      state.prepares++;
      return true;
    },
    async recognize({ final }) {
      if (final) {
        state.final++;
        await state.speechGate;
      }
      return [{ startMs: 0, endMs: 800, text: "Keep the current release." }];
    },
    async start({ id }) {
      captureId = id;
    },
    async stop() {
      state.stops++;
      await state.stopGate;
    },
    async vault({ op, id, meta, track, startMs, pcm }) {
      if (op === "list")
        return { rows: [...saved.values()].map((r) => JSON.stringify(r.meta)) };
      if (op === "forget") saved.delete(id);
      else if (op === "save" || op === "append") {
        const next = JSON.parse(meta);
        if (state.beforeSave) await state.beforeSave(next);
        const chunks = saved.get(id)?.chunks ?? [];
        if (op === "append") chunks.push({ track, startMs, pcm });
        writes.push(next);
        saved.set(id, { meta: next, chunks });
      } else if (op === "read") {
        state.reads++;
        return {
          chunks: saved.get(id).chunks.filter((x) => x.track === track),
        };
      } else assert.fail(op);
      return {};
    },
  };
  Object.defineProperty(globalThis, "window", {
    value: page,
    configurable: true,
  });
  Object.defineProperty(globalThis, "workSystemTranscription", {
    value: host,
    configurable: true,
  });
  const options = {
    workspaceId: "workspace",
    memberId: "member",
    registrationId: "recorder",
    platform,
    async personalModel(input) {
      state.personal.push(input);
      return { text: plan };
    },
    async command(def, raw) {
      assert.equal("expires" in raw, false);
      if (def !== commands.create) assert.equal("incomplete" in raw, false);
      const input = def.input.parse(raw);
      events.push([def, input]);
      const { rootId } = input;
      if (def === commands.check) return { allowed: true };
      if (def === commands.create)
        return def.output.parse({ rootId, status: await state.create(input) });
      if (def === commands.models) {
        const recommended = { name: "First", selectionKey: "default" };
        return def.output.parse({
          workspace: recommended,
          workspaceChoices: [
            recommended,
            { name: "Second", selectionKey: "chosen", costNotice: "premium" },
          ],
          personal: [{ name: "Mine", ...personal, costNotice: "unpriced" }],
        });
      }
      if (def === commands.advance) return { rootId, status: input.status };
      if (def === commands.organize) return { text: plan };
      if (def === commands.complete) return { rootId, status: "ready" };
      if (def === commands.host)
        return {
          request: {
            id: state.pairedId,
            channelId: room.channelId,
            channelName: "Review",
            isPrivate: state.pairedPrivate,
          },
        };
      if (def === commands.sync) {
        if (input.action === "accept") state.phase = "recording";
        if (input.action === "stop") state.phase = "stopping";
        if (input.action === "posted") state.phase = "posted";
        return {
          phase: state.phase,
          revision: 0,
          elapsedMs: 0,
          isPrivate: state.pairedPrivate,
          ...(state.phase === "stopping" && { stopPermit: "frozen" }),
        };
      }
      assert.fail(def.name);
    },
  };
  function open() {
    const client = transcriptionClient(options);
    client.subscribeSelection((choice) => prompts.push(choice));
    client.subscribePosted((rootId) => posts.push(rootId));
    return client;
  }
  const f = {
    state,
    saved,
    writes,
    prompts,
    posts,
    client: open(),
    sent: (command) =>
      events.filter(([def]) => def === command).map(([, input]) => input),
    send(track = "mic") {
      page.dispatchEvent(
        new CustomEvent("work-system-transcription", {
          detail: {
            id: captureId,
            type: "audio",
            track,
            startMs: 0,
            pcm: Buffer.from(samples.buffer).toString("base64"),
          },
        }),
      );
    },
    async start(input = room) {
      await f.client.start(input);
      f.send();
      await setImmediate();
      return f.client.snapshot().rootId;
    },
    restart() {
      f.client.dispose();
      f.client = open();
    },
    assertWaiting() {
      for (const command of [
        commands.advance,
        commands.organize,
        commands.complete,
        commands.retry,
      ])
        assert.deepEqual(f.sent(command), []);
      assert.equal(state.personal.length, 0);
      assert.equal(state.final, 0);
      assert.equal(state.reads, 0);
    },
  };
  t.after(() => {
    f.client.dispose();
    Reflect.deleteProperty(globalThis, "workSystemTranscription");
    Reflect.deleteProperty(globalThis, "window");
  });
  return f;
}

test("Stop opens selection synchronously, queues an immediate choice and releases capture before a slow receipt", async (t) => {
  const f = recorder(t);
  const { client, state, prompts, writes } = f;
  const id = await f.start({ ...room, isPrivate: false, model: personal });
  await client.setPrivate(true);
  assert.equal(f.saved.get(id).meta.model, undefined);
  assert.equal(f.saved.get(id).meta.modelSelectionVersion, 1);
  assert.equal(f.sent(commands.models).length, 0);
  const stop = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  const approval = Promise.withResolvers();
  state.stopGate = stop.promise;
  state.create = ({ model }) => (model ? approval.promise : receipt.promise);
  const chosen = { ...workspace };
  let submitted;
  client.subscribeSelection(({ rootId }) => {
    submitted = client.organize(rootId, chosen);
    chosen.selectionKey = "changed-after-click";
  });
  const stopping = client.stop();
  assert.deepEqual(prompts, [
    {
      rootId: id,
      channelId: "review",
      isPrivate: true,
      expires: f.saved.get(id).meta.expires,
    },
  ]);
  assert.equal(state.stops, 1);
  assert.equal(f.sent(commands.create).length, 0);
  const repeated = client.stop();
  assert.equal(prompts.length, 1);
  stop.resolve();
  await Promise.all([stopping, repeated, submitted]);
  assert.equal(client.snapshot().phase, "idle");
  const pending = f.saved.get(id).meta;
  assert.equal(pending.state, "pending");
  assert.deepEqual(pending.queuedModel, workspace);
  assert.equal("model" in pending, false);
  assert.deepEqual(pending, { ...writes.at(-2), queuedModel: workspace });
  assert.equal(f.sent(commands.create)[0].model, null);
  await client.organize(id, workspace);
  await assert.rejects(client.organize(id, personal), /already/);
  const second = await f.start();
  assert.notEqual(second, id);
  f.assertWaiting();
  receipt.resolve("selecting");
  await until(() => f.sent(commands.create).length === 2);
  assert.deepEqual(f.sent(commands.create)[1], {
    ...f.sent(commands.create)[0],
    model: workspace,
  });
  assert.ok(f.posts.includes(id));
  assert.equal(client.snapshot().rootId, second);
  f.assertWaiting();
  const before = f.saved.get(id).meta;
  assert.equal(before.state, "processing");
  approval.resolve("receiving");
  await until(() => f.sent(commands.complete).length);
  assert.equal(state.final, 1);
  assert.equal(f.sent(commands.organize).length, 1);
  assert.equal(state.personal.length, 0);
  const { queuedModel, ...rest } = before;
  assert.deepEqual(
    writes.find((row) => row.model),
    { ...rest, model: queuedModel },
  );
  assert.equal(f.saved.has(id), false);
  await client.discard();
});

test("dismissal, null retry, reconnect and relaunch never authorize or prompt again", async (t) => {
  const f = recorder(t, "android");
  const id = await f.start();
  f.state.create = async () => {
    throw new TypeError("Offline");
  };
  await f.client.stop();
  await until(() => f.client.snapshot().phase === "pending");
  f.assertWaiting();
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  f.state.create = async () => "selecting";
  f.restart();
  await until(() => f.posts.length);
  await f.client.retry(id, () => assert.fail("Not a legacy choice"));
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  assert.equal(f.sent(commands.models).length, 0);
  assert.ok(f.sent(commands.create).every(({ model }) => model === null));
  await assert.rejects(f.client.organize(id, personal), /recording Mac/);
  await assert.rejects(
    f.client.organize(id, { scope: "workspace", selectionKey: "chosen" }),
    /private recording/,
  );
  await assert.rejects(
    f.client.organize(id, { scope: "workspace", allowPrivate: true }),
    /Choose a model/,
  );
  await assert.rejects(
    f.client.organize(crypto.randomUUID(), workspace),
    /recording/,
  );
  const list = await f.client.models(room.channelId);
  assert.deepEqual(list.workspace, list.workspaceChoices[0]);
  assert.deepEqual(list.personal, []);
  f.state.create = async () => "receiving";
  await f.client.retry(id);
  f.assertWaiting();
  f.state.create = async () => "ready";
  await f.client.retry(id);
  assert.equal(f.saved.size, 0);
  assert.equal(await f.client.getSelection(id), undefined);
  f.assertWaiting();
});

test("offline Organize survives relaunch, keeps exact personal IDs and waits for server approval", async (t) => {
  const f = recorder(t);
  const id = await f.start();
  f.state.create = async () => {
    throw new TypeError("Offline");
  };
  await f.client.stop();
  await until(() => f.client.snapshot().phase === "pending");
  f.assertWaiting();
  await f.client.organize(id, personal);
  await until(() => f.state.final === 1);
  assert.equal(f.state.prepares, 1);
  assert.deepEqual(f.saved.get(id).meta.queuedModel, personal);
  assert.equal(f.sent(commands.advance).length, 0);
  assert.equal(f.state.personal.length, 0);
  const approval = Promise.withResolvers();
  f.state.create = async ({ model }) =>
    model ? approval.promise : "selecting";
  f.restart();
  await until(() =>
    f.sent(commands.create).some(({ model }) => model !== null),
  );
  assert.deepEqual(f.sent(commands.create).at(-1).model, personal);
  assert.equal(f.sent(commands.create).at(-2).model, null);
  assert.equal(f.state.personal.length, 0);
  assert.equal(await f.client.getSelection(id), undefined);
  assert.equal(f.prompts.length, 1);
  approval.resolve("receiving");
  await until(() => !f.saved.size);
  assert.equal(f.state.personal.length, 1);
  assert.equal(f.state.personal[0].aiModelId, personal.aiModelId);
  assert.equal(f.state.personal[0].modelId, personal.modelId);
  assert.equal(f.sent(commands.organize).length, 0);
  assert.equal(f.sent(commands.models).length, 0);
});

test("file selection precedes decoding and a rejected route reopens without fallback", async (t) => {
  const f = recorder(t);
  const decode = Promise.withResolvers();
  let decoding = false;
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    value: class {
      async decodeAudioData() {
        decoding = true;
        await decode.promise;
        return {
          length: 16000,
          duration: 1,
          numberOfChannels: 1,
          getChannelData: () => Float32Array.from(samples, (x) => x / 32768),
        };
      }
    },
    configurable: true,
  });
  t.after(() => Reflect.deleteProperty(globalThis, "OfflineAudioContext"));
  const start = f.client.start({
    ...room,
    source: "file",
    file: new File(["local"], "private.wav"),
  });
  assert.equal(f.prompts.length, 1);
  assert.equal(decoding, false);
  const [{ rootId }] = f.prompts;
  assert.equal("expires" in f.prompts[0], false);
  assert.deepEqual(await f.client.getSelection(rootId), f.prompts[0]);
  await until(() => decoding);
  const selection = {
    ...f.prompts[0],
    expires: f.saved.get(rootId).meta.expires,
  };
  assert.deepEqual(await f.client.getSelection(rootId), selection);
  decode.resolve();
  await start;
  await until(() => f.posts.length);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.state.prepares, 0);
  assert.equal(f.sent(commands.create)[0].source, "file");
  assert.doesNotMatch(
    JSON.stringify(f.sent(commands.create)),
    /private.wav|pcm|chunks|samples/,
  );
  f.state.create = async ({ model }) => {
    if (!model) return "selecting";
    throw Object.assign(new Error("Confirm"), {
      code: "confirmation_required",
    });
  };
  await f.client.organize(rootId, {
    scope: "workspace",
    selectionKey: "chosen",
    allowPrivate: true,
  });
  await until(
    () =>
      f.sent(commands.create).length === 3 &&
      !f.saved.get(rootId).meta.queuedModel,
  );
  assert.deepEqual(await f.client.getSelection(rootId), selection);
  f.assertWaiting();
  f.state.create = async () => "receiving";
  await f.client.organize(rootId, workspace);
  await until(() => !f.saved.size);
  assert.equal(f.sent(commands.complete).length, 1);
  assert.equal(f.sent(commands.create).length, 4);
  assert.deepEqual(f.sent(commands.create)[2], f.sent(commands.create)[0]);
});

async function paired(f, isPrivate = true) {
  f.state.pairedPrivate = isPrivate;
  const close = f.client.host("Recording Mac");
  await until(() => f.client.snapshot().request);
  close();
  await f.client.accept({
    id: f.state.pairedId,
    appId: "meeting",
    isPrivate: false,
  });
  f.send("app");
  await setImmediate();
  assert.equal(f.client.snapshot().isPrivate, isPrivate);
  assert.equal(f.client.snapshot().model, undefined);
  if (isPrivate)
    await assert.rejects(f.client.setPrivate(false), /stays private/);
}

test("remote Stop opens only on the recording Mac before input closes and preserves the private permit", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = recorder(t);
  await paired(f);
  const stop = Promise.withResolvers();
  f.state.stopGate = stop.promise;
  f.state.phase = "stopping";
  t.mock.timers.tick(1000);
  await setImmediate();
  const id = f.state.pairedId;
  assert.deepEqual(f.prompts, [
    {
      rootId: id,
      channelId: "review",
      isPrivate: true,
      expires: f.saved.get(id).meta.expires,
    },
  ]);
  assert.equal(f.state.stops, 1);
  assert.equal(f.sent(commands.create).length, 0);
  stop.resolve();
  await until(() => f.state.phase === "posted");
  assert.equal(f.client.snapshot().phase, "idle");
  const [root] = f.sent(commands.create);
  assert.equal(root.model, null);
  assert.equal(root.stopPermit, "frozen");
  assert.equal(root.isPrivate, true);
  assert.equal(root.source, "mac");
  f.assertWaiting();
  f.restart();
  await until(() => f.sent(commands.create).length === 2);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  assert.equal(f.prompts.length, 1);
  await assert.rejects(
    f.client.organize(id, { scope: "workspace", selectionKey: "chosen" }),
    /private recording/,
  );
  await f.client.organize(id, workspace);
  await until(() => f.sent(commands.complete).length);
  assert.deepEqual(f.sent(commands.create).at(-1), {
    ...root,
    model: workspace,
  });
  assert.equal(f.sent(commands.organize).length, 1);
  assert.equal(f.prompts.length, 1);
});

test("an interrupted recording Mac recovers privately and needs Stop, without asking for a model", async (t) => {
  const f = recorder(t);
  await paired(f);
  const id = f.state.pairedId;
  const saved = structuredClone(f.saved.get(id));
  const expires = Date.now() + 90_000;
  saved.meta.expires = expires;
  await f.client.discard();
  f.saved.set(id, saved);
  f.state.phase = "stopping";
  f.restart();
  await until(() => f.client.snapshot().phase === "paused");
  assert.equal(f.client.snapshot().isPrivate, true);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.sent(commands.models).length, 0);
  assert.equal(f.sent(commands.create).length, 0);
  assert.equal(await f.client.getSelection(id), undefined);
  const stop = f.client.stop();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.prompts[0].expires, expires);
  assert.equal(f.prompts[0].incomplete, true);
  await stop;
  await until(() => f.posts.length);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  assert.equal(f.saved.get(id).meta.expires, expires);
  assert.equal(f.sent(commands.create)[0].model, null);
  assert.equal(f.sent(commands.create)[0].stopPermit, "frozen");
  assert.equal(f.sent(commands.create)[0].incomplete, true);
  f.assertWaiting();
});

test("an interrupted room recording keeps its warning through Stop and an offline relaunch", async (t) => {
  const f = recorder(t, "android");
  const id = await f.start();
  // Simulate restarting with the last sealed audio still in recording state.
  const interrupted = structuredClone(f.saved.get(id));
  await f.client.discard();
  f.saved.set(id, interrupted);
  f.restart();
  await until(() => f.client.snapshot().phase === "paused");
  assert.equal(f.client.snapshot().incomplete, true);
  f.state.create = async () => {
    throw new TypeError("Offline");
  };
  const stop = f.client.stop();
  assert.equal(f.prompts[0].incomplete, true);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  await stop;
  await until(() => f.client.snapshot().phase === "pending");
  assert.equal(f.saved.get(id).meta.incomplete, true);
  f.restart();
  await until(() => f.client.snapshot().phase === "pending");
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.sent(commands.create)[0].incomplete, true);
  assert.deepEqual(f.sent(commands.create)[1], f.sent(commands.create)[0]);
  f.assertWaiting();
});

test("a lost selection response retains the confirmed workspace choice and never picks another route", async (t) => {
  const f = recorder(t);
  const id = await f.start();
  await f.client.stop();
  await until(() => f.posts.length);
  f.state.create = async () => {
    throw new TypeError("Lost acknowledgement");
  };
  await f.client.organize(id, workspace);
  await until(() => f.state.final === 1);
  assert.deepEqual(f.saved.get(id).meta.queuedModel, workspace);
  assert.equal("model" in f.saved.get(id).meta, false);
  assert.equal(f.sent(commands.advance).length, 0);
  assert.equal(f.sent(commands.organize).length, 0);
  f.state.create = async () => "receiving";
  await f.client.retry(id);
  assert.deepEqual(
    f.sent(commands.create).map(({ model }) => model),
    [null, workspace, workspace],
  );
  assert.equal(f.sent(commands.organize).length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
  assert.equal(f.state.final, 1);
});

test("expired and revoked local recordings cannot be selected or dispatch text", async (t) => {
  const f = recorder(t);
  const expired = await f.start();
  await f.client.stop();
  await until(() => f.posts.includes(expired));
  f.saved.get(expired).meta.expires = Date.now() - 1;
  assert.equal(await f.client.getSelection(expired), undefined);
  await assert.rejects(f.client.organize(expired, workspace), /recording/);
  assert.equal(f.saved.has(expired), false);
  const id = await f.start();
  await f.client.stop();
  await until(() => f.posts.includes(id));
  f.state.create = async () => {
    throw Object.assign(new Error("No access"), { code: "forbidden" });
  };
  await f.client.organize(id, workspace);
  await until(() => !f.saved.size);
  assert.equal(await f.client.getSelection(id), undefined);
  f.assertWaiting();
});

test("a private audience update in flight cannot delay the prompt or post publicly", async (t) => {
  const f = recorder(t);
  const id = await f.start({ ...room, isPrivate: false });
  const gate = Promise.withResolvers();
  f.state.beforeSave = () => gate.promise;
  const privacy = f.client.setPrivate(true);
  const end = f.client.stop();
  assert.deepEqual(f.prompts, [
    {
      rootId: id,
      channelId: room.channelId,
      isPrivate: true,
      expires: f.saved.get(id).meta.expires,
    },
  ]);
  assert.equal(f.state.stops, 1);
  assert.equal(f.sent(commands.create).length, 0);
  gate.resolve();
  await Promise.all([privacy, end]);
  await until(() => f.posts.length);
  assert.equal(f.sent(commands.create)[0].isPrivate, true);
  assert.equal(f.sent(commands.create)[0].model, null);
  assert.equal(f.saved.get(id).meta.isPrivate, true);
  assert.equal("model" in f.saved.get(id).meta, false);
  f.assertWaiting();
});

test("a failed acceptance save never starts processing and retries the same explicit choice", async (t) => {
  const f = recorder(t);
  const id = await f.start();
  await f.client.stop();
  await until(() => f.posts.includes(id));
  let attempts = 0;
  f.state.beforeSave = (next) => {
    if (next.model) {
      attempts++;
      throw new Error("Disk full");
    }
  };
  await f.client.organize(id, workspace);
  await until(() => attempts > 0);
  f.assertWaiting();
  assert.deepEqual(f.saved.get(id).meta.queuedModel, workspace);
  assert.equal("model" in f.saved.get(id).meta, false);
  f.state.beforeSave = undefined;
  f.restart();
  await until(() => !f.saved.size);
  assert.deepEqual(
    f.sent(commands.create).map(({ model }) => model),
    [null, workspace, workspace],
  );
  assert.equal(f.sent(commands.complete).length, 1);
  assert.equal(f.sent(commands.organize).length, 1);
});

test("a paired phone cannot prompt, authorize, or reopen the Mac's private recording", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = recorder(t);
  const phone = transcriptionClient({
    workspaceId: "workspace",
    memberId: "member",
    registrationId: "phone",
    platform: "ios",
    async command(def, raw) {
      const input = def.input.parse(raw);
      if (def === commands.available)
        return { macName: "Mac", hostId: crypto.randomUUID() };
      if (def === commands.request) {
        f.state.pairedId = input.rootId;
        return { rootId: input.rootId };
      }
      assert.equal(def, commands.sync);
      if (input.action === "stop") f.state.phase = "stopping";
      return {
        phase: f.state.phase,
        revision: 0,
        elapsedMs: 0,
        isPrivate: true,
      };
    },
  });
  t.after(() => phone.dispose());
  const prompt = t.mock.fn();
  phone.subscribeSelection(prompt);
  await phone.devices();
  await phone.start({ ...room, source: "mac" });
  await paired(f);
  await phone.stop();
  t.mock.timers.tick(1000);
  await until(() => f.posts.length);
  const [id] = f.posts;
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal(f.prompts.length, 1);
  assert.equal(await phone.getSelection(id), undefined);
  await assert.rejects(phone.organize(id, workspace), /recording/);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  f.assertWaiting();
});

test("Stop during a pending public save keeps the prompt, sealed job and paid choice private", async (t) => {
  const f = recorder(t, "ios");
  const id = await f.start();
  const release = Promise.withResolvers();
  const saving = Promise.withResolvers();
  f.state.beforeSave = async (next) => {
    if (!next.isPrivate && next.state === "recording") {
      saving.resolve();
      await release.promise;
    }
    // A mobile vault permits audience changes only while still recording.
    if (next.state !== "recording")
      assert.equal(next.isPrivate, f.saved.get(id).meta.isPrivate);
  };
  const visibility = f.client.setPrivate(false);
  await saving.promise;
  const stop = f.client.stop();
  assert.equal(f.prompts[0].isPrivate, true);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  const organize = f.client.organize(id, workspace);
  release.resolve();
  await Promise.all([visibility, stop, organize]);
  await until(() => f.sent(commands.complete).length);
  const [root, accepted] = f.sent(commands.create);
  assert.equal(root.isPrivate, true);
  assert.equal(root.model, null);
  assert.deepEqual(accepted, { ...root, model: workspace });
  assert.ok(
    f.writes
      .filter((row) => row.state !== "recording")
      .every((row) => row.isPrivate),
  );
  assert.equal(f.sent(commands.organize).length, 1);
});

test("host-initiated public Stop shows the public audience and preserves the paid choice and permit", async (t) => {
  const f = recorder(t);
  await paired(f, false);
  const id = f.state.pairedId;
  // Re-saving Public must not be mistaken for a pending switch to Private.
  const visibility = f.client.setPrivate(false);
  const stop = f.client.stop();
  assert.deepEqual(f.prompts, [
    {
      rootId: id,
      channelId: room.channelId,
      isPrivate: false,
      expires: f.saved.get(id).meta.expires,
    },
  ]);
  assert.deepEqual(await f.client.getSelection(id), f.prompts[0]);
  await Promise.all([visibility, stop, f.client.organize(id, publicWorkspace)]);
  await until(() => f.sent(commands.complete).length);
  const [root, accepted] = f.sent(commands.create);
  assert.equal(root.isPrivate, false);
  assert.equal(root.source, "mac");
  assert.equal(root.stopPermit, "frozen");
  assert.equal(root.model, null);
  assert.deepEqual(accepted, { ...root, model: publicWorkspace });
  assert.equal(
    f.sent(commands.sync).find((v) => v.action === "stop").isPrivate,
    false,
  );
});

test("a private Stop permit cannot turn a public cost confirmation into private consent", async (t) => {
  const f = recorder(t);
  await paired(f, false);
  const id = f.state.pairedId;
  const gate = Promise.withResolvers();
  f.state.stopGate = gate.promise;
  const stop = f.client.stop();
  assert.equal(f.prompts[0].isPrivate, false);
  const rejected = assert.rejects(
    f.client.organize(id, publicWorkspace),
    /private recording/,
  );
  const stalePersonal = assert.rejects(
    f.client.organize(id, personal),
    /audience changed/,
  );
  f.state.pairedPrivate = true;
  gate.resolve();
  await Promise.all([stop, rejected, stalePersonal]);
  await until(() => f.posts.includes(id));
  assert.equal((await f.client.getSelection(id)).isPrivate, true);
  assert.equal(f.sent(commands.create).length, 1);
  assert.equal(f.sent(commands.create)[0].isPrivate, true);
  f.assertWaiting();
  await f.client.organize(id, workspace);
  await until(() => f.sent(commands.complete).length);
  assert.deepEqual(f.sent(commands.create)[1].model, workspace);
});

function browserEvents(t) {
  const browser = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  for (const [key, value] of Object.entries({
    addEventListener: browser.addEventListener.bind(browser),
    removeEventListener: browser.removeEventListener.bind(browser),
    document: page,
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return { browser, page };
}

test("reconnecting during offline recognition cannot consume the last short retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { browser } = browserEvents(t);
  const f = recorder(t, "web");
  const id = await f.start();
  await f.client.stop();
  await until(() => f.posts.includes(id));
  const release = Promise.withResolvers();
  f.state.speechGate = release.promise;
  f.state.create = async () => {
    throw new TypeError("Offline");
  };
  await f.client.organize(id, workspace);
  await until(() => f.state.final === 1);
  f.state.create = async () => "receiving";
  browser.dispatchEvent(new Event("online"));
  await setImmediate();
  t.mock.timers.tick(15_000);
  await setImmediate();
  assert.equal(f.sent(commands.create).length, 2);
  release.resolve();
  await setImmediate();
  t.mock.timers.tick(15_000);
  await until(() => f.sent(commands.complete).length);
  assert.deepEqual(
    f.sent(commands.create).map(({ model }) => model),
    [null, workspace, workspace],
  );
  assert.equal(f.state.final, 1);
  assert.equal(f.sent(commands.organize).length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
});

test("a visible browser can recover a pending post and paid choice without an online event or timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { browser, page } = browserEvents(t);
  const f = recorder(t, "web");
  const id = await f.start();
  const online = f.state.create;
  const offline = async () => {
    throw new TypeError("Offline");
  };
  f.state.create = offline;
  await f.client.stop();
  await until(() => f.client.snapshot().phase === "pending");
  f.state.create = online;
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  await setImmediate();
  assert.equal(f.sent(commands.create).length, 1);
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await until(() => f.posts.includes(id));
  f.assertWaiting();
  f.state.create = offline;
  await f.client.organize(id, workspace);
  await until(() => f.state.final === 1);
  await setImmediate();
  f.state.create = online;
  browser.dispatchEvent(new Event("pageshow"));
  await until(() => f.sent(commands.complete).length);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.state.final, 1);
  assert.equal(f.sent(commands.organize).length, 1);
  assert.deepEqual(
    f.sent(commands.create).map(({ model }) => model),
    [null, null, workspace, workspace],
  );
});

test("a lost bind followed by a stale route keeps the paid choice until the pinned route returns", async (t) => {
  const f = recorder(t);
  const id = await f.start();
  await f.client.stop();
  await until(() => f.posts.includes(id));
  f.state.create = async () => {
    throw new TypeError("Lost committed receipt");
  };
  await f.client.organize(id, workspace);
  await until(() => f.state.final === 1);
  await setImmediate();
  let probeOffline = true;
  f.state.create = async ({ model }) => {
    if (model)
      throw Object.assign(new Error("Stale route"), {
        code: "model_unavailable",
        status: 409,
      });
    if (probeOffline) throw new TypeError("Lost probe");
    return "receiving";
  };
  for (const offline of [true, false]) {
    probeOffline = offline;
    await assert.rejects(f.client.retry(id));
    assert.deepEqual(f.saved.get(id).meta.queuedModel, workspace);
    assert.equal(await f.client.getSelection(id), undefined);
    assert.deepEqual(
      f.sent(commands.create).at(-1),
      f.sent(commands.create)[0],
    );
    assert.equal(f.sent(commands.advance).length, 0);
    assert.equal(f.sent(commands.organize).length, 0);
    assert.equal(f.sent(commands.complete).length, 0);
  }
  await assert.rejects(f.client.organize(id, personal), /already/);
  f.state.create = async () => "receiving";
  await f.client.retry(id);
  assert.deepEqual(f.sent(commands.create).at(-1), f.sent(commands.create)[1]);
  assert.equal(f.state.final, 1);
  assert.equal(f.sent(commands.organize).length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
});
