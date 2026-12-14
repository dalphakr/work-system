import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sessionRequestCommands } from "@work-system/protocol/session-requests";
import { PrivateStore } from "../src/private-store.ts";

test("two transports with the same native request ID only answer their own callback and replay safe receipts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session callbacks "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.sessions.close();
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const s = store.sessions,
    thread = randomUUID(),
    name = "mcpServer/elicitation/request";
  const a = [],
    b = [];
  let closedA = 0;
  const refA = s.attach(thread, {
    write: (m) => a.push(m),
    close: () => {
      closedA++;
    },
  });
  s.identify(refA, "same-native-thread");
  const url = {
    threadId: "same-native-thread",
    turnId: null,
    serverName: "fixture",
    mode: "url",
    message: "Link",
    url: "https://example.invalid/verify?token=device-only",
    _meta: { signature: "device-only" },
  };
  s.route(refA, name, url, 3);
  s.route(refA, name, url, 3);
  const refB = s.attach(thread, { write: (m) => b.push(m), close() {} });
  s.identify(refB, "same-native-thread");
  const form = {
    threadId: "same-native-thread",
    turnId: null,
    serverName: "fixture",
    mode: "form",
    message: "Fill",
    requestedSchema: {
      type: "object",
      properties: { city: { type: "string" }, otp: { type: "string" } },
      required: ["city", "otp"],
    },
  };
  s.route(refB, name, form, 3);
  assert.equal(s.list(thread).rows.length, 2);
  const respond = (sessionRef, result, responseId = randomUUID()) =>
    s.respond({
      threadId: thread,
      sessionRef,
      requestId: 3,
      responseId,
      result,
    });
  const answer = {
      action: "accept",
      content: { city: "Seoul", otp: "device-only" },
      _meta: { signature: "device-only" },
    },
    id = randomUUID();
  assert.throws(
    () =>
      s.respond({
        threadId: randomUUID(),
        sessionRef: refB,
        requestId: 3,
        responseId: id,
        result: answer,
      }),
    { code: "request_expired" },
  );
  respond(refB, answer, id);
  respond(refB, answer, id);
  assert.deepEqual(b, [{ id: 3, result: answer }]);
  assert.deepEqual(a, []);
  respond(refA, { action: "decline", content: null, _meta: null });
  assert.equal(a.length, 1);
  assert.equal(closedA, 1);
  s.route(refB, name, form, "3");
  s.route(refB, "serverRequest/resolved", {
    threadId: "same-native-thread",
    requestId: "3",
  });
  s.route(refB, name, form, 4);
  s.disconnect(refB);
  const rows = s.list(thread).rows;
  assert.deepEqual(
    rows.map((x) => x.state),
    ["declined", "answered", "expired", "expired"],
  );
  assert(!JSON.stringify(rows).includes("device-only"));
  const transported = [],
    remote = new Map();
  let lost = true;
  const post = async (name, p) => {
    const c = Object.values(sessionRequestCommands).find(
      (x) => x.name === name,
    );
    c.input.parse(p);
    assert.equal(
      createHash("sha256").update(p.deviceKey).digest("hex"),
      p.deviceId,
    );
    const { deviceKey, ...display } = p;
    transported.push(display);
    const ref = {
      aiThreadId: p.aiThreadId,
      deviceId: p.deviceId,
      sessionRef: p.sessionRef,
    };
    if (c === sessionRequestCommands.bind || c === sessionRequestCommands.end)
      return { ...ref, ended: c === sessionRequestCommands.end };
    const key = JSON.stringify([p.sessionRef, p.requestId]);
    const prior = remote.get(key);
    if (prior?.revision === p.revision) assert.deepEqual(prior, p);
    else {
      assert.equal(p.revision, (prior?.revision ?? 0) + 1);
      remote.set(key, p);
    }
    if (lost) {
      lost = false;
      throw Error("Dropped acknowledgment");
    }
    return {
      ...ref,
      requestId: p.requestId,
      revision: p.revision,
      state: p.state,
      cursor: 1,
    };
  };
  await assert.rejects(
    s.delivery.flush(post, () => false),
    /Dropped acknowledgment/,
  );
  await s.delivery.flush(post, () => false);
  assert(!s.delivery.ready());
  assert.equal(remote.size, 4);
  assert(!JSON.stringify(transported).includes("device-only"));
  assert.deepEqual(remote.get(JSON.stringify([refB, 3])).display.answers, {
    city: "Seoul",
  });
});

