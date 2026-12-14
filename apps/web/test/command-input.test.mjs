import assert from "node:assert/strict";
import test from "node:test";
import { defineCommand } from "@work-system/protocol/command";
import { z } from "zod";
import {
  CommandError,
  callCommand,
  requestCommand,
  serverUnreachable,
} from "../src/api.ts";

// The same email schema as invitation.create and auth.requestPasswordReset
// (protocol account.ts, account-settings.ts).
const requestReset = defineCommand({
  name: "auth.requestPasswordReset",
  description: "Request a password reset email",
  input: z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) }),
  output: z.object({ ok: z.literal(true) }),
});

test("an input the command schema refuses fails as invalid_input before any request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  t.mock.method(console, "error", () => {});
  // The browser's type="email" accepts a@b, the protocol email schema does not.
  const error = await callCommand(requestReset, { email: "a@b" }).catch(
    (cause) => cause,
  );
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, "invalid_input");
  assert.equal(error.status, 400);
  assert.equal(error.message, "Some of the values you entered aren't valid.");
  assert.equal(error.validationErrors, undefined);
  assert.equal(fetch.mock.callCount(), 0);
});

test("a request that can't reach the server shows a sentence and keeps the cause in the console", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  const log = t.mock.method(console, "error", () => {});
  const error = await requestCommand("channel.list", {}).catch((c) => c);
  assert.ok(serverUnreachable(error));
  assert.equal(error.message, "Can't reach the server.");
  assert.equal(error.status, 0);
  assert.equal(log.mock.calls[0].arguments[1].message, "Failed to fetch");
});

test("a cancelled request keeps its AbortError", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async () => {
    controller.abort();
    throw new DOMException("The operation was aborted.", "AbortError");
  });
  const error = await requestCommand(
    "channel.list",
    {},
    controller.signal,
  ).catch((c) => c);
  assert.equal(error.name, "AbortError");
  assert.equal(serverUnreachable(error), false);
});

test("a response the command schema refuses shows a sentence instead of the Zod issues", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: "no" }));
  const log = t.mock.method(console, "error", () => {});
  const error = await callCommand(requestReset, {
    email: "ada@example.com",
  }).catch((c) => c);
  assert.ok(error instanceof CommandError);
  assert.equal(error.code, "invalid_response");
  assert.equal(error.message, "Couldn't read the server's response.");
  assert.equal(serverUnreachable(error), false);
  assert.equal(log.mock.callCount(), 1);
});

test("a rejected Metric View save exposes each server validation error to the editor", async (t) => {
  const errors = [
    "metrics.revenue.sql: Unknown column.",
    "dimensions.category: Unknown column.",
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error: {
          code: "invalid_input",
          message: errors[0],
          details: { validationErrors: errors },
        },
      },
      { status: 400 },
    ),
  );
  await assert.rejects(requestCommand("metricView.save", {}), {
    name: "CommandError",
    code: "invalid_input",
    status: 400,
    message: errors[0],
    validationErrors: errors,
  });
});

test("a valid input is sent after the schema applies its transforms", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true }),
  );
  await callCommand(requestReset, { email: " Ada@Example.com " });
  assert.equal(fetch.mock.callCount(), 1);
  const [path, options] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/api/commands/auth.requestPasswordReset");
  assert.deepEqual(JSON.parse(options.body), { email: "ada@example.com" });
});

test("run readers advertise the new harness without changing legacy command bodies", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  );
  for (const [name, input] of [
    ["agentRun.list", { state: "active" }],
    ["agentRun.get", { answerId: "answer" }],
    ["agentRun.listQueued", { threadId: "thread" }],
    ["aiThread.getPromptSettings", { aiThreadId: "thread" }],
    ["thread.get", { threadId: "thread" }],
  ]) {
    await requestCommand(name, input);
    const [, options] = fetch.mock.calls.at(-1).arguments;
    assert.equal(
      new Headers(options.headers).get("X-Work-System-Run-Harness"),
      name === "thread.get" ? null : "work-system",
    );
    assert.deepEqual(JSON.parse(options.body), input);
  }
});

test("native host tickets are requested for each command, used once and never forwarded on redirect", async (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window");
  const bound = [];
  const requests = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      workSystemWorkspaces: {
        async hostRequestHeaders(name) {
          bound.push(name);
          if (name === "server.setPublicAddress")
            throw Error("Registration closed");
          return name === "server.getNetworkSettings"
            ? { "x-test-host-ticket": String(bound.length) }
            : {};
        },
      },
    },
  });
  t.after(() =>
    prior
      ? Object.defineProperty(globalThis, "window", prior)
      : Reflect.deleteProperty(globalThis, "window"),
  );
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    return Response.json({});
  });
  await requestCommand("server.getNetworkSettings");
  await requestCommand("server.getNetworkSettings");
  await requestCommand("channel.list");
  await assert.rejects(
    requestCommand("server.setPublicAddress"),
    /Registration closed/,
  );
  assert.deepEqual(bound, [
    "server.getNetworkSettings",
    "server.getNetworkSettings",
    "channel.list",
    "server.setPublicAddress",
  ]);
  assert.deepEqual(
    requests.map(({ init }) => [
      init.headers["x-test-host-ticket"],
      init.redirect,
    ]),
    [
      ["1", "error"],
      ["2", "error"],
      [undefined, undefined],
    ],
  );
});
