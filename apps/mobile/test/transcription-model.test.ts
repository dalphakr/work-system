import assert from "node:assert/strict";
import test from "node:test";
import type {
  RecordingSelection,
  TranscriptionState,
} from "@work-system/protocol/transcription-client";
import {
  type TranscriptionPost,
  transcriptionModel,
} from "@work-system/protocol/transcriptions";
import { duration } from "../src/transcription.ts";
import {
  applyRecordingAction,
  confirmedModel,
  displayedModel,
  isRecordingPlaceholder,
  modelDescription,
  modelKey,
  needsPhoneConsent,
  phoneModels,
  phoneStart,
  privacyLocked,
  recordingFailure,
  repeatedStop,
  waitingForMacConsent,
} from "../src/transcription-model.ts";
import {
  PhoneRecordings,
  recordingNotice,
} from "../src/transcription-selection.ts";

const room = {
  source: "room",
  channelId: "channel",
  isPrivate: false,
} as const;
const workspace = { name: "Writer", selectionKey: "opaque-1" };
const premium = {
  name: "Writer",
  selectionKey: "opaque-2",
  costNotice: "premium",
} as const;
const personal = {
  name: "Personal writer",
  aiModelId: "df56785f-2324-4385-a719-21fd59a6037d",
  modelId: "provider/name",
  costNotice: "unpriced",
} as const;
const options = {
  workspace,
  workspaceChoices: [workspace, premium],
  personal: [personal],
};

test("microphone, audio file and paired capture never select a model or grant permission", () => {
  const file = new File(["sample"], "meeting.wav");
  for (const isPrivate of [false, true]) {
    for (const source of ["room", "mac", "file"] as const) {
      const capture = { ...room, source, isPrivate };
      assert.deepEqual(phoneStart({ ...capture, file }), {
        ...capture,
        ...(source === "file" && { file }),
      });
    }
  }
  assert.equal(phoneStart({ ...room, source: "file" }), undefined);
  assert.equal(phoneStart({ ...room, source: "call" }), undefined);
});

test("the recommendation prefers an affordable route and never substitutes for an explicit model", () => {
  const list = phoneModels(options);
  assert.deepEqual(
    list.map((item) => item.scope),
    ["workspace", "workspace", "personal"],
  );
  assert.deepEqual(phoneModels({ workspace, personal: [] }), list.slice(0, 1));
  assert.equal(displayedModel([]), undefined);
  assert.equal(displayedModel([...list].reverse()), list[0]);
  const chosen = list[1];
  assert.ok(chosen);
  assert.equal(displayedModel(list, modelKey(chosen)), chosen);
  assert.equal(displayedModel(list.slice(0, 1), modelKey(chosen)), undefined);
  assert.equal(displayedModel(list.slice(1)), undefined);
  assert.equal(displayedModel([chosen]), chosen);
  assert.equal(displayedModel(list, undefined, premium.selectionKey), list[0]);
  const second = { ...workspace, selectionKey: "opaque-3" };
  const affordable = phoneModels({
    workspaceChoices: [workspace, second],
    personal: [],
  });
  assert.equal(
    displayedModel(affordable, undefined, second.selectionKey),
    affordable[1],
  );
});

test("Organize binds only visible routing fields with separate private and cost grants", () => {
  const [normal, expensive, local] = phoneModels(options);
  assert.ok(normal && expensive && local);
  const specific = { scope: "workspace", selectionKey: workspace.selectionKey };
  assert.deepEqual(confirmedModel(normal, false), specific);
  assert.deepEqual(confirmedModel(normal, true), {
    ...specific,
    allowPrivate: true,
  });
  for (const isPrivate of [false, true]) {
    assert.deepEqual(confirmedModel(expensive, isPrivate), {
      scope: "workspace",
      selectionKey: premium.selectionKey,
      ...(isPrivate && { allowPrivate: true }),
      confirmedCost: true,
    });
    assert.deepEqual(confirmedModel(local, isPrivate), {
      scope: "personal",
      aiModelId: personal.aiModelId,
      modelId: personal.modelId,
      confirmedCost: true,
    });
    for (const model of phoneModels(options)) {
      assert.ok(
        transcriptionModel.safeParse(confirmedModel(model, isPrivate)).success,
      );
    }
  }
});

