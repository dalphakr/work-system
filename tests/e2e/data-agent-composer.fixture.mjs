import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { listen } from "../../apps/local/src/http.ts";
import { sendAgentPrompt } from "../../apps/web/src/features/local/composer.ts";

export function useDataAgentHarness(t, fixtureFlag) {
  const override = {
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../apps/local/test/fixtures/codex.mjs", import.meta.url),
    ),
    [fixtureFlag]: "1",
  };
  const previous = new Map(
    Object.keys(override).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, override);
  t.after(() => {
    for (const [k, v] of previous)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
}

export async function openDataAgentComposer(
  t,
  { a, base, command, transport },
  destination,
) {
  const login = { expectedWorkspaceId: base.rdb, expectedMemberId: a.id };
  const origin = transport.origin;
  const local = await listen(origin, command);
  const nativeFetch = globalThis.fetch;
  // Supply the browser's session and Origin. Both requests go to real HTTP endpoints.
  t.mock.method(globalThis, "fetch", (input, options) => {
    const headers = new Headers(options?.headers);
    if (typeof input === "string" && input.startsWith("/api/commands/")) {
      headers.set("Cookie", a.state.headers.get("cookie"));
      return nativeFetch(origin + input, { ...options, headers });
    }
    if (String(input).startsWith(local.discovery.baseUrl + "/")) {
      headers.set("Origin", origin);
      return nativeFetch(input, { ...options, headers });
    }
    return nativeFetch(input, options);
  });
  const bindings = {
    window: { workSystemLocal: { discovery: async () => local.discovery } },
    location: new URL(origin),
    localStorage: { getItem: () => null },
  };
  const descriptors = Object.entries(bindings).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    return [key, descriptor];
  });
  t.after(async () => {
    for (const [key, desc] of descriptors)
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    local.server.closeAllConnections();
    await new Promise((resolve) => local.server.close(resolve));
  });
  const inspect = await command("local.agent.inspect", {
    harness: "codex",
    ...login,
  });
  const choice = {
    harness: "codex",
    model: "fixture-model",
    connectionId: inspect.connectionId,
  };
  await command("local.agent.registrations.add", {
    ...login,
    agent: {
      ...choice,
      prefix: "QA",
      alias: "Data fixture",
      efforts: ["high"],
    },
  });
  const session = {
    workspace: { id: base.rdb, name: "Test" },
    member: { id: a.id },
  };
  async function turn(prompt, target = destination) {
    const ids = await sendAgentPrompt(session, {
      ...choice,
      effort: "high",
      ...target,
      prompt,
    });
    for (let i = 0; i < 300; i++) {
      const { runs, requests } = await command("local.agent.read", {
        ...login,
        threadId: ids.threadId,
      });
      assert.equal(
        requests.length,
        0,
        "No approval card for a read or private edit",
      );
      const run = runs.find((r) => r.id === ids.runId);
      if (run?.endedAt) {
        assert.equal(run.state, "completed", run.error ?? undefined);
        const log = await command("local.agent.getRun", {
          ...login,
          threadId: ids.threadId,
          answerId: run.answerId,
        });
        assert.equal(log.run?.runId, ids.runId);
        assert.ok(!log.items.some((i) => i.entry.kind === "request"));
        return {
          runId: ids.runId,
          answer: run.answer,
          log: log.items
            .filter((i) => i.entry.kind === "tool_call")
            .map((i) => i.entry.detail),
        };
      }
      await delay(50);
    }
    assert.fail("The data Agent turn did not finish.");
  }
  return turn;
}
