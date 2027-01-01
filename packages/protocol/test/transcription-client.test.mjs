import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { transcriptionClient } from "../src/transcription-client.ts";
import {
  organizerBatchStart,
  parseOrganizerPrompt,
} from "../src/transcription-organizer.ts";
import {
  DevicePublisher,
  storageScope,
} from "../src/transcription-publisher.ts";
import {
  appendPart,
  endRecording,
  forgetMeeting,
  openMeeting,
  readClip,
  recordingArchive,
  savedMeetings,
  saveMeeting,
  setRecordingPreference,
} from "../src/transcription-vault.ts";
import { transcriptionCommands as commands } from "../src/transcriptions.ts";

const account = { workspaceId: "test-workspace", memberId: "test-recorder" };
const personal = {
  scope: "personal",
  aiModelId: crypto.randomUUID(),
  modelId: "fixture/personal",
};
const workspace = {
  scope: "workspace",
  selectionKey: "route",
  allowPrivate: true,
};
const plan = {
  title: "Inventory and schedule",
  topics: [
    [0, "Inventory", [0, 1, 2, 4]],
    [1, "Schedule", [3]],
  ],
  edits: [
    [3, "Friday at 3", "Tuesday at 4"],
    [4, "inventry", "inventory"],
  ],
  speakers: [[2, 0, 0]],
};
const source = [
  ["s1", "I will prepare the inventory."],
  ["s2", "Can you check the inventory in the storage room?"],
  ["s2", "Yes, I can check it."],
  ["s2", "The schedule is Friday at 3."],
  ["s1", "Correction. I won't send the inventry until approval."],
].map(([speaker, text], i) => ({
  speaker,
  text,
  ...(i === 3 && { uncertain: true }),
  startMs: i * 1000,
  endMs: i * 1000 + 950,
}));

// Supply final device text, including plausible but incorrect local topic
// guesses. The real composer and command schemas run on both model routes.
async function fixture(t, model = personal) {
  const rows = new Map();
  const calls = [];
  const errors = [];
  const events = [];
  let status = "receiving";
  let enabled = false;
  const host = {
    async vault({ op, id, meta, deleteAfterOrganizing }) {
      if (op === "list")
        return { rows: [...rows.values()], deleteAfterOrganizing: enabled };
      if (op === "retention") {
        enabled = deleteAfterOrganizing;
        return { deleteAfterOrganizing: enabled };
      }
      if (op === "forget") rows.delete(id);
      else if (op === "save") rows.set(id, meta);
      else if (op === "read") return { chunks: [] };
      else assert.fail(op);
      return {};
    },
  };
  Object.defineProperty(globalThis, "workSystemTranscription", {
    value: host,
    configurable: true,
  });
  t.after(() => Reflect.deleteProperty(globalThis, "workSystemTranscription"));
  const controls = {
    reset(next = "failed") {
      status = next;
    },
    async reopen() {},
    async model() {
      return { text: JSON.stringify(plan) };
    },
    async advance(input) {
      return input.status;
    },
    async complete() {
      return "ready";
    },
  };
  const options = {
    ...account,
    platform: "mac",
    async personalModel(input, signal) {
      calls.push({ route: "personal", input, signal });
      return controls.model(input, signal);
    },
    async command(def, raw, signal) {
      const input = def.input.parse(raw);
      const { rootId } = input;
      events.push([def.name, input]);
      if (def === commands.check) return { allowed: true };
      if (def === commands.models)
        return (
          controls.choices ?? {
            personal: [
              {
                name: "Private",
                modelId: personal.modelId,
                aiModelId: personal.aiModelId,
              },
            ],
          }
        );
      if (def === commands.organize) {
        calls.push({ route: "workspace", input, signal });
        return controls.model(input, signal);
      }
      if (def === commands.advance) status = await controls.advance(input);
      else if (def === commands.complete)
        status = await controls.complete(input);
      else if (def === commands.retry) {
        status = "receiving";
        return def.output.parse({ rootId });
      } else if (def === commands.create) await controls.reopen(input);
      else assert.fail(def.name);
      return def.output.parse({ rootId, status });
    },
  };
  const engine = {
    async resetForFinal() {},
    async recognize() {
      return source;
    },
    async organize(turns) {
      return {
        title: "Discard local title",
        turns: turns.map((turn) => ({
          ...turn,
          topic: 92,
          body: "Discard local edit",
        })),
      };
    },
    dispose() {},
  };
  const publisher = new DevicePublisher(
    options,
    (_, error) => {
      if (error) errors.push(error);
    },
    () => {},
  );
  t.after(() => publisher.dispose());
  await setImmediate();
  const row = await openMeeting({
    scope: storageScope(options),
    language: "en-US",
    id: crypto.randomUUID(),
    channelId: "planning",
    source: "room",
    isPrivate: true,
  });
  row.durationMs = 5000;
  await endRecording(row);
  if (model) {
    // These fixtures exercise previously committed selections and retries.
    row.model = Object.freeze({ ...model });
    await saveMeeting(row);
  }
  const sent = (definition) =>
    events
      .filter(([name]) => name === definition.name)
      .map(([, input]) => input);
  return {
    controls,
    options,
    publisher,
    engine,
    row,
    calls,
    errors,
    rows,
    events,
    sent,
    publish: () => publisher.publish(row, false, engine),
  };
}

