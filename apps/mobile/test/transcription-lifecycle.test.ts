import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  liveTurns,
  type TranscriptionCommand,
  type TranscriptionOptions,
  transcriptionClient,
} from "@work-system/protocol/transcription-client";
import { microphoneConstraints } from "@work-system/protocol/transcription-media";
import { parseOrganizerPrompt } from "@work-system/protocol/transcription-organizer";
import { storageScope } from "@work-system/protocol/transcription-publisher";
import {
  type TranscriptionModel,
  transcriptionCommands,
} from "@work-system/protocol/transcriptions";

const identity = {
  memberId: "recorder",
  displayName: "Alex",
  workspaceId: "workspace",
};
const workspace = { scope: "workspace" } as const;
const confirmed = { scope: "workspace", allowPrivate: true } as const;
const personal = {
  scope: "personal",
  aiModelId: crypto.randomUUID(),
  modelId: "test/model",
} as const;
const line = (speaker: string, startMs: number, text: string) => ({
  id: String(startMs),
  startMs,
  endMs: startMs + 800,
  speaker: { id: speaker, name: speaker },
  text,
  interim: true,
});
test("the live view keeps the previous speaker and just one provisional answer", () => {
  const turns = liveTurns(
    [
      line("s1", 0, "Is Tuesday OK?"),
      line("me", 1000, "No,"),
      line("me", 2000, "try Friday."),
    ],
    identity,
  );
  assert.deepEqual(
    turns.map((t) => [t.text, t.interim, t.speaker.name]),
    [
      ["Is Tuesday OK?", false, "s1"],
      ["No, try Friday.", true, "Alex"],
    ],
  );
  assert.equal(turns[1]?.speaker.memberId, identity.memberId);
  assert.equal(turns[0]?.speaker.memberId, undefined);
});
test("the recording device holds the audio until an explicit Stop or Discard", async (t) => {
  const page = new EventTarget();
  const vault = new Map<
    string,
    { meta: string; chunks: Record<string, unknown>[] }
  >();
  const calls: string[] = [];
  let preparations = 0,
    finalPasses = 0,
    stops = 0,
    starts = 0,
    connected = true;
  let refusal = 0;
  let modelCalls = 0;
  let loseCompletion = false;
  let storedStatus = "receiving";
  let id = "";
  const host = {
    async prepareSpeech() {
      preparations++;
      // A new worker would have to contact the web host to load its code.
      return connected;
    },
    async recognize(input: { final: boolean }) {
      if (input.final) finalPasses++;
      return [
        { startMs: 12, endMs: 800, text: "Please keep the old release." },
      ];
    },
    async start(o: { id: string }) {
      id = o.id;
      starts++;
    },
    async stop() {
      stops++;
    },
    async pause() {},
    async resume() {},
    async vault(input: {
      op: string;
      id: string;
      meta: string;
      track: string;
      startMs: number;
      pcm: string;
      from: number;
      to: number;
    }) {
      const { op, id, meta, pcm, track, startMs } = input;
      if (op === "list")
        return { rows: [...vault.values()].map((r) => r.meta) };
      if (op === "forget") {
        vault.delete(id);
        return {};
      }
      if (op === "save") {
        vault.set(id, { meta, chunks: vault.get(id)?.chunks ?? [] });
        return {};
      }
      const entry = vault.get(id);
      assert.ok(entry);
      if (op === "append") {
        entry.meta = meta;
        entry.chunks.push({ track, startMs, pcm });
        return {};
      }
      assert.equal(op, "read");
      return { chunks: entry.chunks };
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
  t.after(() => {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "workSystemTranscription");
  });
  const request = async (
    definition: { name: string },
    input: Record<string, unknown>,
  ) => {
    const { name } = definition;
    calls.push(name);
    assert.doesNotMatch(
      JSON.stringify(input),
      /"pcm"|"chunks"|"embedding"|"samples"/,
    );
    if (name === "transcription.models") {
      assert.deepEqual(input, {
        workspaceId: "workspace",
        memberId: "recorder",
        channelId: "channel",
      });
      return {
        workspace: { name: "Shared" },
        personal: [
          {
            aiModelId: personal.aiModelId,
            modelId: personal.modelId,
            name: "Mac",
          },
        ],
      };
    }
    if (name === "transcription.check") return { allowed: true };
    if (name === "transcription.create") {
      const request = transcriptionCommands.create.input.parse(input);
      assert.deepEqual(request.model, confirmed);
      assert.equal(request.isPrivate, true);
      if (!connected || refusal)
        throw Object.assign(new Error("Not ready"), { status: refusal });
      return { rootId: input.rootId, status: storedStatus };
    }
    if (name === "transcription.retry") {
      storedStatus = "receiving";
      return { rootId: input.rootId };
    }
    if (name === "transcription.advance") {
      const { status } = transcriptionCommands.advance.input.parse(input);
      storedStatus = status;
      return { rootId: input.rootId, status };
    }
    if (name === "transcription.organize") {
      const { batch } = transcriptionCommands.organize.input.parse(input);
      assert.equal(parseOrganizerPrompt(batch), batch);
      assert.match(batch, /Please keep the old release\./);
      modelCalls++;
      return {
        text: JSON.stringify({
          title: "Old release",
          topics: [[0, "Release", [0]]],
          edits: [],
        }),
      };
    }
    assert.equal(name, "transcription.complete");
    const { result } = transcriptionCommands.complete.input.parse(input);
    assert.equal(result.title, "Old release");
    assert.equal(result.turns[0]?.topicTitle, "Release");
    assert.equal(result.turns[0]?.text, "Please keep the old release.");
    if (loseCompletion) throw new TypeError("Disconnected");
    return { rootId: input.rootId, status: "ready" };
  };
  const options: TranscriptionOptions = {
    ...identity,
    platform: "android",
    registrationId: "https://one.example",
    command: request as TranscriptionCommand,
  };
  assert.notEqual(
    storageScope(options),
    storageScope({ ...options, registrationId: "https://two.example" }),
  );
  const client = transcriptionClient(options);
  t.after(() => client.dispose());
  const send = (event: object) =>
    page.dispatchEvent(
      new CustomEvent("work-system-transcription", {
        detail: { id, ...event },
      }),
    );
  const data = Int16Array.from({ length: 16_000 }, (_, i) =>
    Math.round(6500 * Math.sin(i * 0.15)),
  );
  const pcm = Buffer.from(data.buffer).toString("base64");
  const room = {
    channelId: "channel",
    source: "room",
    isPrivate: true,
  } as const;
  const start = async () => {
    await client.start({ ...room, model: confirmed });
    send({ type: "audio", track: "mic", pcm, startMs: 0 });
    await setImmediate();
  };
  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 180 && !predicate(); i++) await setImmediate();
    assert(predicate(), calls.join(","));
  };
  assert.deepEqual(await client.models("channel"), {
    workspace: { name: "Shared" },
    personal: [],
  });
  calls.length = 0;
  await assert.rejects(client.start(room), /Choose a model/);
  await assert.rejects(
    client.start({ ...room, model: workspace }),
    /private recording/,
  );
  await assert.rejects(
    client.start({ ...room, model: personal }),
    /recording Mac/,
  );
  assert.equal(starts, 0);
  await start();
  send({ type: "ended", message: "Microphone disconnected." });
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().cannotResume, true);
  assert.equal(stops, 1);
  assert.equal(vault.size, 1);
  assert.deepEqual(calls, ["transcription.check"]);
  await client.discard();
  assert.equal(vault.size, 0);
  assert.equal(client.snapshot().phase, "idle");
  assert.equal(calls.includes("transcription.create"), false);

  await start();
  const preparedAtStop = preparations;
  connected = false;
  await client.stop();
  await settle(() => finalPasses === 1);
  assert.equal(client.snapshot().phase, "pending");
  assert.equal(modelCalls, 0);
  assert.equal(vault.size, 1);
  assert.equal(calls.includes("transcription.complete"), false);
  await setImmediate();
  connected = true;
  await client.retry();
  assert.equal(finalPasses, 1);
  assert.equal(modelCalls, 1);
  assert.equal(preparations, preparedAtStop);
  assert.equal(vault.size, 0);
  assert.equal(calls.filter((c) => c === "transcription.complete").length, 1);
  assert.ok(
    calls.indexOf("transcription.create") <
      calls.indexOf("transcription.advance"),
  );

  await start();
  refusal = 409;
  await client.stop();
  await settle(() => client.snapshot().phase === "pending");
  assert.equal(vault.size, 1);
  refusal = 0;
  storedStatus = "failed";
  await client.retry();
  assert.equal(calls.includes("transcription.retry"), true);
  assert.equal(vault.size, 0);

  await start();
  refusal = 403;
  await client.stop();
  await settle(() => client.snapshot().phase === "error");
  assert.equal(vault.size, 0);
  assert.equal(calls.filter((c) => c === "transcription.complete").length, 2);
  assert.equal(starts, 4);
  assert.equal(stops, 4);

  client.resetError();
  const selection: TranscriptionModel = { ...workspace };
  await client.start({ ...room, isPrivate: false, model: selection });
  selection.allowPrivate = true;
  await assert.rejects(client.setPrivate(true), /private recording/);
  assert.equal(client.snapshot().isPrivate, false);
  await client.setPrivate(true, true);
  assert.deepEqual(client.snapshot().model, confirmed);
  send({ type: "audio", track: "mic", pcm, startMs: 0 });
  await setImmediate();
  const root = client.snapshot().rootId;
  assert.ok(root);
  const saved = JSON.parse(vault.get(root)?.meta ?? "{}");
  assert.deepEqual(saved.model, confirmed);
  assert.equal(saved.isPrivate, true);
  refusal = 0;
  loseCompletion = true;
  await client.stop();
  await settle(
    () => calls.filter((c) => c === "transcription.complete").length === 3,
  );
  await setImmediate();
  assert.equal(vault.size, 1);
  assert.doesNotMatch(vault.get(root)?.meta ?? "", /release|INPUT=/);
  const beforeRetry = modelCalls;
  loseCompletion = false;
  await client.retry(root);
  assert.equal(modelCalls, beforeRetry);
  assert.equal(vault.size, 0);
  assert.equal(calls.filter((c) => c === "transcription.complete").length, 4);
});

