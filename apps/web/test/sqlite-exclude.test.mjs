import assert from "node:assert/strict";
import test from "node:test";
import { syncLocalSqliteExcludes } from "../src/features/local/sqlite-exclude.ts";

test("syncLocalSqliteExcludes calls local.plugin.syncExcludes when local runtime is available", async (t) => {
  const calls = [];
  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({
      name: String(url).split("/api/commands/").at(-1),
      body: JSON.parse(options.body),
    });
    return Response.json({ synced: true });
  });

  syncLocalSqliteExcludes("ws-1", "mem-1");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [
    {
      name: "local.plugin.syncExcludes",
      body: { expectedWorkspaceId: "ws-1", expectedMemberId: "mem-1" },
    },
  ]);
});

test("syncLocalSqliteExcludes is a no-op without local runtime and swallows errors", async (t) => {
  delete globalThis.window;
  let fetched = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetched = true;
    throw new Error("offline");
  });

  syncLocalSqliteExcludes("ws-1", "mem-1");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fetched, false);

  globalThis.window = {
    workSystemLocal: {
      discovery: async () => ({
        baseUrl: "http://127.0.0.1:43210",
        token: "fixture-token",
      }),
    },
  };
  t.after(() => {
    delete globalThis.window;
  });
  syncLocalSqliteExcludes("ws-1", "mem-1");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fetched, true);
});
