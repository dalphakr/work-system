import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { transcriptionClient } from "../src/transcription-client.ts";
import { parseOrganizerPrompt } from "../src/transcription-organizer.ts";
import {
  DevicePublisher,
  storageScope,
} from "../src/transcription-publisher.ts";
import {
  endRecording,
  openMeeting,
  savedMeetings,
} from "../src/transcription-vault.ts";
import { transcriptionCommands as commands } from "../src/transcriptions.ts";

const account = { workspaceId: "test-workspace", memberId: "test-recorder" };
const personal = {
  scope: "personal",
  aiModelId: crypto.randomUUID(),
  modelId: "fixture/personal",
};
const workspace = { scope: "workspace", allowPrivate: true };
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
  const host = {
    async vault({ op, id, meta }) {
      if (op === "list") return { rows: [...rows.values()] };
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
        return {
          personal: [
            {
              name: "Private",
              modelId: personal.modelId,
              aiModelId: personal.aiModelId,
            },
          ],
        };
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
      } else if (def !== commands.create) assert.fail(def.name);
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
    model,
  });
  row.durationMs = 5000;
  await endRecording(row);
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
  assert.equal(f.rows.size, 0);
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
  assert.equal(f.rows.size, 0);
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

test("revocation during a slow model request aborts it and removes the recording", async (t) => {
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
  assert.equal(f.rows.size, 0);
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
    JSON.stringify({ ...f.row, model: { scope: "workspace" } }),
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
  assert.equal(f.rows.size, 0);
});

test("browser storage keeps model consent sealed and restores it only in the original scope", async (t) => {
  // Exercise the real Web Crypto and structured-clone paths with an in-memory
  // stand-in for the two metadata store operations used here.
  const store = new Map();
  const request = (result) => {
    const operation = { result };
    queueMicrotask(() => operation.onsuccess());
    return operation;
  };
  const write = (row) => store.set(row.id, structuredClone(row));
  const db = {
    transaction() {
      const transaction = {
        objectStore: () => ({
          add: write,
          put: write,
          getAll: () => request(structuredClone([...store.values()])),
        }),
      };
      queueMicrotask(() => transaction.oncomplete?.());
      return transaction;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    value: { open: () => request(db) },
    configurable: true,
  });
  t.after(() => {
    db.onclose();
    Reflect.deleteProperty(globalThis, "indexedDB");
  });
  const scope = storageScope({
    ...account,
    platform: "web",
    registrationId: "origin",
  });
  const row = await openMeeting({
    scope,
    source: "file",
    channelId: "planning",
    language: "en-US",
    id: crypto.randomUUID(),
    isPrivate: true,
    model: workspace,
  });
  await endRecording(row);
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
});
