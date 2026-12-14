import assert from "node:assert/strict";
import test from "node:test";
import {
  isChunkFailure,
  releaseConnection,
  webUpdate,
} from "../src/release.ts";

const client = { version: "0.1.10", build: "9966aabbccdd" };
const server = { ...client, minClientVersion: "0.1.9" };
test("server build changes show Reload; only an incompatible minimum requires it", () => {
  assert.equal(webUpdate(client, server), "current");
  assert.equal(
    webUpdate(client, { ...server, build: "112233445566" }),
    "available",
  );
  assert.equal(
    webUpdate(client, { ...server, minClientVersion: "0.1.11" }),
    "required",
  );
  assert.equal(
    webUpdate(client, { ...server, version: "0.1", build: null }),
    "current",
  );
  assert.equal(
    webUpdate(
      { ...client, version: "0.10.0" },
      { ...server, minClientVersion: "0.9.99" },
    ),
    "current",
  );
});
test("a live connection checks again after 30 minutes and immediately on reconnect", () => {
  const timers = new Map();
  let checks = 0,
    reconnects = 0,
    id = 0;
  const connection = releaseConnection(
    () => checks++,
    () => reconnects++,
    {
      setInterval(callback, ms) {
        assert.equal(ms, 1_800_000);
        timers.set(++id, callback);
        return id;
      },
      clearInterval(handle) {
        timers.delete(handle);
      },
    },
  );
  connection.open();
  assert.equal(checks, 0);
  timers.get(id)();
  connection.close();
  assert.equal(timers.size, 0);
  connection.open();
  assert.deepEqual([checks, reconnects, timers.size], [2, 1, 1]);
  connection.close();
  assert.equal(timers.size, 0);
});
test("a frame can recover from JS and CSS release asset errors without hiding application errors", () => {
  for (const message of [
    "Failed to fetch dynamically imported module",
    "Importing a module script failed.",
    "Unable to preload CSS for /assets/chunk.css",
    "Loading chunk 5 failed",
  ])
    assert.ok(isChunkFailure(new Error(message)));
  assert.equal(isChunkFailure(new Error("Network error while saving")), false);
});

test("a newer desktop can use older patches in the same 0.x line and can switch away from an incompatible workspace", async () => {
  const { nativeCompatibility } = await import("../src/release.ts");
  assert.equal(
    nativeCompatibility(client, { ...server, version: "0.1" }),
    "compatible",
  );
  assert.equal(
    nativeCompatibility(client, { ...server, version: "0.1.2" }),
    "compatible",
  );
  assert.equal(
    nativeCompatibility(client, { ...server, version: "0.0.99" }),
    "server",
  );
  assert.equal(
    nativeCompatibility(client, {
      ...server,
      minClientVersion: "0.2.0",
      version: "0.2.1",
    }),
    "client",
  );
});
