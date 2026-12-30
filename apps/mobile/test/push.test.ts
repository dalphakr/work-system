import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";

test("device preview changes survive an interrupted opt-in, stale responses and an account change", async () => {
  type Call = {
    id: string;
    previews: boolean;
    requestPermission: boolean;
    retry: boolean;
    memberId: string;
  };
  const calls: Call[] = [];
  const storage = new Map<string, string>();
  let writable = true;
  const phone = Object.assign(new EventTarget(), {
    workSystemReceive(_msg: string) {},
    WorkSystemMobile: {
      postMessage(payload: string) {
        calls.push(JSON.parse(payload));
      },
    },
  });
  const finish = (state: string, call = calls.at(-1)) => {
    assert.ok(call);
    phone.workSystemReceive(JSON.stringify({ id: call.id, value: { state } }));
  };
  Object.defineProperty(globalThis, "window", {
    value: phone,
    configurable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: new EventTarget(),
    configurable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem(k: string, v: string) {
        if (!writable) throw new Error("Storage is unavailable");
        storage.set(k, v);
      },
    },
    configurable: true,
  });
  const { Workspace } = await import("../src/api.ts");
  const { createPhonePush } = await import("../src/push.ts");
  const api = new Workspace("https://team.example.test", "ios");
  const first = createPhonePush(api, "team", "a");
  const off = first.connect();
  assert.equal(calls[0]?.requestPermission, true);
  finish("failed");
  await settle();
  assert.equal(first.snapshot().state, "failed");
  // The native service may already have scheduled another attempt.
  const beforeSetup = first.setPreviews(false);
  assert.equal(calls.at(-1)?.previews, false);
  assert.equal(calls.at(-1)?.retry, false);
  finish("failed");
  await beforeSetup;
  assert.equal(first.snapshot().issue, undefined);
  const setup = first.resolve();
  assert.equal(calls.at(-1)?.requestPermission, false);
  assert.equal(calls.at(-1)?.retry, true);
  finish("active");
  await setup;
  assert.equal(first.snapshot().previews, false);
  assert.equal(first.snapshot().state, "active");

  const late = first.setPreviews(true),
    previous = calls.at(-1);
  const protect = first.setPreviews(false);
  finish("failed");
  await protect;
  finish("active", previous);
  await late;
  assert.equal(first.snapshot().issue, "sync");
  assert.equal(first.snapshot().previewRisk, true);
  writable = false;
  await first.setPreviews(true);
  assert.equal(first.snapshot().issue, "local");
  assert.equal(first.snapshot().previewRisk, true);
  writable = true;
  const preserve = first.setPreviews(false);
  finish("failed");
  await preserve;
  assert.equal(first.snapshot().previews, false);
  const retry = first.retryPreview();
  assert.equal(first.snapshot().issue, "sending");
  assert.equal(calls.at(-1)?.previews, false);
  finish("active");
  await retry;
  assert.equal(first.snapshot().previewRisk, false);
  assert.equal(first.snapshot().issue, undefined);

  // A delayed refresh cannot dismiss a newer local write error.
  phone.dispatchEvent(new Event("online"));
  writable = false;
  await first.setPreviews(true);
  finish("active");
  await settle();
  assert.equal(first.snapshot().issue, "local");
  assert.equal(first.snapshot().previews, false);
  writable = true;
  const write = first.retryPreview();
  finish("active");
  await write;
  assert.equal(first.snapshot().previews, true);
  const outstanding = first.setPreviews(false);
  off();
  finish("active");
  await outstanding;
  const next = createPhonePush(api, "team", "b");
  const disconnect = next.connect();
  assert.equal(calls.at(-1)?.memberId, "b");
  assert.equal(calls.at(-1)?.previews, true);
  finish("unavailable");
  await settle();
  assert.equal(next.snapshot().state, "unavailable");
  disconnect();
  const restored = createPhonePush(api, "team", "a");
  const end = restored.connect();
  assert.equal(calls.at(-1)?.previews, false);
  finish("failed");
  await settle();
  assert.equal(restored.snapshot().state, "failed");
  assert.equal(restored.snapshot().previewRisk, true);
  end();
});