test("a tap on the former Stop location cannot send a restored draft", () => {
  const stop = { detail: 1, clientX: 348, clientY: 810 };
  assert.ok(repeatedStop(stop, { ...stop, clientX: 357, clientY: 813 }));
  assert.ok(repeatedStop(stop, { ...stop, detail: 2 }));
  assert.equal(repeatedStop(stop, { ...stop, clientY: 675 }), false);
  const key = { detail: 0, clientX: 0, clientY: 0 };
  assert.ok(repeatedStop(key, key));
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

test("privacy changes and Stop do not ask for a model on unbound recordings", async () => {
  const { client, calls, state } = recording({ model: undefined });
  assert.equal(needsPhoneConsent(state, "private"), false);
  await applyRecordingAction(client, "current", "private");
  assert.equal(needsPhoneConsent(state, "stop"), false);
  await applyRecordingAction(client, "other", "stop");
  const stop = applyRecordingAction(client, "current", "stop");
  assert.deepEqual(calls, [["private", true], ["stop"]]);
  await stop;
});

test("legacy live workspace consent is retained only for its original recording", async () => {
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
    "selecting",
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

function recorderFixture() {
  const { state } = recording({ model: undefined });
  const original = { rootId: "current", channelId: "channel", isPrivate: true };
  let selection: ((value: RecordingSelection) => void) | undefined;
  let posted: ((rootId: string, channelId: string) => void) | undefined;
  let saved: RecordingSelection | undefined = original;
  const calls: unknown[][] = [];
  const client = {
    snapshot: () => state,
    subscribeSelection(callback: typeof selection) {
      selection = callback;
      return () => {
        selection = undefined;
      };
    },
    subscribePosted(callback: typeof posted) {
      posted = callback;
      return () => {
        posted = undefined;
      };
    },
    async getSelection(id: string) {
      return saved?.rootId === id ? saved : undefined;
    },
    async organize(...args: unknown[]) {
      calls.push(args);
      saved = undefined;
    },
  };
  const preferences: [boolean, string][] = [];
  const records = new PhoneRecordings(
    client,
    (id) => calls.push(["models", id]),
    (isPrivate, key) => preferences.push([isPrivate, key]),
  );
  const disconnect = records.listen();
  return {
    client,
    records,
    calls,
    state,
    original,
    preferences,
    disconnect,
    stop: () => selection?.(original),
    posted: () => posted?.(original.rootId, original.channelId),
    restore: () => {
      saved = original;
    },
    current: () => records.snapshot().get(original.rootId),
  };
}

test("Stop and file import synchronously expose the local root and preserve the choice across delivery", async () => {
  for (const source of ["room", "file"] as const) {
    const fixture = recorderFixture();
    const { records, calls, state, current } = fixture;
    const [normal, expensive] = phoneModels(options);
    assert.ok(normal && expensive);
    state.source = source;
    let resolve: () => void = () => assert.fail("missing read");
    const slow = new Promise<undefined>((done) => {
      resolve = () => done(undefined);
    });
    fixture.client.getSelection = () => slow;
    fixture.stop();
    const first = current();
    assert.equal(first?.local?.status, "selecting");
    assert.equal(first.local?.source, source);
    assert.equal(first.isPrivate, true);
    state.phase = "idle";
    fixture.posted();
    records.choose("current", expensive);
    records.delivered("current");
    assert.equal(current()?.local, undefined);
    assert.equal(current()?.chosen, modelKey(expensive));
    await records.organize(first, normal);
    assert.deepEqual(calls, []);
    const shown = current();
    assert.ok(shown);
    const queued = records.organize(shown, expensive);
    assert.equal(current()?.phase, "saving");
    await records.organize(shown, expensive);
    assert.deepEqual(calls, [["current", confirmedModel(expensive, true)]]);
    resolve();
    await queued;
    assert.equal(current()?.phase, "queued");
    fixture.disconnect();
    assert.equal(current(), undefined);
  }
});

test("a restored or rejected recording can be organized again only by explicit action", async () => {
  const fixture = recorderFixture();
  const { records, calls, current } = fixture;
  await records.refresh("current");
  const shown = current();
  const [choice] = phoneModels(options);
  assert.ok(shown && choice);
  assert.equal(shown.phase, "selecting");
  assert.deepEqual(calls, []);
  await records.organize(shown, choice);
  assert.equal(current()?.phase, "queued");
  fixture.restore();
  fixture.posted();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(current()?.phase, "selecting");
  assert.equal(current()?.chosen, modelKey(choice));
  assert.deepEqual(calls, [
    ["current", confirmedModel(choice, true)],
    ["models", "channel"],
  ]);
  fixture.disconnect();
});

test("a failed local write restores the choice and a stale session cannot send it", async () => {
  const fixture = recorderFixture();
  fixture.stop();
  const choice = displayedModel(phoneModels(options));
  const first = fixture.current();
  assert.ok(first && choice);
  fixture.client.organize = async () => {
    throw new Error("Save failed");
  };
  await fixture.records.organize(first, choice);
  const failed = fixture.current();
  assert.ok(failed?.error instanceof Error);
  assert.equal(failed.error.message, "Save failed");
  assert.equal(failed.phase, "selecting");
  fixture.disconnect();
  fixture.client.organize = async () => {
    assert.fail("stale recording");
  };
  await fixture.records.organize(failed, choice);
});

test("paired Stop never creates a phone picker", () => {
  const fixture = recorderFixture();
  fixture.state.source = "mac";
  fixture.stop();
  assert.equal(fixture.current(), undefined);
  fixture.disconnect();
});

test("legacy timestamps never block a retained recording or authorize its model", async () => {
  const fixture = recorderFixture();
  Object.assign(fixture.original, { expires: Date.now() - 1 });
  fixture.stop();
  await fixture.records.refresh("current");
  const entry = fixture.current();
  assert.equal(entry?.phase, "selecting");
  assert.ok(entry.local);
  assert.equal(recordingNotice(entry.local, true, entry, true), undefined);
  const choice = displayedModel(phoneModels(options));
  assert.ok(choice);
  assert.deepEqual(fixture.calls, []);
  await fixture.records.organize(entry, choice);
  assert.deepEqual(fixture.calls, [["current", confirmedModel(choice, true)]]);
  assert.equal(fixture.current()?.phase, "queued");
  fixture.disconnect();
});

test("a removed recording cannot be organized from a stale selection", async () => {
  const fixture = recorderFixture();
  fixture.stop();
  const entry = fixture.current();
  const choice = displayedModel(phoneModels(options));
  assert.ok(entry && choice);
  fixture.client.getSelection = async () => undefined;
  await fixture.records.refresh(entry.rootId);
  assert.equal(fixture.current(), undefined);
  await fixture.records.organize(entry, choice);
  assert.deepEqual(fixture.calls, []);
  fixture.disconnect();
});

test("only the fixed pending root text disappears, including on failure", () => {
  const fixture = recorderFixture();
  fixture.stop();
  const meta = fixture.current()?.local;
  assert.ok(meta);
  const row = {
    id: meta.rootId,
    body: "Transcribed conversation",
    transcription: meta,
  };
  for (const status of [
    "selecting",
    "receiving",
    "separating",
    "organizing",
    "failed",
  ] as const) {
    const post: Parameters<typeof isRecordingPlaceholder>[0] = {
      ...row,
      transcription: { ...meta, status },
    };
    assert.equal(isRecordingPlaceholder(post), true);
    assert.equal(
      isRecordingPlaceholder({ ...post, body: "A real title" }),
      false,
    );
  }
  assert.equal(
    isRecordingPlaceholder({
      ...row,
      transcription: { ...meta, status: "ready" },
    }),
    false,
  );
  assert.equal(isRecordingPlaceholder({ ...row, id: "reply" }), false);
  assert.equal(
    isRecordingPlaceholder({ ...row, transcription: undefined }),
    false,
  );
  fixture.disconnect();
});

test("an offline recovery survives idle and never reuses an unrelated pending recording", async () => {
  const fixture = recorderFixture();
  fixture.state.phase = "pending";
  await fixture.records.refresh("current");
  fixture.state.phase = "idle";
  fixture.posted();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(fixture.current()?.local?.status, "selecting");
  assert.equal(fixture.current()?.isPrivate, true);
  fixture.records.delivered("current");
  assert.equal(fixture.current()?.local, undefined);
  assert.equal(fixture.current()?.phase, "selecting");
  assert.deepEqual(fixture.calls, []);
  fixture.disconnect();

  const another = recorderFixture();
  another.state.phase = "pending";
  another.state.rootId = "unrelated";
  await another.records.refresh("current");
  assert.equal(another.current()?.local, undefined);
  another.disconnect();
});

test("only explicit Organize remembers an economical workspace route and never its grants", async () => {
  for (const model of phoneModels(options)) {
    const fixture = recorderFixture();
    fixture.stop();
    fixture.records.choose("current", model);
    assert.deepEqual(fixture.preferences, []);
    const shown = fixture.current();
    assert.ok(shown);
    await fixture.records.organize(shown, model);
    assert.deepEqual(
      fixture.preferences,
      model.scope === "workspace" && !model.costNotice
        ? [[true, model.selectionKey]]
        : [],
    );
    fixture.disconnect();
  }
});

test("a late change to private invalidates the public action and cost approval cannot carry over", async () => {
  const fixture = recorderFixture();
  const [, paid] = phoneModels(options);
  assert.ok(paid);
  fixture.original.isPrivate = false;
  fixture.stop();
  fixture.records.choose("current", paid);
  const earlier = fixture.current();
  assert.ok(earlier && !earlier.isPrivate);
  fixture.client.getSelection = async () => ({
    ...fixture.original,
    isPrivate: true,
  });
  await fixture.records.refresh("current");
  const updated = fixture.current();
  assert.ok(updated?.isPrivate);
  await fixture.records.organize(earlier, paid);
  assert.deepEqual(fixture.calls, []);
  fixture.client.getSelection = async () => undefined;
  await Promise.all([
    fixture.records.organize(updated, paid),
    fixture.records.organize(updated, paid),
  ]);
  assert.deepEqual(fixture.calls, [
    [
      "current",
      {
        scope: "workspace",
        selectionKey: "opaque-2",
        allowPrivate: true,
        confirmedCost: true,
      },
    ],
  ]);
  assert.deepEqual(fixture.preferences, []);
  fixture.disconnect();
});

test("a removed recording or a different route with the same display name cannot use an old confirmation", async () => {
  const fixture = recorderFixture();
  const [standard, paid] = phoneModels(options);
  assert.ok(standard && paid);
  fixture.stop();
  fixture.records.choose("current", standard);
  const displayed = fixture.current();
  assert.ok(displayed);
  await fixture.records.organize(displayed, paid);
  fixture.client.getSelection = async () => undefined;
  await fixture.records.refresh("current");
  await fixture.records.organize(displayed, standard);
  assert.equal(fixture.current(), undefined);
  assert.deepEqual(fixture.calls, []);
  assert.deepEqual(fixture.preferences, []);
  fixture.disconnect();
});

test("a single unpriced workspace target is disclosed and confirmed only on Organize", async () => {
  const fixture = recorderFixture();
  const model = displayedModel(
    phoneModels({
      workspace: { ...workspace, costNotice: "unpriced" },
      personal: [],
    }),
  );
  assert.equal(model?.costNotice, "unpriced");
  fixture.original.isPrivate = false;
  fixture.stop();
  const displayed = fixture.current();
  assert.ok(displayed);
  assert.deepEqual(fixture.calls, []);
  await fixture.records.organize(displayed, model);
  assert.deepEqual(fixture.calls, [
    [
      "current",
      {
        scope: "workspace",
        selectionKey: workspace.selectionKey,
        confirmedCost: true,
      },
    ],
  ]);
  assert.deepEqual(fixture.preferences, []);
  fixture.disconnect();
});

test("the offline notice needs a confirmed local queue and never identifies the model to another viewer", async () => {
  const fixture = recorderFixture();
  const choice = displayedModel(phoneModels(options));
  assert.ok(choice);
  fixture.stop();
  const shown = fixture.current();
  const post = shown?.local;
  assert.ok(shown && post);
  assert.equal(recordingNotice(post, true, shown, true), undefined);
  const action = fixture.records.organize(shown, choice);
  assert.equal(recordingNotice(post, true, fixture.current(), true), undefined);
  await action;
  fixture.records.delivered(post.rootId);
  const queued = fixture.current();
  assert.ok(queued);
  assert.equal(recordingNotice(post, true, queued, true)?.name, choice.name);
  assert.equal(
    recordingNotice(post, true, { ...queued, queuedName: undefined }, true)
      ?.name,
    "the selected model",
  );
  assert.equal(recordingNotice(post, true, queued, false), undefined);
  assert.equal(recordingNotice(post, false, queued, true), undefined);
  assert.equal(recordingNotice(post, true, undefined, true), undefined);
  for (const other of [
    { ...post, canManage: false },
    { ...post, rootId: "another" },
    { ...post, source: "mac" as const },
    { ...post, status: "receiving" as const },
    { ...post, status: "organizing" as const },
    { ...post, status: "ready" as const },
  ])
    assert.equal(recordingNotice(other, true, queued, true), undefined);
  fixture.restore();
  await fixture.records.refresh(post.rootId);
  assert.equal(fixture.current()?.queuedName, undefined);
  assert.equal(recordingNotice(post, true, fixture.current(), true), undefined);
  fixture.disconnect();
});

test("failed posts do not reuse a queued model or override current server permissions", () => {
  const fixture = recorderFixture();
  fixture.stop();
  const entry = fixture.current();
  assert.ok(entry?.local);
  const queued = {
    ...entry,
    phase: "queued" as const,
    queuedName: "Local writer",
  };
  for (const canManage of [false, true]) {
    const failed: TranscriptionPost = {
      ...entry.local,
      status: "failed" as const,
      canManage,
      error: "The recording expired before a model was selected.",
    };
    assert.equal(recordingNotice(failed, true, queued, true), undefined);
    assert.equal(recordingNotice(failed, false, undefined, false), undefined);
    assert.equal(recordingFailure(failed, false)?.retry, false);
    assert.equal(recordingFailure(failed, true)?.retry, canManage);
    const disconnected = {
      ...failed,
      error: "The recording device disconnected. Retry on that device.",
    };
    assert.equal(recordingNotice(disconnected, true, queued, true), undefined);
    assert.equal(recordingFailure(disconnected, true)?.retry, canManage);
  }
  fixture.disconnect();
});

test("a partial recording keeps the warning while the post arrives and the recorder changes models", async () => {
  const fixture = recorderFixture();
  fixture.state.incomplete = true;
  fixture.state.elapsedMs = 500;
  fixture.stop();
  const first = fixture.current();
  assert.equal(first?.incomplete, true);
  assert.ok(first.local);
  assert.equal(duration(first.local.durationMs), "<1 s");
  fixture.state.phase = "idle";
  fixture.state.incomplete = undefined;
  const [standard, paid, personalChoice] = phoneModels(options);
  assert.ok(standard && paid && personalChoice);
  fixture.records.choose("current", standard);
  fixture.records.delivered("current");
  await fixture.records.refresh("current");
  assert.equal(fixture.current()?.local, undefined);
  for (const model of [paid, personalChoice]) {
    fixture.records.choose("current", model);
    const saved = fixture.current();
    assert.equal(saved?.incomplete, true);
    const displayed = displayedModel(phoneModels(options), saved.chosen);
    assert.ok(displayed);
    assert.equal(displayed.costNotice, model.costNotice);
    assert.equal(
      modelDescription(displayed, "TeamName"),
      model.scope === "workspace"
        ? "Writer, TeamName workspace, Higher cost"
        : "Personal writer, Personal, Cost unknown",
    );
  }
  assert.deepEqual(fixture.calls, []);
  fixture.disconnect();
});

test("a partial flag first received on delivery or from a saved selection survives reopening", async () => {
  const acknowledged = recorderFixture();
  acknowledged.stop();
  acknowledged.records.delivered("current", true);
  await acknowledged.records.refresh("current");
  assert.equal(acknowledged.current()?.incomplete, true);
  acknowledged.disconnect();

  const restored = recorderFixture();
  restored.client.getSelection = async () => ({
    ...restored.original,
    incomplete: true,
  });
  await restored.records.refresh("current");
  assert.equal(restored.current()?.incomplete, true);
  assert.deepEqual(restored.calls, []);
  restored.disconnect();
});

test("only positive durations under a second use the less-than label", () => {
  assert.equal(duration(0), "0 s");
  assert.equal(duration(1), "<1 s");
  assert.equal(duration(999), "<1 s");
  assert.equal(duration(1000), "1 s");
  assert.equal(duration(61000), "1 min 1 s");
});

test("same-name models disclose the recipient without a redundant sentence", () => {
  const name = "Writer";
  assert.equal(
    modelDescription({ name, scope: "workspace" }, "TeamName"),
    "Writer, TeamName workspace",
  );
  assert.equal(
    modelDescription({ name, scope: "personal" }, "TeamName"),
    "Writer, Personal",
  );
});