test("linked Mac capture, cancellation, erasure and private recovery", async (t) => {
  const page = new EventTarget();
  let rootId: string = crypto.randomUUID();
  const channelId = "planning";
  const scope = JSON.stringify([
    identity.workspaceId,
    identity.memberId,
    "mac",
  ]);
  let stored = "",
    phase = "requesting",
    cancelAtPrepare = false,
    linkedPrivate = false,
    remoteStop = false,
    waiting = false,
    cannotErase = false,
    expired = false,
    starts = 0,
    stops = 0,
    events = "",
    acks = 0;
  const posts: Record<string, unknown>[] = [];
  const host = {
    async devices() {
      return { microphones: [], apps: [], permission: "granted" };
    },
    async prepareSpeech() {
      if (cancelAtPrepare) phase = "discarded";
      return true;
    },
    async recognize() {
      return [{ startMs: 0, endMs: 500, text: "Please wait." }];
    },
    async start(o: { id: string }) {
      assert.equal(phase, "recording");
      starts++;
      events = o.id;
    },
    async stop() {
      stops++;
    },
    async vault(input: { op: string; meta?: string; track?: string }) {
      if (input.op === "list") return { rows: stored ? [stored] : [] };
      if (input.op === "forget") {
        if (cannotErase) throw new Error("Disk error");
        stored = "";
      } else if (input.op === "read") return { chunks: [] };
      else if (input.meta) stored = input.meta;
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
  const options: TranscriptionOptions = {
    ...identity,
    platform: "mac",
    command: (async (
      definition: { name: string },
      input: Record<string, unknown>,
    ) => {
      if (definition.name === "transcription.host")
        return {
          request: {
            id: rootId,
            channelId,
            channelName: "Planning",
            isPrivate: linkedPrivate,
          },
        };
      if (definition.name === "transcription.check") return { allowed: true };
      if (definition.name === "transcription.create") {
        const post = transcriptionCommands.create.input.parse(input);
        assert.equal(post.isPrivate, true);
        assert.deepEqual(post.model, confirmed);
        posts.push(input);
        return { status: "ready", rootId: input.rootId };
      }
      assert.equal(definition.name, "transcription.sync");
      const sync = transcriptionCommands.sync.input.parse(input);
      if (expired || (phase === "public-stop" && input.recovering))
        throw Object.assign(new Error("Link expired"), {
          status: 409,
          code: "unavailable",
        });
      switch (input.action) {
        case "accept":
          if (phase === "requesting") phase = "recording";
          break;
        case "pause":
          if (phase === "recording") phase = "paused";
          break;
        case "discard":
          phase = "discarding";
          break;
        case "discarded":
          assert.equal(stored, "");
          phase = "discarded";
          acks++;
          break;
        case "stop":
          phase = "stopping";
          break;
        case "posted":
          phase = "posted";
          break;
      }
      if (phase !== "stopping" || !remoteStop || !linkedPrivate)
        waiting = false;
      else if (sync.awaitingMacConsent !== undefined)
        waiting = sync.awaitingMacConsent;
      return {
        phase,
        revision: 0,
        elapsedMs: 0,
        isPrivate: linkedPrivate || !!input.isPrivate,
        ...(waiting && { awaitingMacConsent: true }),
        ...(phase === "stopping" ? { stopPermit: "private-permit" } : {}),
      };
    }) as TranscriptionCommand,
  };
  let client = transcriptionClient(options);
  t.after(() => {
    client.dispose();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "workSystemTranscription");
  });
  const start = async () => {
    phase = "requesting";
    const close = client.host("Mac");
    await setImmediate();
    close();
    await client.accept({
      id: rootId,
      isPrivate: false,
      appId: "meeting",
      model: workspace,
    });
    page.dispatchEvent(
      new CustomEvent("work-system-transcription", {
        detail: {
          id: events,
          type: "audio",
          track: "app",
          pcm: btoa("A".repeat(16000)),
          startMs: 0,
        },
      }),
    );
    await setImmediate();
  };
  cancelAtPrepare = true;
  await assert.rejects(start(), /canceled/);
  assert.equal(starts, 0);
  assert.equal(stored, "");
  client.resetError();

  cancelAtPrepare = false;
  await start();
  cannotErase = true;
  await assert.rejects(client.discard(), /delete the local copy/);
  assert.equal(acks, 0);
  assert.equal(stops, 1);
  assert.equal(client.snapshot().cannotResume, true);
  assert.equal(JSON.parse(stored).state, "discarding");
  cannotErase = false;
  await client.discard();
  assert.equal(acks, 1);
  assert.equal(stored, "");

  await start();
  expired = true;
  await client.stop();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.equal(posts.length, 0);
  assert.equal(client.snapshot().awaitingMacConsent, undefined);
  await assert.rejects(client.setPrivate(false));
  const detached = client.snapshot().rootId;
  assert.ok(detached && detached !== rootId);
  await client.stop();
  assert.equal(posts.length, 0);
  assert.equal(client.snapshot().phase, "paused");
  await assert.rejects(client.setPrivate(true), /private recording/);
  await client.setPrivate(true, true);
  assert.deepEqual(JSON.parse(stored).model, confirmed);
  await client.stop();
  await setImmediate();
  assert.equal(posts[0]?.rootId, detached);
  assert.equal(posts[0]?.isPrivate, true);
  assert.equal(posts[0]?.source, "call");
  assert.equal(stored, "");

  client.dispose();
  phase = "recording";
  expired = false;
  const interrupted = JSON.stringify({
    id: rootId,
    channelId,
    scope,
    state: "recording",
    durationMs: 750,
    source: "mac",
    model: workspace,
    language: "en-US",
    isPrivate: false,
    expires: Date.now() + 100000,
    incomplete: false,
  });
  stored = interrupted;
  client = transcriptionClient(options);
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.equal(posts.length, 1);
  await client.stop();
  assert.equal(posts.length, 1);
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(JSON.parse(stored).stopPermit, "private-permit");
  await client.setPrivate(true, true);
  await client.stop();
  await setImmediate();
  assert.equal(posts[1]?.stopPermit, "private-permit");
  assert.equal(posts[1]?.source, "mac");
  assert.equal(posts[1]?.isPrivate, true);
  assert.equal(stored, "");

  client.dispose();
  phase = "discarding";
  stored = interrupted;
  client = transcriptionClient(options);
  await setImmediate();
  assert.equal(acks, 2);
  assert.equal(stored, "");
  assert.equal(posts.length, 2);
  assert.equal(starts, 2);
  assert.equal(stops, 2);
  client.dispose();
  phase = "public-stop";
  stored = interrupted;
  client = transcriptionClient(options);
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.notEqual(client.snapshot().rootId, rootId);
  assert.equal(posts.length, 2);
  await client.setPrivate(true, true);
  await client.stop();
  await setImmediate();
  assert.equal(posts[2]?.source, "call");
  assert.equal(posts[2]?.isPrivate, true);
  assert.equal(stored, "");

  linkedPrivate = true;
  await assert.rejects(start(), /private recording/);
  assert.equal(starts, 2);
  assert.equal(stored, "");
  await client.decline(rootId);
  linkedPrivate = false;
  await start();
  // The phone narrows the audience at the same time as Stop. Its stop
  // permit covers posting only and cannot authorize a workspace model.
  linkedPrivate = true;
  await client.stop();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.deepEqual(client.snapshot().model, workspace);
  assert.equal(posts.length, 3);
  await assert.rejects(client.setPrivate(false));
  await client.discard();
  assert.equal(stored, "");
  assert.equal(posts.length, 3);

  // Drive both real client state machines. Only the Mac and the server
  // together can produce the signal. A private audience alone never does.
  t.mock.timers.enable({ apis: ["setInterval"] });
  const tick = async () => {
    t.mock.timers.tick(1000);
    await setImmediate();
  };
  let loseStop = true;
  const phone = transcriptionClient({
    ...identity,
    platform: "ios",
    registrationId: "phone",
    command: (async (definition: { name: string }, input: unknown) => {
      if (definition.name === "transcription.available")
        return { macName: "Mac", hostId: crypto.randomUUID() };
      if (definition.name === "transcription.request") {
        rootId = transcriptionCommands.request.input.parse(input).rootId;
        return { rootId };
      }
      assert.equal(definition.name, "transcription.sync");
      const sync = transcriptionCommands.sync.input.parse(input);
      assert.equal(sync.rootId, rootId);
      assert.ok(!("awaitingMacConsent" in sync));
      if (sync.isPrivate) linkedPrivate = true;
      if (sync.action === "stop") {
        if (loseStop) {
          loseStop = false;
          throw new TypeError("Disconnected before Stop");
        }
        phase = "stopping";
        remoteStop = true;
      }
      return {
        phase,
        revision: 0,
        elapsedMs: 0,
        isPrivate: linkedPrivate,
        ...(waiting && { awaitingMacConsent: true }),
      };
    }) as TranscriptionCommand,
  });
  t.after(() => phone.dispose());
  await phone.devices();
  for (const action of ["discard", "confirm"]) {
    linkedPrivate = false;
    remoteStop = false;
    await phone.start({ channelId, source: "mac", isPrivate: false });
    await start();
    await phone.setPrivate(true);
    await tick();
    assert.equal(client.snapshot().isPrivate, true);
    assert.equal(phone.snapshot().awaitingMacConsent, undefined);
    const unrelated = crypto.randomUUID();
    await assert.rejects(phone.retry(unrelated), /Retry on the device/);
    await assert.rejects(phone.retry(rootId), /No recording is waiting/);
    assert.equal(phone.snapshot().phase, "recording");
    assert.equal(remoteStop, false);
    if (loseStop) {
      await assert.rejects(phone.stop(), /Disconnected before Stop/);
      await assert.rejects(phone.retry(unrelated), /Retry on the device/);
      assert.equal(phone.snapshot().phase, "pending");
      assert.equal(remoteStop, false);
      await phone.retry();
    } else await phone.stop();
    assert.equal(phone.snapshot().phase, "stopping");
    assert.equal(phone.snapshot().awaitingMacConsent, undefined);
    await tick();
    await tick();
    assert.equal(client.snapshot().phase, "paused");
    assert.equal(client.snapshot().awaitingMacConsent, true);
    assert.equal(phone.snapshot().awaitingMacConsent, true);
    assert.equal(phone.snapshot().model, undefined);
    await assert.rejects(phone.setPrivate(true, true), /recording Mac/);
    await tick();
    assert.equal(posts.length, 3);
    if (action === "discard") {
      await client.discard();
      assert.equal(posts.length, 3);
    } else {
      await client.setPrivate(true, true);
      await tick();
      assert.equal(phone.snapshot().awaitingMacConsent, undefined);
      assert.equal(client.snapshot().awaitingMacConsent, undefined);
      assert.equal(posts.length, 3);
      await client.stop();
      await setImmediate();
      assert.equal(posts.length, 4);
      assert.equal(posts.at(-1)?.rootId, rootId);
    }
    await tick();
    assert.equal(phone.snapshot().phase, "idle");
    assert.equal(phone.snapshot().awaitingMacConsent, undefined);
    assert.equal(client.snapshot().awaitingMacConsent, undefined);
    assert.equal(waiting, false);
  }
});

test("room speech preserves far-field audio without changing the meeting or voice clip capture path", () => {
  const mic = { source: "room" as const, microphoneId: "external" };
  assert.deepEqual(microphoneConstraints(mic, "transcription"), {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    deviceId: { exact: "external" },
  });
  assert.deepEqual(
    microphoneConstraints({ ...mic, source: "call" }, "transcription"),
    {
      channelCount: 1,
      echoCancellation: true,
      deviceId: { exact: "external" },
    },
  );
  assert.deepEqual(microphoneConstraints({ source: "room" }, "attachment"), {
    channelCount: 1,
    echoCancellation: true,
  });
});

test("mobile may list and invoke workspace models but never call personal runtime commands", async () => {
  const { readFile } = await import("node:fs/promises");
  const allow: string[] = JSON.parse(
    await readFile(new URL("../public/commands.json", import.meta.url), "utf8"),
  );
  assert.ok(allow.includes(transcriptionCommands.models.name));
  assert.ok(allow.includes(transcriptionCommands.organize.name));
  assert.ok(
    !allow.some((name) =>
      /^(transcription\.personal|local\.models\.)/.test(name),
    ),
  );
});