test("resuming releases only the matching writer after its pending form and process exit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "writer transfer "));
  const store = new PrivateStore(dir);
  const sessions = store.sessions;
  t.after(async () => {
    sessions.close();
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const thread = randomUUID();
  const nativeId = "native-thread";
  const received = [];
  let exit;
  const closed = new Promise((resolve) => {
    exit = resolve;
  });
  let releasing = false;
  const ref = sessions.attach(thread, {
    write: (value) => received.push(value),
    close() {},
    async releaseWriter() {
      releasing = true;
      await closed;
    },
  });
  sessions.identify(ref, nativeId);
  sessions.route(
    ref,
    "mcpServer/elicitation/request",
    {
      threadId: nativeId,
      turnId: null,
      serverName: "fixture",
      mode: "url",
      message: "Review",
      url: "https://example.invalid/form",
    },
    12,
  );
  const canceled = new AbortController();
  await sessions.prepareResume(randomUUID(), nativeId, canceled.signal);
  await sessions.prepareResume(
    thread,
    "another-native-thread",
    canceled.signal,
  );
  const waiting = sessions.prepareResume(thread, nativeId, canceled.signal);
  canceled.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(sessions.list(thread).rows[0].state, "pending");
  let ready = false;
  const transfer = sessions
    .prepareResume(thread, nativeId, new AbortController().signal)
    .then(() => {
      ready = true;
    });
  assert.equal(releasing, false);
  const answer = {
    threadId: thread,
    sessionRef: ref,
    requestId: 12,
    responseId: randomUUID(),
    result: { action: "decline", content: null, _meta: null },
  };
  sessions.respond(answer);
  sessions.respond(answer);
  await new Promise(setImmediate);
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], { id: 12, result: answer.result });
  assert.equal(releasing, true);
  assert.equal(ready, false);
  exit();
  await transfer;
  assert.equal(sessions.list(thread).rows[0].state, "declined");
});
test("a session device verification shows its title and description and returns no proof", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "session verification "));
  const store = new PrivateStore(dir);
  t.after(async () => {
    store.sessions.close();
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const s = store.sessions,
    thread = randomUUID(),
    writes = [];
  const ref = s.attach(thread, { write: (m) => writes.push(m), close() {} });
  s.identify(ref, "native");
  s.route(
    ref,
    "mcpServer/elicitation/request",
    {
      threadId: "native",
      turnId: null,
      serverName: "codex",
      mode: "openai/userVerification",
      title: "Confirm deployment",
      description: "Verify on this device to continue.",
      challenge: "device-challenge",
      _meta: null,
    },
    9,
  );
  const [row] = s.list(thread).rows;
  assert.equal(
    row.display.message,
    "Confirm deployment\nVerify on this device to continue.",
  );
  assert(!JSON.stringify(row).includes("device-challenge"));
  const respond = (result) =>
    s.respond({
      threadId: thread,
      sessionRef: ref,
      requestId: 9,
      responseId: randomUUID(),
      result,
    });
  assert.throws(() =>
    respond({ action: "accept", content: { proof: "x" }, _meta: null }),
  );
  respond({ action: "decline", content: null, _meta: null });
  assert.deepEqual(writes, [
    { id: 9, result: { action: "decline", content: null, _meta: null } },
  ]);
  // The first line stays the one-line title even when it is empty or wraps.
  const verify = (requestId, title, description) =>
    s.route(
      ref,
      "mcpServer/elicitation/request",
      {
        threadId: "native",
        turnId: null,
        serverName: "codex",
        mode: "openai/userVerification",
        title,
        description,
        challenge: "device-challenge",
        _meta: null,
      },
      requestId,
    );
  verify(10, "", "Verify on this device.\nDetails");
  verify(11, "Confirm\ndeployment", "");
  const message = (requestId) =>
    s.list(thread).rows.find((r) => r.requestId === requestId).display.message;
  assert.equal(message(10), "\nVerify on this device.\nDetails");
  assert.equal(message(11), "Confirm deployment");
});
