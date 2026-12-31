import assert from "node:assert/strict";
import test from "node:test";
import type { TranscriptionState } from "@work-system/protocol/transcription-client";
import {
  type TranscriptionPost,
  transcriptionModel,
} from "@work-system/protocol/transcriptions";
import {
  applyRecordingAction,
  modelDescription,
  needsPhoneConsent,
  phoneStart,
  privacyLocked,
  recordingFailure,
  waitingForMacConsent,
} from "../src/transcription-model.ts";

const room = {
  source: "room",
  channelId: "channel",
  isPrivate: false,
} as const;
const workspace = { name: "Workspace default" };

test("phone microphones and imports require the workspace route and never choose a personal model", () => {
  const file = new File(["sample"], "meeting.wav");
  for (const input of [room, { ...room, source: "file", file } as const]) {
    assert.equal(phoneStart(input, undefined), undefined);
    const result = phoneStart(input, workspace);
    assert.deepEqual(result, { ...input, model: { scope: "workspace" } });
    assert.ok(transcriptionModel.safeParse(result?.model).success);
  }
  assert.equal(phoneStart({ ...room, source: "file" }, workspace), undefined);
  assert.equal(phoneStart({ ...room, source: "call" }, workspace), undefined);
});

test("private capture needs explicit confirmation of the current choice on every start", () => {
  const local = { ...room, isPrivate: true };
  const imported = {
    ...local,
    source: "file",
    file: new File([], "meeting.wav"),
  } as const;
  for (const input of [local, imported]) {
    assert.equal(phoneStart(input, workspace), undefined);
    assert.equal(phoneStart(input, workspace, { ...workspace }), undefined);
    assert.equal(phoneStart(input, undefined, workspace), undefined);
    const result = phoneStart(input, workspace, workspace);
    assert.deepEqual(result, {
      ...input,
      model: { scope: "workspace", allowPrivate: true },
    });
    assert.ok(transcriptionModel.safeParse(result?.model).success);
    assert.equal(phoneStart(input, workspace), undefined);
    assert.deepEqual(phoneStart(room, workspace, workspace)?.model, {
      scope: "workspace",
    });
  }
});

test("a paired Mac receives only the request and audience, even without an available phone model", () => {
  for (const isPrivate of [false, true]) {
    const request = { ...room, source: "mac", isPrivate } as const;
    assert.deepEqual(phoneStart(request, undefined), request);
    assert.deepEqual(
      phoneStart(
        { ...request, file: new File([], "old.wav") },
        workspace,
        workspace,
      ),
      request,
    );
  }
});

test("only a configured fallback is mentioned and the model description never repeats the model name", () => {
  const purpose =
    "Gets the text to correct errors, group topics and write first-person replies.";
  assert.equal(modelDescription(workspace), purpose);
  assert.equal(modelDescription({ ...workspace, hasFallback: false }), purpose);
  assert.equal(
    modelDescription({ ...workspace, hasFallback: true }),
    `${purpose} If it isn’t available, another workspace model is used.`,
  );
});

function recording(overrides: Partial<TranscriptionState> = {}) {
  const state: TranscriptionState = {
    ...room,
    phase: "recording",
    rootId: "current",
    elapsedMs: 1000,
    turns: [],
    model: { scope: "workspace" },
    ...overrides,
  };
  const calls: unknown[][] = [];
  const client = {
    snapshot: () => ({ ...state }),
    async setPrivate(...args: [boolean, true?]) {
      const [value, allowPrivate] = args;
      calls.push(["private", ...args]);
      state.isPrivate = value;
      if (allowPrivate) state.model = { scope: "workspace", allowPrivate };
    },
    async stop() {
      calls.push(["stop"]);
    },
  };
  return { state, calls, client };
}

test("live workspace consent is explicit, retained for one recording and separate from Stop", async () => {
  const { state, client, calls } = recording();
  assert.equal(needsPhoneConsent(state, "stop"), false);
  assert.equal(needsPhoneConsent(state, "private"), true);
  await applyRecordingAction(client, "current", "private");
  assert.deepEqual(calls, []);
  assert.equal(state.isPrivate, false);
  await applyRecordingAction(client, "current", "private", true);
  assert.deepEqual(calls, [["private", true, true]]);
  await applyRecordingAction(client, "current", "public");
  assert.equal(needsPhoneConsent(state, "private"), false);
  await applyRecordingAction(client, "current", "private");
  await applyRecordingAction(client, "current", "stop");
  assert.deepEqual(calls.slice(1), [
    ["private", false],
    ["private", true],
    ["stop"],
  ]);
  assert.equal(needsPhoneConsent(recording().state, "private"), true);
});