test("personal composition keeps the exact Mac selection and delivers only the model plan", async (t) => {
  const choice = { ...personal };
  const f = await fixture(t, choice);
  choice.modelId = "a new default";
  const [restored] = await savedMeetings(f.row.scope);
  assert.deepEqual(restored.model, personal);
  assert.ok(Object.isFrozen(restored.model));
  await f.publisher.publish(restored, false, f.engine);
  assert.equal(f.errors.length, 0);
  assert.deepEqual(
    f.events.map(([name]) => name),
    [
      commands.create.name,
      commands.advance.name,
      commands.advance.name,
      commands.complete.name,
    ],
  );
  assert.deepEqual(
    f.sent(commands.advance).map((x) => x.status),
    ["separating", "organizing"],
  );
  assert.deepEqual(f.sent(commands.create)[0].model, personal);
  assert.equal(f.calls.length, 1);
  const [{ route, input }] = f.calls;
  assert.equal(route, "personal");
  const { batch, ...binding } = input;
  assert.deepEqual(binding, {
    expectedWorkspaceId: account.workspaceId,
    expectedMemberId: account.memberId,
    rootId: f.row.id,
    aiModelId: personal.aiModelId,
    modelId: personal.modelId,
  });
  assert.equal(parseOrganizerPrompt(batch), batch);
  assert.doesNotMatch(
    batch,
    /Discard local|test-recorder|test-workspace|pcm|embedding/,
  );
  const [{ result }] = f.sent(commands.complete);
  assert.equal(result.title, plan.title);
  assert.deepEqual(
    result.turns.map((x) => x.topic),
    [0, 0, 0, 1, 0],
  );
  assert.equal(result.turns[2].speaker, "s1");
  assert.equal(result.turns[2].originalSpeaker, "s2");
  assert.equal(
    result.turns[3].body ?? result.turns[3].text,
    "The schedule is Friday at 3.",
  );
  assert.equal(
    result.turns[4].body,
    "Correction. I won't send the inventory until approval.",
  );
  assert.deepEqual(
    result.turns.map(
      ({ text, startMs, endMs, speaker, originalSpeaker, uncertain }) => ({
        text,
        startMs,
        endMs,
        speaker: originalSpeaker ?? speaker,
        ...(uncertain && { uncertain }),
      }),
    ),
    source,
  );
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("model failure never publishes local guesses and retries the same route after reauthorization", async (t) => {
  const f = await fixture(t, workspace);
  f.controls.model = async () => ({ text: "{}" });
  await f.publish();
  assert.equal(f.sent(commands.complete).length, 0);
  assert.equal(f.sent(commands.advance).at(-1).reason, "model");
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "failed");
  assert.doesNotMatch(f.rows.get(f.row.id), /Inventory|INPUT=|Discard local/);
  f.controls.model = async () => ({ text: JSON.stringify(plan) });
  await f.publisher.retry(f.row.id);
  assert.equal(f.sent(commands.retry).length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
  for (const { route, input } of f.calls) {
    assert.equal(route, "workspace");
    assert.deepEqual(input, {
      ...account,
      rootId: f.row.id,
      batch: parseOrganizerPrompt(input.batch),
    });
  }
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("a missing personal adapter never falls back to the workspace", async (t) => {
  const f = await fixture(t);
  f.options.personalModel = undefined;
  await f.publish();
  assert.equal(f.calls.length, 0);
  assert.equal(f.sent(commands.advance).at(-1).reason, "model");
  assert.equal(f.sent(commands.complete).length, 0);
  assert.deepEqual(JSON.parse(f.rows.get(f.row.id)).model, personal);
});

test("revocation during a slow model request aborts it and archives the recording", async (t) => {
  const f = await fixture(t);
  let pulse;
  t.mock.method(globalThis, "setInterval", (fn, ms) => {
    assert.equal(ms, 30_000);
    pulse = fn;
  });
  const started = Promise.withResolvers();
  f.controls.model = async (_, signal) => {
    started.resolve(signal);
    return new Promise(() => {});
  };
  const pending = f.publish();
  const signal = await started.promise;
  f.controls.advance = async () => {
    throw Object.assign(new Error("Revoked"), { status: 403 });
  };
  pulse();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(f.sent(commands.advance).at(-1).status, "organizing");
  assert.equal(f.sent(commands.complete).length, 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("disposing during a model call cancels late delivery and keeps the sealed job for recovery", async (t) => {
  const f = await fixture(t, workspace);
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  f.controls.model = async (_, signal) => {
    started.resolve(signal);
    return response.promise;
  };
  const pending = f.publish();
  const signal = await started.promise;
  f.publisher.dispose();
  response.resolve({ text: JSON.stringify(plan) });
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(f.sent(commands.complete).length, 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "processing");
});

test("a pending private job without consent cannot auto-post on recovery or manual retry", async (t) => {
  const f = await fixture(t);
  f.publisher.dispose();
  f.rows.set(
    f.row.id,
    JSON.stringify({
      ...f.row,
      model: { scope: "workspace", selectionKey: workspace.selectionKey },
    }),
  );
  const client = transcriptionClient(f.options);
  t.after(() => client.dispose());
  const list = await client.models("planning");
  assert.equal(list.personal[0].modelId, personal.modelId);
  await setImmediate();
  assert.equal(client.snapshot().phase, "paused");
  assert.match(client.snapshot().error, /private recording/);
  await assert.rejects(client.retry(f.row.id));
  await assert.rejects(client.setPrivate(false));
  await assert.rejects(client.setPrivate(true), /private recording/);
  await client.stop();
  await client.setPrivate(true, true);
  assert.deepEqual(client.snapshot().model, workspace);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "recording");
  assert.equal(f.sent(commands.create).length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.rows.size, 1);
  await client.discard();
  assert.equal(f.rows.size, 0);
});

test("a lost personal completion retries delivery once and cannot reuse a result under another binding", async (t) => {
  const f = await fixture(t);
  f.controls.complete = async () => {
    throw new TypeError("Lost response");
  };
  await f.publish();
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
  const saved = JSON.parse(f.rows.get(f.row.id));
  // Prior clients already have a billable reply bound to these exact bytes.
  const originalBinding = JSON.stringify([
    saved.scope,
    saved.channelId,
    saved.id,
    saved.isPrivate,
    saved.model,
    saved.stopPermit,
    saved.expires,
    saved.durationMs,
    saved.source,
    saved.language,
    saved.recordedAt,
    saved.incomplete,
  ]);
  assert.equal(f.publisher.waiting.get(saved.id).binding, originalBinding);
  await assert.rejects(
    f.publisher.publish({ ...saved, model: workspace }),
    /recording changed/,
  );
  assert.equal(f.sent(commands.create).length, 1);
  f.controls.complete = async () => "ready";
  await Promise.all([f.publisher.retry(f.row.id), f.publisher.retry(f.row.id)]);
  assert.equal(f.calls.length, 1);
  const attempts = f.sent(commands.complete);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

// Deterministic device text and adapter replies exercise real batch selection,
// prompt validation, retry, and publication without contacting any provider.
function meeting(f, count = 80) {
  const turns = Array.from({ length: count }, (_, index) => ({
    speaker: index % 2 ? "s2" : "s1",
    text: `I will check inventory item ${index} after approval.`,
    startMs: index * 4500,
    endMs: index * 4500 + 3000,
  }));
  f.row.durationMs = count * 4500;
  f.rows.set(f.row.id, JSON.stringify(f.row));
  f.engine.recognize = async (_, clip, from) =>
    turns.filter(
      (t) => t.startMs >= from && t.startMs < from + clip.length / 16,
    );
  const reply = async ({ batch }) => {
    const start = organizerBatchStart(batch);
    const ids = Array.from({ length: 40 }, (_, i) => start + i);
    return {
      text: JSON.stringify({
        title: start ? "" : "Inventory",
        topics: [[0, start ? "" : "Inventory", ids]],
        edits: [],
      }),
    };
  };
  const attempts = () =>
    f.calls.map(({ input }) => organizerBatchStart(input.batch));
  f.controls.model = reply;
  return { reply, turns, attempts };
}

test("an hour of speech resumes at batch 19 and reuses an earlier validated second answer", async (t) => {
  const f = await fixture(t);
  const { reply, turns, attempts } = meeting(f, 800);
  let retry = false;
  f.controls.model = async (input) => {
    const start = organizerBatchStart(input.batch);
    if (start === 80 && !retry) {
      retry = true;
      return { text: "invalid first answer" };
    }
    if (start === 720) return { text: "invalid last answer" };
    return reply(input);
  };
  await f.publish();
  assert.equal(f.row.durationMs, 3_600_000);
  assert.deepEqual(attempts(), [
    0,
    40,
    80,
    80,
    ...Array.from({ length: 15 }, (_, i) => (i + 3) * 40),
    720,
    720,
  ]);
  assert.notEqual(f.calls[2].input.batch, f.calls[3].input.batch);
  assert.equal(f.sent(commands.advance).at(-1).reason, "model");
  assert.equal(f.sent(commands.complete).length, 0);
  assert.doesNotMatch(
    f.rows.get(f.row.id),
    /INPUT=|inventory|topics|answer|digest/i,
  );
  f.controls.model = reply;
  const before = f.calls.length;
  await f.publisher.retry(f.row.id);
  assert.deepEqual(attempts().slice(before), [720, 760]);
  assert.equal(f.calls[before].input.batch, f.calls[before - 2].input.batch);
  assert.equal(f.sent(commands.create).length, 2);
  assert.equal(f.sent(commands.retry).length, 1);
  const [{ result }] = f.sent(commands.complete);
  assert.deepEqual(
    result.turns.map((t) => t.text),
    turns.map((t) => t.text),
  );
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

for (const status of ["failed", "receiving"]) {
  test(`a reset to ${status} after uncertain delivery requires a real final call, while the prefix survives`, async (t) => {
    const f = await fixture(t);
    const { attempts } = meeting(f);
    f.controls.complete = async () => {
      throw new TypeError("Lost receipt");
    };
    await f.publish();
    assert.deepEqual(attempts(), [0, 40]);
    f.controls.reset(status);
    f.controls.complete = async () => "ready";
    await f.publisher.retry(f.row.id);
    assert.deepEqual(attempts(), [0, 40, 40]);
    assert.equal(f.sent(commands.retry).length, status === "failed" ? 1 : 0);
    assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  });
}

test("a revoked root cannot reuse the prefix or invoke the remaining personal batch", async (t) => {
  const f = await fixture(t);
  const { reply, attempts } = meeting(f);
  f.controls.model = async (input) => {
    if (organizerBatchStart(input.batch))
      throw new Error("Provider interrupted");
    return reply(input);
  };
  await f.publish();
  f.controls.reopen = async () => {
    throw Object.assign(new Error("Denied"), { status: 403 });
  };
  await assert.rejects(f.publisher.retry(f.row.id), /access changed/);
  assert.deepEqual(attempts(), [0, 40]);
  assert.equal(f.sent(commands.complete).length, 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("a Mac authorization error with no HTTP status removes the prefix and cannot publish", async (t) => {
  const f = await fixture(t);
  const { reply, attempts } = meeting(f);
  f.controls.model = async (input) => {
    if (organizerBatchStart(input.batch))
      throw Object.assign(new Error("Access revoked"), { code: "forbidden" });
    return reply(input);
  };
  await f.publish();
  assert.deepEqual(attempts(), [0, 40]);
  assert.equal(f.sent(commands.complete).length, 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  await assert.rejects(f.publisher.retry(f.row.id), /Retry on the device/);
});

test("a reply arriving after the watchdog reset cannot finish the new attempt", async (t) => {
  const f = await fixture(t);
  const { reply, attempts } = meeting(f);
  let pulse;
  t.mock.method(globalThis, "setInterval", (fn) => {
    pulse = fn;
  });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  f.controls.model = async (input, signal) => {
    if (!organizerBatchStart(input.batch)) return reply(input);
    started.resolve(signal);
    return delayed.promise;
  };
  const publication = f.publish();
  const signal = await started.promise;
  const original = f.controls.advance;
  f.controls.advance = async () => "failed";
  pulse();
  await publication;
  assert.equal(signal.aborted, true);
  delayed.resolve(await reply(f.calls.at(-1).input));
  await setImmediate();
  assert.equal(f.sent(commands.complete).length, 0);
  f.controls.advance = original;
  f.controls.model = reply;
  await f.publisher.retry(f.row.id);
  assert.deepEqual(attempts(), [0, 40, 40]);
  assert.equal(f.sent(commands.complete).length, 1);
});

test("expired personal batches are cleared without removing a failed original", async (t) => {
  const f = await fixture(t);
  const { reply, attempts } = meeting(f);
  f.controls.model = async (input) => {
    if (organizerBatchStart(input.batch))
      throw new Error("Provider interrupted");
    return reply(input);
  };
  await f.publish();
  const checkpoint = f.publisher.waiting.get(f.row.id);
  assert.ok(checkpoint.prefix.batches.length);
  t.mock.method(Date, "now", () => checkpoint.until + 1);
  assert.equal(await f.publisher.getSelection(f.row.id), undefined);
  assert.deepEqual(attempts(), [0, 40]);
  assert.equal(f.publisher.waiting.size, 0);
  assert.equal(checkpoint.prefix, undefined);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "failed");
});

for (const kind of ["workspace", "replacement adapter", "new registration"]) {
  test(`${kind} does not replay responses in the client`, async (t) => {
    const f = await fixture(t, kind === "workspace" ? workspace : personal);
    const { reply, attempts } = meeting(f);
    f.controls.model = async (input) => {
      if (organizerBatchStart(input.batch))
        throw new Error("Provider interrupted");
      return reply(input);
    };
    await f.publish();
    const original = f.options.personalModel;
    if (kind === "replacement adapter")
      f.options.personalModel = (...args) => original(...args);
    if (kind === "new registration")
      f.options.registrationId = "different registration";
    f.controls.model = reply;
    await f.publisher.retry(f.row.id);
    assert.deepEqual(attempts(), [0, 40, 0, 40]);
    assert.equal(f.sent(commands.complete).length, 1);
    assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  });
}

test("a concurrent publisher yields the root and observes completion without disturbing the owner", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = await fixture(t, workspace);
  const { reply, attempts } = meeting(f, 120);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.controls.model = async (input) => {
    if (organizerBatchStart(input.batch) === 40) {
      entered.resolve();
      await release.promise;
    }
    return reply(input);
  };
  const owner = f.publish();
  await entered.promise;
  let overlaps = 0;
  const updates = [];
  const other = new DevicePublisher(
    {
      ...f.options,
      async command(def, input, signal) {
        if (def === commands.organize) {
          overlaps++;
          throw Object.assign(new Error("Occupied"), {
            code: "model_busy",
            status: 409,
          });
        }
        return f.options.command(def, input, signal);
      },
    },
    () => {},
    (row) => updates.push(row.id),
  );
  t.after(() => other.dispose());
  try {
    await other.publish({ ...f.row, state: "processing" }, false, f.engine);
    const before = f.sent(commands.advance).length;
    await other.retry(f.row.id);
    t.mock.timers.tick(2000);
    await setImmediate();
    assert.equal(overlaps, 1);
    assert.equal(f.sent(commands.advance).length, before);
    assert.equal(
      f.sent(commands.advance).some(({ status }) => status === "failed"),
      false,
    );
    assert.equal(f.sent(commands.retry).length, 0);
    assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "processing");
    assert.deepEqual(attempts(), [0, 40]);
  } finally {
    release.resolve();
  }
  await owner;
  const before = updates.length;
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(updates.length, before + 1);
  assert.deepEqual(attempts(), [0, 40, 80]);
  assert.equal(f.sent(commands.complete).length, 1);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("busy observers use bounded receipt checks without heartbeats or automatic retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const f = await fixture(t, workspace);
  f.controls.model = async () => {
    throw Object.assign(new Error("Occupied"), {
      code: "model_busy",
      status: 409,
    });
  };
  await f.publish();
  f.controls.reopen = async () => {
    throw new TypeError("Offline");
  };
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(180_000);
    await setImmediate();
  }
  t.mock.timers.tick(3_600_000);
  await setImmediate();
  await f.publish();
  assert.equal(f.sent(commands.create).length, 8);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(
    f.sent(commands.advance).map((r) => r.status),
    ["separating", "organizing"],
  );
  assert.equal(f.sent(commands.retry).length, 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "processing");
  f.controls.reopen = async () => {};
  f.controls.reset("ready");
  await f.publisher.retry(f.row.id);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.calls.length, 1);
});

test("a pending personal grant cannot be invalidated by another client", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const { reply, attempts } = meeting(f);
  f.controls.model = async (input) => {
    if (organizerBatchStart(input.batch))
      throw Object.assign(new Error("Another grant is pending"), {
        code: "conflict",
      });
    return reply(input);
  };
  await f.publish();
  f.controls.reset("failed");
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.deepEqual(attempts(), [0, 40]);
  assert.equal(f.sent(commands.retry).length, 0);
  assert.equal(
    f.sent(commands.advance).some(({ status }) => status === "failed"),
    false,
  );
  f.controls.model = reply;
  await f.publisher.retry(f.row.id);
  assert.equal(f.sent(commands.retry).length, 1);
  assert.deepEqual(attempts(), [0, 40, 40]);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
});

test("a genuine model rejection with the same HTTP status still reports failure", async (t) => {
  const f = await fixture(t, workspace);
  f.controls.model = async () => {
    throw Object.assign(new Error("Unavailable"), {
      code: "model_unavailable",
      status: 409,
    });
  };
  await f.publish();
  const failure = f.sent(commands.advance).at(-1);
  assert.equal(failure.status, "failed");
  assert.equal(failure.reason, "model");
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "failed");
});

test("a busy observer archives revoked work and stops checking", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  f.controls.model = async () => {
    throw Object.assign(new Error("Occupied"), { code: "model_busy" });
  };
  await f.publish();
  f.controls.reopen = async () => {
    throw Object.assign(new Error("Revoked"), { status: 403 });
  };
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.sent(commands.create).length, 2);
  t.mock.timers.tick(300_000);
  await setImmediate();
  assert.equal(f.sent(commands.create).length, 2);
});

test("disposing a busy observer cancels checks and leaves the job on the recorder", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  f.controls.model = async () => {
    throw Object.assign(new Error("Occupied"), { code: "model_busy" });
  };
  await f.publish();
  f.publisher.dispose();
  t.mock.timers.tick(300_000);
  await setImmediate();
  assert.equal(f.sent(commands.create).length, 1);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "processing");
});

test("browser storage keeps model consent sealed and restores it only in the original scope", async (t) => {
  // Use real Web Crypto and structured clones with isolated in-memory stores.
  const store = new Map();
  const tables = {
    meetings: store,
    archives: new Map(),
    retention: new Map(),
    audio: new Map(),
  };
  const request = (result) => {
    const operation = { result };
    queueMicrotask(() => operation.onsuccess());
    return operation;
  };
  const db = {
    transaction() {
      let aborted = false;
      const transaction = {
        abort() {
          aborted = true;
        },
        objectStore(name) {
          const rows = tables[name];
          const write = (row, key = row.id) =>
            rows.set(key, structuredClone(row));
          return {
            add: write,
            put: write,
            delete: (key) => rows.delete(key),
            get: (key) => request(structuredClone(rows.get(key))),
            getAll: () => request(structuredClone([...rows.values()])),
          };
        },
      };
      queueMicrotask(() =>
        queueMicrotask(() => {
          if (aborted) transaction.onabort?.();
          else transaction.oncomplete?.();
        }),
      );
      return transaction;
    },
  };
  Object.defineProperty(globalThis, "IDBKeyRange", {
    value: { bound: ([id]) => id },
    configurable: true,
  });
  Object.defineProperty(globalThis, "indexedDB", {
    value: { open: () => request(db) },
    configurable: true,
  });
  t.after(() => {
    db.onclose();
    Reflect.deleteProperty(globalThis, "indexedDB");
    Reflect.deleteProperty(globalThis, "IDBKeyRange");
  });
  const scope = storageScope({
    ...account,
    platform: "web",
    registrationId: "origin",
  });
  const row = await openMeeting({
    scope,
    source: "file",
    // Stale callers cannot preauthorize a capture.
    model: workspace,
    queuedModel: workspace,
    channelId: "planning",
    language: "en-US",
    id: crypto.randomUUID(),
    isPrivate: true,
  });
  const part = { track: "mic", startMs: 0, pcm: new Int16Array(16).fill(7) };
  await appendPart(row, part);
  await endRecording(row);
  // An old sealed envelope authenticates its numeric field even when the
  // wall clock is far beyond it.
  t.mock.method(Date, "now", () => row.expires + 90 * 86400000);
  const [pending] = await savedMeetings(scope);
  assert.equal(pending.expires, row.expires);
  assert.equal(pending.modelSelectionVersion, 1);
  assert.equal("model" in pending, false);
  assert.equal("queuedModel" in pending, false);
  await saveMeeting({ ...pending, queuedModel: workspace });
  assert.equal(store.get(row.id).queuedModel, undefined);
  const [queued] = await savedMeetings(scope);
  assert.deepEqual(queued.queuedModel, workspace);
  assert.equal("model" in queued, false);
  await saveMeeting({ ...pending, model: workspace });
  const raw = store.get(row.id);
  assert.equal(raw.key.extractable, false);
  assert.equal(raw.model, undefined);
  assert.equal(raw.isPrivate, undefined);
  assert.ok(raw.data instanceof ArrayBuffer);
  assert.deepEqual(await savedMeetings("other"), []);
  const [saved] = await savedMeetings(scope);
  assert.deepEqual(saved.model, workspace);
  assert.equal(saved.isPrivate, true);
  assert.equal(saved.state, "pending");
  await assert.rejects(saveMeeting({ ...saved, expires: saved.expires + 1 }));
  await saveMeeting({ ...saved, state: "archived" });
  assert.equal(store.has(row.id), false);
  assert.deepEqual(await savedMeetings(scope), []);
  assert.equal((await recordingArchive(scope)).enabled, false);
  await setRecordingPreference(scope, true);
  const archive = await recordingArchive(scope);
  assert.equal(archive.enabled, true);
  assert.deepEqual(await recordingArchive("other"), {
    enabled: false,
    rows: [],
  });
  assert.equal(archive.rows[0].expires, row.expires);
  assert.equal(archive.rows[0].state, "archived");
  assert.equal(tables.archives.get(row.id).model, undefined);
  assert.equal(tables.archives.get(row.id).key.extractable, false);
  assert.ok(tables.audio.get(row.id).data instanceof ArrayBuffer);
  assert.deepEqual(await readClip(archive.rows[0], "mic", 0, 1), part.pcm);
  await assert.rejects(saveMeeting(saved));
  await forgetMeeting(row.id, "other", true);
  assert.equal(tables.audio.size, 1);
  await forgetMeeting(row.id, scope, true);
  assert.equal(tables.audio.size, 0);
  assert.deepEqual((await recordingArchive(scope)).rows, []);
  await assert.rejects(saveMeeting(saved));
  await assert.rejects(appendPart({ ...saved, state: "recording" }, part));
  assert.equal(tables.audio.size, 0);
});

const consentError = () =>
  Object.assign(new Error("Confirm the route"), {
    code: "confirmation_required",
    status: 409,
  });

async function oldJob(t, choice = workspace) {
  const f = await fixture(t, choice);
  delete f.row.modelSelectionVersion;
  if (choice.scope === "workspace")
    f.row.model = { scope: "workspace", allowPrivate: true };
  f.rows.set(f.row.id, JSON.stringify(f.row));
  f.controls.choices = {
    workspace: { name: "Notes", selectionKey: "shown-route" },
    personal: [],
  };
  f.controls.reopen = async ({ model }) => {
    if (!model.selectionKey && !model.confirmedCost) throw consentError();
  };
  return f;
}

test("only an explicit legacy retry offers consent and declining changes nothing", async (t) => {
  const f = await oldJob(t);
  const { id } = f.row;
  const original = f.rows.get(id);
  const saves = t.mock.method(f.rows, "set");
  await f.publish();
  await assert.rejects(f.publisher.retry(id));
  assert.equal(f.sent(commands.models).length, 0);
  let prompts = 0;
  await f.publisher.retry(id, async (notice) => {
    prompts++;
    assert.deepEqual(notice, {
      name: "Notes",
      scope: "workspace",
      isPrivate: true,
    });
    return false;
  });
  assert.equal(prompts, 1);
  assert.equal(f.rows.get(id), original);
  assert.equal(saves.mock.callCount(), 0);
  assert.ok(
    f.sent(commands.create).every((input) => !input.model.selectionKey),
  );
  assert.equal(f.sent(commands.advance).length, 0);
  assert.equal(f.calls.length, 0);
});

test("explicit recovery uses the same root, preserves offline speech and pays only once", async (t) => {
  const f = await oldJob(t);
  const { id } = f.row;
  const recognize = t.mock.method(f.engine, "recognize");
  const reopen = f.controls.reopen;
  f.controls.reopen = async () => {
    throw new TypeError("Offline");
  };
  await f.publish();
  assert.equal(recognize.mock.callCount(), 1);
  f.controls.reopen = reopen;
  f.controls.choices.workspace.costNotice = "premium";
  f.controls.complete = async () => {
    throw new TypeError("Lost completion");
  };
  let prompts = 0;
  const retry = () =>
    f.publisher.retry(id, async (notice) => {
      prompts++;
      assert.deepEqual(notice, {
        scope: "workspace",
        name: "Notes",
        isPrivate: true,
        costNotice: "premium",
      });
      return true;
    });
  await Promise.all([retry(), retry()]);
  const saved = JSON.parse(f.rows.get(id));
  assert.equal(saved.modelSelectionVersion, 1);
  assert.deepEqual(saved.model, {
    scope: "workspace",
    selectionKey: "shown-route",
    allowPrivate: true,
    confirmedCost: true,
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent(commands.create).at(-1).rootId, id);
  assert.deepEqual(f.sent(commands.create).at(-1).model, saved.model);
  f.controls.complete = async () => "ready";
  await retry();
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(prompts, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(recognize.mock.callCount(), 1);
});

test("a legacy personal retry accepts only the exact personal model from the Mac", async (t) => {
  const f = await oldJob(t, personal);
  const item = {
    aiModelId: personal.aiModelId,
    modelId: personal.modelId,
    name: "Personal",
    costNotice: "unpriced",
  };
  const { id } = f.row;
  const original = f.rows.get(id);
  f.controls.choices.personal = [
    { ...item, aiModelId: crypto.randomUUID() },
    { ...item, modelId: "different" },
  ];
  const notices = [];
  const retry = () =>
    f.publisher.retry(id, async (value) => {
      notices.push(value);
      return true;
    });
  await assert.rejects(retry());
  assert.equal(notices.length, 0);
  assert.equal(f.rows.get(id), original);
  f.controls.choices.personal.push(item);
  f.controls.reset("ready");
  await retry();
  assert.deepEqual(notices, [
    {
      name: "Personal",
      scope: "personal",
      isPrivate: true,
      costNotice: "unpriced",
    },
  ]);
  assert.deepEqual(f.sent(commands.create).at(-1).model, {
    ...personal,
    confirmedCost: true,
  });
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.calls.length, 0);
});

test("a rejected upgrade leaves the original selection and no billing or state transition", async (t) => {
  const f = await oldJob(t);
  const { id } = f.row;
  const original = f.rows.get(id);
  f.controls.reopen = async ({ model }) => {
    if (!model.selectionKey) throw consentError();
    assert.equal(model.confirmedCost, undefined);
    throw Object.assign(new Error("Route changed"), {
      code: "model_unavailable",
      status: 409,
    });
  };
  await assert.rejects(f.publisher.retry(id, async () => true));
  assert.equal(f.rows.get(id), original);
  assert.equal(f.sent(commands.retry).length, 0);
  assert.equal(f.calls.length, 0);
  await assert.rejects(
    f.publisher.retry(id, async () => {
      f.rows.set(id, JSON.stringify({ ...f.row, state: "discarding" }));
      return true;
    }),
  );
  assert.equal(JSON.parse(f.rows.get(id)).state, "discarding");
  assert.equal(
    f.sent(commands.create).filter(({ model }) => model.selectionKey).length,
    1,
  );
});

test("new, completed and unrelated failed jobs never ask for a replacement route", async (t) => {
  const f = await fixture(t);
  const { id } = f.row;
  f.controls.reopen = async () => {
    throw consentError();
  };
  const confirm = t.mock.fn(async () => true);
  await assert.rejects(f.publisher.retry(id, confirm));
  assert.equal(f.sent(commands.models).length, 0);
  delete f.row.modelSelectionVersion;
  f.rows.set(id, JSON.stringify(f.row));
  f.controls.reopen = async () => {
    throw Object.assign(new Error("Unavailable"), {
      code: "model_unavailable",
      status: 409,
    });
  };
  await assert.rejects(f.publisher.retry(id, confirm));
  f.controls.reopen = async () => {};
  f.controls.reset("ready");
  await f.publisher.retry(id, confirm);
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.calls.length, 0);
});

test("the recorder retry callback cannot grant private permission or change a cancelled job", async (t) => {
  const f = await oldJob(t);
  f.publisher.dispose();
  const { id } = f.row;
  const original = JSON.stringify({ ...f.row, state: "failed" });
  f.rows.set(id, original);
  const client = transcriptionClient(f.options);
  t.after(() => client.dispose());
  await setImmediate();
  const decline = t.mock.fn(async () => false);
  await client.retry(id, decline);
  assert.equal(decline.mock.callCount(), 1);
  assert.equal(f.rows.get(id), original);
  f.rows.set(id, JSON.stringify({ ...f.row, model: { scope: "workspace" } }));
  await assert.rejects(client.retry(id, decline), /private recording/);
  assert.equal(decline.mock.callCount(), 1);
  assert.equal(f.calls.length, 0);
});

test("a lost delivery acknowledgement recovers once without retroactive deletion", async (t) => {
  const f = await fixture(t);
  f.controls.complete = async () => {
    throw new TypeError("Acknowledgement lost");
  };
  await f.publish();
  assert.equal(f.calls.length, 1);
  await f.publisher.setDeleteAfterOrganizing(true);
  f.controls.reset("ready");
  await f.publisher.retry(f.row.id);
  const [kept] = (await f.publisher.getRecordingRetention()).originals;
  assert.equal(kept.rootId, f.row.id);
  await f.publisher.deleteOriginal(kept.rootId);
  await f.publish();
  await assert.rejects(f.publisher.retry(kept.rootId), /recording/);
  assert.equal(f.rows.size, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
  assert.equal(f.sent(commands.create).length, 2);
});

test("a pending delivery must not erase audio after opt-out or account change", async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers();
  const complete = Promise.withResolvers();
  f.controls.complete = () => {
    started.resolve();
    return complete.promise;
  };
  await f.publisher.setDeleteAfterOrganizing(true);
  const pending = f.publish();
  await started.promise;
  await assert.rejects(f.publisher.deleteOriginal(f.row.id), /not available/);
  await f.publisher.setDeleteAfterOrganizing(false);
  complete.resolve("ready");
  await pending;
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.publisher.waiting.size, 0);
});

test("a later completion cannot resurrect an original already removed by the recorder", async (t) => {
  const f = await fixture(t, workspace);
  const started = Promise.withResolvers();
  const done = Promise.withResolvers();
  f.controls.complete = () => {
    started.resolve();
    return done.promise;
  };
  const pending = f.publish();
  await started.promise;
  f.controls.reset("ready");
  const second = new DevicePublisher(
    f.options,
    () => {},
    () => {},
  );
  t.after(() => second.dispose());
  await setImmediate();
  await second.deleteOriginal(f.row.id);
  done.resolve("ready");
  await pending;
  assert.equal(f.rows.size, 0);
  assert.equal(f.publisher.waiting.size, 0);
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent(commands.complete).length, 1);
});

test("opt-in keeps failed and revoked originals on the recording device", async (t) => {
  const f = await fixture(t);
  await f.publisher.setDeleteAfterOrganizing(true);
  f.controls.model = async () => {
    throw new Error("Offline");
  };
  await f.publish();
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "failed");
  await assert.rejects(f.publisher.deleteOriginal(f.row.id), /not available/);
  f.controls.reopen = async () => {
    throw Object.assign(new Error("Access lost"), { code: "forbidden" });
  };
  await assert.rejects(f.publisher.retry(f.row.id), /access changed/);
  assert.equal(JSON.parse(f.rows.get(f.row.id)).state, "archived");
  assert.equal(f.calls.length, 1);
  assert.equal(f.sent(commands.complete).length, 0);
});
