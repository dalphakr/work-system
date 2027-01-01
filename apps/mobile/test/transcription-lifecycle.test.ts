import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  liveTurns,
  type RecordingSelection,
  type TranscriptionCommand,
  type TranscriptionOptions,
  transcriptionClient,
} from "@work-system/protocol/transcription-client";
import { microphoneConstraints } from "@work-system/protocol/transcription-media";
import { parseOrganizerPrompt } from "@work-system/protocol/transcription-organizer";
import { storageScope } from "@work-system/protocol/transcription-publisher";
import type { LocalMeeting } from "@work-system/protocol/transcription-vault";
import {
  type TranscriptionModel,
  transcriptionCommands,
} from "@work-system/protocol/transcriptions";

const identity = {
  memberId: "recorder",
  displayName: "Alex",
  workspaceId: "workspace",
};
const workspace = { scope: "workspace", selectionKey: "shared-route" } as const;
const confirmed = { ...workspace, allowPrivate: true } as const;
type Create = ReturnType<typeof transcriptionCommands.create.input.parse>;
const personal = {
  scope: "personal",
  aiModelId: crypto.randomUUID(),
  modelId: "test/model",
} as const;

type VaultInput = Pick<typeof identity, "workspaceId" | "memberId"> &
  (
    | { op: "list" }
    | { op: "retention"; deleteAfterOrganizing: boolean }
    | { op: "read"; id: string }
    | { op: "forget"; id: string }
    | { op: "save"; id: string; meta: string }
    | {
        op: "append";
        id: string;
        meta: string;
        track: string;
        startMs: number;
        pcm: string;
      }
  );