test("a recovered private Stop waits for a saved grant on the same recording", async () => {
  const paused = {
    phase: "paused",
    isPrivate: true,
    cannotResume: true,
  } as const;
  const { state, client, calls } = recording(paused);
  assert.equal(privacyLocked(state), true);
  assert.equal(needsPhoneConsent(state, "stop"), true);
  await applyRecordingAction(client, "current", "public");
  await applyRecordingAction(client, "current", "stop");
  await applyRecordingAction(client, "previous", "stop", true);
  assert.deepEqual(calls, []);
  await applyRecordingAction(client, "current", "stop", true);
  assert.deepEqual(calls, [["private", true, true], ["stop"]]);
  for (const change of [
    { rootId: "next" },
    { phase: "idle" },
    { model: undefined },
    { isPrivate: false },
  ]) {
    const stale = recording(paused);
    const save = stale.client.setPrivate;
    stale.client.setPrivate = async (...args) => {
      await save(...args);
      Object.assign(stale.state, change);
    };
    await applyRecordingAction(stale.client, "current", "stop", true);
    assert.deepEqual(stale.calls, [["private", true, true]]);
  }
  const rejected = recording(paused);
  rejected.client.setPrivate = async () => {
    throw new Error("Write failed");
  };
  await assert.rejects(
    applyRecordingAction(rejected.client, "current", "stop", true),
    /Write failed/,
  );
  assert.deepEqual(rejected.calls, []);
});

test("a phone may narrow a remote audience but cannot grant, unlock, or infer Mac consent", async () => {
  const { state, client, calls } = recording({
    source: "mac",
    model: undefined,
  });
  assert.equal(needsPhoneConsent(state, "private"), false);
  await applyRecordingAction(client, "current", "private");
  assert.equal(privacyLocked(state), true);
  await applyRecordingAction(client, "current", "public");
  await applyRecordingAction(client, "current", "stop");
  assert.deepEqual(calls, [["private", true], ["stop"]]);
  const stop = { ...state, phase: "stopping" } as const;
  assert.equal(waitingForMacConsent(stop), false);
  const confirmed = { ...stop, awaitingMacConsent: true };
  assert.equal(waitingForMacConsent(confirmed), true);
  for (const phase of [
    "recording",
    "paused",
    "pending",
    "idle",
    "error",
  ] as const)
    assert.equal(waitingForMacConsent({ ...confirmed, phase }), false);
  assert.equal(waitingForMacConsent({ ...confirmed, source: "room" }), false);
  assert.equal(waitingForMacConsent({ ...confirmed, isPrivate: false }), false);
  assert.equal(
    waitingForMacConsent({ ...confirmed, awaitingMacConsent: false }),
    false,
  );
});

test("only the authorized recorder sees the failed workspace alias and remote jobs stay on their device", () => {
  const post: TranscriptionPost = {
    rootId: "failed",
    source: "room",
    durationMs: 1000,
    speakerCount: 1,
    status: "failed",
    revision: 1,
    canManage: true,
    error: "The selected model couldn't organize this conversation.",
    modelFailure: { scope: "workspace", name: "Pinned writer" },
  };
  assert.deepEqual(recordingFailure(post, true), {
    reason: "Pinned writer didn’t respond.",
    retry: true,
  });
  assert.deepEqual(recordingFailure(post, false), {
    reason: post.error,
    retry: false,
  });
  assert.deepEqual(recordingFailure({ ...post, canManage: false }, true), {
    reason: post.error,
    retry: false,
  });
  assert.deepEqual(
    recordingFailure({ ...post, modelFailure: undefined }, true),
    { reason: post.error, retry: true },
  );
  for (const status of [
    "receiving",
    "separating",
    "organizing",
    "ready",
  ] as const)
    assert.equal(recordingFailure({ ...post, status }, true), undefined);
  for (const source of ["mac", "call"] as const)
    for (const scope of ["workspace", "personal"] as const)
      assert.deepEqual(
        recordingFailure(
          { ...post, source, modelFailure: { scope, name: "Only on Mac" } },
          true,
        ),
        {
          reason: "Try again on the device that recorded this conversation.",
          retry: false,
        },
      );
});