// The native vault outlives the client. Archived rows keep their audio but
// cannot return to the work queue, including after a delayed write.
function nativeVault(eraseBlocked = () => false) {
  const rows = new Map<
    string,
    { meta: string; chunks: { track: string; startMs: number; pcm: string }[] }
  >();
  let deleteAfterOrganizing = false;
  const metadata = (id: string): LocalMeeting => {
    const entry = rows.get(id);
    assert.ok(entry);
    return JSON.parse(entry.meta);
  };
  async function vault(input: VaultInput) {
    assert.equal(input.workspaceId, identity.workspaceId);
    assert.equal(input.memberId, identity.memberId);
    if (input.op === "list")
      return {
        rows: [...rows.values()].map((r) => r.meta),
        deleteAfterOrganizing,
      };
    if (input.op === "retention") {
      assert.equal(typeof input.deleteAfterOrganizing, "boolean");
      deleteAfterOrganizing = input.deleteAfterOrganizing;
      return { deleteAfterOrganizing };
    }
    const { id } = input;
    const entry = rows.get(id);
    if (input.op === "forget") {
      if (eraseBlocked()) throw new Error("Disk error");
      rows.delete(id);
      return {};
    }
    if (input.op === "read") {
      assert.ok(entry);
      return { chunks: entry.chunks };
    }
    const next: LocalMeeting = JSON.parse(input.meta);
    assert.equal(next.id, id);
    if (entry) {
      const previous = metadata(id);
      assert.notEqual(previous.state, "archived");
      assert.equal(next.scope, previous.scope);
      assert.equal(next.expires, previous.expires);
      if (next.state === "archived") {
        assert.deepEqual(next.model, previous.model);
        assert.equal(next.isPrivate, previous.isPrivate);
      }
    } else {
      assert.equal(input.op, "save");
      assert.equal(next.state, "recording");
    }
    const chunks = entry?.chunks ?? [];
    if (input.op === "append") {
      const { track, startMs, pcm } = input;
      chunks.push({ track, startMs, pcm });
    }
    rows.set(id, { meta: input.meta, chunks });
    return {};
  }
  return { rows, metadata, vault };
}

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
test("Android recording and file import wait for explicit Organize, including offline and after relaunch", async (t) => {
  const page = new EventTarget();
  const { rows: vault, metadata, vault: requestVault } = nativeVault();
  const calls: string[] = [];
  const creates: Create[] = [];
  const prompts: RecordingSelection[] = [];
  const posted: string[] = [];
  let postGate: Promise<void> | undefined;
  let preparations = 0,
    finalPasses = 0,
    stops = 0,
    starts = 0,
    connected = true;
  let refusal = 0;
  let modelCalls = 0;
  let loseCompletion = false;
  let receiptId: string | undefined;
  let storedStatus = "selecting";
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
    vault: requestVault,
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
        workspace: { name: "Shared", selectionKey: workspace.selectionKey },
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
      creates.push(request);
      assert.equal(request.isPrivate, true);
      if (request.model === null) await postGate;
      else assert.deepEqual(request.model, confirmed);
      if (!connected || refusal)
        throw Object.assign(new Error("Not ready"), { status: refusal });
      if (request.rootId !== receiptId) {
        assert.equal(request.model, null);
        receiptId = request.rootId;
        storedStatus = "selecting";
      }
      if (request.model && storedStatus === "selecting")
        storedStatus = "receiving";
      return { rootId: request.rootId, status: storedStatus };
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
    storedStatus = "ready";
    return { rootId: input.rootId, status: storedStatus };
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
  const open = () => {
    const client = transcriptionClient(options);
    client.subscribeSelection((selection) => prompts.push(selection));
    client.subscribePosted((rootId) => posted.push(rootId));
    return client;
  };
  let client = open();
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
    await client.start(room);
    send({ type: "audio", track: "mic", pcm, startMs: 0 });
    await setImmediate();
    const rootId = client.snapshot().rootId;
    assert.ok(rootId);
    return rootId;
  };
  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 180 && !predicate(); i++) await setImmediate();
    assert(predicate(), calls.join(","));
  };
  const unchosen = (rootId: string) => {
    const saved = metadata(rootId);
    assert.equal(saved.modelSelectionVersion, 1);
    assert.equal("model" in saved, false);
    assert.equal("queuedModel" in saved, false);
  };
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

  assert.equal(prompts.length, 0);

  // Hold the metadata receipt until both Stop and an immediate Organize
  // have returned. No network timing or wall-clock delay decides the test.
  const slow = await start();
  unchosen(slow);
  let releasePost!: () => void;
  postGate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  const stopping = client.stop();
  assert.deepEqual(prompts, [
    {
      rootId: slow,
      channelId: room.channelId,
      isPrivate: true,
    },
  ]);
  assert.equal(stops, 2);
  assert.equal(creates.length, 0);
  await stopping;
  assert.equal(client.snapshot().phase, "idle");
  assert.deepEqual(await client.models("channel"), {
    workspace: { name: "Shared", selectionKey: workspace.selectionKey },
    personal: [],
  });
  assert.equal(creates[0]?.model, null);
  assert.equal(creates[0]?.rootId, slow);
  await assert.rejects(client.organize(slow, workspace), /private recording/);
  await assert.rejects(client.organize(slow, personal), /recording Mac/);
  unchosen(slow);
  const selection: TranscriptionModel = { ...confirmed };
  await client.organize(slow, selection);
  selection.selectionKey = "new-default";
  assert.deepEqual(metadata(slow).queuedModel, confirmed);
  assert.equal(metadata(slow).model, undefined);
  assert.equal(creates.length, 1);
  assert.equal(finalPasses, 0);
  assert.equal(modelCalls, 0);
  assert.equal(calls.includes("transcription.advance"), false);
  releasePost();
  postGate = undefined;
  await settle(() => metadata(slow).state === "archived");
  const kept = await client.getRecordingRetention();
  assert.deepEqual(kept, {
    deleteAfterOrganizing: false,
    originals: [
      {
        rootId: slow,
        channelId: room.channelId,
        source: "room",
        durationMs: 1000,
        isPrivate: true,
        incomplete: false,
        ...(creates[0]?.recordedAt && { recordedAt: creates[0].recordedAt }),
      },
    ],
  });
  assert.equal(vault.get(slow)?.chunks[0]?.pcm, pcm);
  assert.equal(await client.getSelection(slow), undefined);
  assert.deepEqual(creates[1], { ...creates[0], model: confirmed });
  assert.equal(prompts.length, 1);
  assert.ok(posted.includes(slow));
  assert.equal(finalPasses, 1);
  assert.equal(modelCalls, 1);

  // Opt-in applies to future successful deliveries, never to existing originals.
  await client.setDeleteAfterOrganizing(true);
  assert.deepEqual(await client.getRecordingRetention(), {
    ...kept,
    deleteAfterOrganizing: true,
  });
  const offline = await start();
  const preparedAtStop = preparations;
  connected = false;
  await client.stop();
  await settle(() => client.snapshot().phase === "pending");
  unchosen(offline);
  await assert.rejects(client.deleteOriginal(offline), /not available/);
  assert.equal(finalPasses, 1);
  assert.equal(modelCalls, 1);
  await client.organize(offline, confirmed);
  await settle(() => finalPasses === 2);
  await setImmediate();
  assert.deepEqual(metadata(offline).queuedModel, confirmed);
  assert.equal(modelCalls, 1);
  assert.equal(preparations, preparedAtStop);
  connected = true;
  await client.retry(offline);
  assert.equal(finalPasses, 2);
  assert.equal(modelCalls, 2);
  assert.equal(vault.has(offline), false);
  assert.deepEqual(
    (await client.getRecordingRetention()).originals,
    kept.originals,
  );
  await client.deleteOriginal(slow);
  await assert.rejects(client.deleteOriginal(slow), /not available/);
  assert.equal(vault.size, 0);
  assert.deepEqual(creates.at(-1), { ...creates.at(-2), model: confirmed });

  const unavailable = await start();
  refusal = 409;
  await client.stop();
  await settle(() => client.snapshot().phase === "pending");
  unchosen(unavailable);
  refusal = 0;
  await client.retry(unavailable);
  assert.equal(calls.includes("transcription.retry"), false);
  assert.equal(creates.at(-1)?.model, null);
  storedStatus = "failed";
  await client.organize(unavailable, confirmed);
  await settle(() => metadata(unavailable).state === "failed");
  await assert.rejects(client.deleteOriginal(unavailable), /not available/);
  await client.retry(unavailable);
  assert.equal(calls.includes("transcription.retry"), true);
  assert.equal(vault.size, 0);

  const denied = await start();
  refusal = 403;
  await client.stop();
  await settle(() => client.snapshot().phase === "error");
  assert.equal(metadata(denied).state, "archived");
  assert.equal(vault.get(denied)?.chunks[0]?.pcm, pcm);
  await client.deleteOriginal(denied);
  assert.equal(vault.size, 0);
  assert.equal(starts, 5);
  assert.equal(stops, 5);
  assert.equal(modelCalls, 3);

  client.resetError();
  await client.setDeleteAfterOrganizing(false);
  await client.start({ ...room, isPrivate: false });
  await client.setPrivate(true);
  assert.equal(client.snapshot().model, undefined);
  send({ type: "audio", track: "mic", pcm, startMs: 0 });
  await setImmediate();
  const root = client.snapshot().rootId;
  assert.ok(root);
  unchosen(root);
  assert.equal(metadata(root).isPrivate, true);
  refusal = 0;
  loseCompletion = true;
  await client.stop();
  await settle(() => posted.includes(root));
  await client.organize(root, confirmed);
  await settle(
    () => calls.filter((c) => c === "transcription.complete").length === 4,
  );
  await setImmediate();
  assert.equal(vault.size, 1);
  assert.doesNotMatch(vault.get(root)?.meta ?? "", /release|INPUT=/);
  const beforeRetry = modelCalls;
  loseCompletion = false;
  await client.setDeleteAfterOrganizing(true);
  await client.retry(root);
  assert.equal(modelCalls, beforeRetry);
  assert.equal(metadata(root).state, "archived");
  const retained = await client.getRecordingRetention();
  assert.equal(retained.deleteAfterOrganizing, true);
  assert.deepEqual(
    retained.originals.map((item) => item.rootId),
    [root],
  );
  assert.equal(vault.size, 1);
  assert.equal(calls.filter((c) => c === "transcription.complete").length, 5);

  // Dismiss the picker at the file action. Close the offline client, then
  // restore the same recording on reconnect without granting any permission.
  let decoded = false;
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    value: class {
      async decodeAudioData() {
        decoded = true;
        return {
          length: data.length,
          duration: 1,
          numberOfChannels: 1,
          getChannelData: () => Float32Array.from(data, (x) => x / 32768),
        };
      }
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "OfflineAudioContext");
  });
  const beforeImport = finalPasses;
  const beforePrompt = prompts.length;
  const firstFileCall = calls.length;
  connected = false;
  const importing = client.start({
    ...room,
    source: "file",
    file: new File([data.buffer], "meeting.wav"),
  });
  assert.equal(prompts.length, beforePrompt + 1);
  assert.equal(decoded, false);
  const file = prompts.at(-1);
  assert.ok(file);
  assert.equal("expires" in file, false);
  await importing;
  await settle(() => client.snapshot().phase === "pending");
  assert.equal(decoded, true);
  unchosen(file.rootId);
  const created = metadata(file.rootId).expires;
  client.dispose();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(31 * 24 * 60 * 60 * 1000);
  connected = true;
  client = open();
  await settle(() => posted.includes(file.rootId));
  // A published receipt may wait for a choice as long as the device has the audio.
  t.mock.timers.tick(31 * 24 * 60 * 60 * 1000);
  assert.equal(metadata(file.rootId).expires, created);
  assert.deepEqual(await client.getSelection(file.rootId), file);
  assert.deepEqual(await client.getRecordingRetention(), retained);
  assert.equal(await client.getSelection(root), undefined);
  await assert.rejects(client.deleteOriginal(file.rootId), /not available/);
  assert.equal(prompts.length, beforePrompt + 1);
  assert.equal(finalPasses, beforeImport);
  assert.equal(modelCalls, beforeRetry);
  assert.deepEqual(calls.slice(firstFileCall), [
    "transcription.check",
    "transcription.create",
    "transcription.create",
  ]);
  const receipt = creates.at(-1);
  assert.equal(receipt?.source, "file");
  assert.equal(receipt?.model, null);
  assert.deepEqual(receipt, creates.at(-2));
  assert.doesNotMatch(JSON.stringify(receipt), /meeting\.wav/);
  await assert.rejects(
    client.organize(file.rootId, workspace),
    /private recording/,
  );
  unchosen(file.rootId);
  await client.organize(file.rootId, confirmed);
  await settle(() => !vault.has(file.rootId));
  assert.deepEqual(await client.getRecordingRetention(), retained);
  assert.equal(vault.get(root)?.chunks[0]?.pcm, pcm);
  await client.deleteOriginal(root);
  assert.equal(vault.size, 0);
  assert.deepEqual((await client.getRecordingRetention()).originals, []);
  assert.deepEqual(creates.at(-1), { ...receipt, model: confirmed });
  assert.equal(finalPasses, beforeImport + 1);
  assert.equal(modelCalls, beforeRetry + 1);
  assert.equal(prompts.length, beforePrompt + 1);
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
  let phase = "requesting",
    cancelAtPrepare = false,
    linkedPrivate = false,
    remoteStop = false,
    cannotErase = false,
    expired = false,
    starts = 0,
    stops = 0,
    events = "",
    acks = 0;
  const posts: Create[] = [];
  const choices: Create[] = [];
  const macPrompts: RecordingSelection[] = [];
  const phonePrompts: RecordingSelection[] = [];
  const { rows, metadata, vault } = nativeVault(() => cannotErase);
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
    vault,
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
        if (post.model === null) {
          posts.push(post);
          return { status: "selecting", rootId: post.rootId };
        }
        choices.push(post);
        return { status: "ready", rootId: post.rootId };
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
          assert.equal(rows.size, 0);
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
      assert.equal(sync.awaitingMacConsent, undefined);
      return {
        phase,
        revision: 0,
        elapsedMs: 0,
        isPrivate: linkedPrivate || !!input.isPrivate,
        ...(phase === "stopping" ? { stopPermit: "private-permit" } : {}),
      };
    }) as TranscriptionCommand,
  };
  const openMac = () => {
    const mac = transcriptionClient(options);
    mac.subscribeSelection((recording) => macPrompts.push(recording));
    return mac;
  };
  let client = openMac();
  const organizeOnMac = async (id: string) => {
    const receipt = posts.at(-1);
    assert.equal(receipt?.rootId, id);
    assert.equal(receipt?.model, null);
    assert.equal(receipt?.isPrivate, true);
    const saved = metadata(rootId);
    assert.equal(saved.model, undefined);
    assert.equal(saved.queuedModel, undefined);
    assert.deepEqual(await client.getSelection(id), {
      rootId: id,
      channelId,
      isPrivate: true,
      ...(receipt?.incomplete && { incomplete: true }),
    });
    await assert.rejects(client.organize(id, workspace), /private recording/);
    await client.organize(id, confirmed);
    await setImmediate();
    assert.deepEqual(choices.at(-1), { ...receipt, model: confirmed });
    assert.equal(metadata(rootId).state, "archived");
    assert.equal(metadata(rootId).expires, saved.expires);
    const { originals } = await client.getRecordingRetention();
    assert.equal(originals.length, 1);
    assert.equal(originals[0]?.rootId, id);
    assert.equal(originals[0]?.source, receipt?.source);
    assert.equal(originals[0]?.isPrivate, true);
    assert.equal(await client.getSelection(id), undefined);
    if (id !== rootId)
      await assert.rejects(client.deleteOriginal(rootId), /not available/);
    await client.deleteOriginal(id);
    assert.equal(rows.size, 0);
  };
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
  assert.equal(rows.size, 0);
  client.resetError();

  cancelAtPrepare = false;
  await start();
  cannotErase = true;
  await assert.rejects(client.discard(), /delete the local copy/);
  assert.equal(acks, 0);
  assert.equal(stops, 1);
  assert.equal(client.snapshot().cannotResume, true);
  assert.equal(metadata(rootId).state, "discarding");
  cannotErase = false;
  await client.discard();
  assert.equal(acks, 1);
  assert.equal(rows.size, 0);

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
  await setImmediate();
  assert.equal(posts[0]?.source, "call");
  assert.equal(posts[0]?.stopPermit, undefined);
  await organizeOnMac(detached);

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
    modelSelectionVersion: 1,
    language: "en-US",
    isPrivate: false,
    expires: Date.now() + 100000,
    incomplete: false,
  });
  rows.set(rootId, { meta: interrupted, chunks: [] });
  client = openMac();
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.equal(posts.length, 1);
  const recovered = client.stop();
  assert.equal(macPrompts.at(-1)?.rootId, rootId);
  await recovered;
  await setImmediate();
  assert.equal(posts[1]?.stopPermit, "private-permit");
  assert.equal(posts[1]?.source, "mac");
  await organizeOnMac(rootId);

  client.dispose();
  phase = "discarding";
  rows.set(rootId, { meta: interrupted, chunks: [] });
  client = openMac();
  await setImmediate();
  assert.equal(acks, 2);
  assert.equal(rows.size, 0);
  assert.equal(posts.length, 2);
  assert.equal(starts, 2);
  assert.equal(stops, 2);
  client.dispose();
  phase = "public-stop";
  rows.set(rootId, { meta: interrupted, chunks: [] });
  client = openMac();
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.equal(client.snapshot().isPrivate, true);
  assert.notEqual(client.snapshot().rootId, rootId);
  assert.equal(posts.length, 2);
  const privateCopy = client.snapshot().rootId;
  assert.ok(privateCopy);
  await client.stop();
  await setImmediate();
  assert.equal(posts[2]?.source, "call");
  await organizeOnMac(privateCopy);

  linkedPrivate = true;
  await start();
  assert.equal(client.snapshot().isPrivate, true);
  assert.equal(client.snapshot().model, undefined);
  await assert.rejects(client.setPrivate(false));
  await client.discard();
  assert.equal(rows.size, 0);
  linkedPrivate = false;
  rootId = crypto.randomUUID();
  await start();
  // A private Stop permit freezes the audience but cannot authorize a model.
  linkedPrivate = true;
  await client.stop();
  await setImmediate();
  assert.equal(client.snapshot().phase, "idle");
  assert.equal(posts[3]?.stopPermit, "private-permit");
  await organizeOnMac(rootId);

  // Drive both clients through a dropped Stop, dismissal and host relaunch.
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
      };
    }) as TranscriptionCommand,
  });
  t.after(() => phone.dispose());
  phone.subscribeSelection((recording) => phonePrompts.push(recording));
  await phone.devices();
  for (const relaunch of [true, false]) {
    const prior = macPrompts.length;
    const submitted = choices.length;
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
    await assert.rejects(phone.setPrivate(true, true), /recording Mac/);
    await tick();
    await tick();
    assert.equal(client.snapshot().phase, "idle");
    assert.equal(phone.snapshot().phase, "idle");
    assert.equal(phone.snapshot().awaitingMacConsent, undefined);
    assert.equal(client.snapshot().awaitingMacConsent, undefined);
    assert.equal(phonePrompts.length, 0);
    assert.equal(macPrompts.length, prior + 1);
    assert.deepEqual(macPrompts.at(-1), {
      rootId,
      channelId,
      isPrivate: true,
    });
    assert.equal(choices.length, submitted);
    assert.equal(await phone.getSelection(rootId), undefined);
    await assert.rejects(
      phone.organize(rootId, confirmed),
      /Retry on the device/,
    );
    assert.equal(posts.at(-1)?.stopPermit, "private-permit");
    if (relaunch) {
      const first = posts.at(-1);
      client.dispose();
      client = openMac();
      await setImmediate();
      assert.deepEqual(posts.at(-1), first);
      assert.equal(macPrompts.length, prior + 1);
      assert.equal(choices.length, submitted);
    }
    await organizeOnMac(rootId);
    assert.equal(choices.length, submitted + 1);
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
