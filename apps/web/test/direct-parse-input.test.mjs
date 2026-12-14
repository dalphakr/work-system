import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { rowInput } from "../src/features/plugins/file-row.ts";
import { openView, viewGateway } from "../src/features/plugins/gateway.ts";
import { readDescription } from "../src/features/projects/pull-description.ts";

function assertInvalidInput(error) {
  assert.ok(
    error instanceof CommandError,
    `Expected CommandError, got ${error?.name}: ${error?.message}`,
  );
  assert.equal(error.code, "invalid_input");
  assert.equal(error.status, 400);
  assert.ok(error.message.length > 0);
  assert.equal(error.message.trimStart().startsWith("["), false);
}

function withLocalRuntime(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      workSystemLocal: {
        discovery: async () => ({
          baseUrl: "http://127.0.0.1:41525",
          token: "test",
        }),
      },
    },
  });
}

test("pull description input rejected by schema fails as invalid_input before any request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  const error = await readDescription(
    {
      issueId: "issue-1",
      requestId: "not-a-uuid",
      diffs: [{ path: "../outside.md", diff: "" }],
      commitMessages: [],
    },
    new AbortController().signal,
    () => {},
  ).catch((cause) => cause);
  assertInvalidInput(error);
  assert.equal(fetch.mock.callCount(), 0);
});

test("pull description valid input sends the parsed payload and reads the NDJSON stream", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode(`${JSON.stringify({ type: "delta", text: "Hi" })}\n`),
        );
        controller.enqueue(
          encoder.encode(
            `${JSON.stringify({ type: "done", result: { description: "Hi there" } })}\n`,
          ),
        );
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  });
  const deltas = [];
  const result = await readDescription(
    {
      issueId: "issue-1",
      diffs: [{ path: "docs/readme.md", diff: "+hello" }],
      commitMessages: ["Add readme"],
    },
    new AbortController().signal,
    (text) => deltas.push(text),
  );
  assert.deepEqual(deltas, ["Hi"]);
  assert.deepEqual(result, { description: "Hi there" });
  assert.equal(fetch.mock.callCount(), 1);
  const [path, options] = fetch.mock.calls[0].arguments;
  assert.equal(path, "/api/commands/pullRequest.generateDescription");
  assert.deepEqual(JSON.parse(options.body), {
    issueId: "issue-1",
    diffs: [{ path: "docs/readme.md", diff: "+hello" }],
    commitMessages: ["Add readme"],
  });
});

test("openView rejects invalid plugin open input as invalid_input before any request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  const error = await openView({
    source: "installed",
    pluginId: "plugin-1",
    entrypoint: "file",
    filePath: "../secret.md",
  }).catch((cause) => cause);
  assertInvalidInput(error);
  assert.equal(fetch.mock.callCount(), 0);
});

test("viewGateway.command rejects malformed bridge command params as invalid_input", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  const host = viewGateway(
    { source: "installed", entrypoint: "global", pluginId: "crm" },
    { viewId: "view-1", hostContext: { member: { id: "member-1" } } },
    new AbortController().signal,
  );
  const error = await host.command({ name: "" }).catch((cause) => cause);
  assertInvalidInput(error);
  assert.equal(fetch.mock.callCount(), 0);
});

test("viewGateway.command rejects invalid customFile.list input as invalid_input when local runtime is active", async (t) => {
  withLocalRuntime(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  const host = viewGateway(
    { source: "installed", entrypoint: "global", pluginId: "crm" },
    { viewId: "view-1", hostContext: { member: { id: "member-1" } } },
    new AbortController().signal,
  );
  const error = await host
    .command({ name: "customFile.list", input: { extension: "../bad" } })
    .catch((cause) => cause);
  assertInvalidInput(error);
  assert.equal(fetch.mock.callCount(), 0);
});

test("viewGateway write, comments, and comment reject invalid bridge params as invalid_input", async (t) => {
  withLocalRuntime(t);
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The request must not leave.");
  });
  const host = viewGateway(
    {
      source: "installed",
      entrypoint: "file",
      pluginId: "crm",
      fileSource: "local",
    },
    {
      viewId: "view-1",
      hostContext: {
        member: { id: "member-1" },
        file: {
          resourceUri: "ws-file://proj/Clients/Hanbit.company",
          writable: true,
        },
      },
    },
    new AbortController().signal,
  );
  const writeError = await host
    .write({ operations: [] })
    .catch((cause) => cause);
  assertInvalidInput(writeError);
  const listError = await host
    .comments({ unexpected: true })
    .catch((cause) => cause);
  assertInvalidInput(listError);
  const createError = await host.comment({ body: "" }).catch((cause) => cause);
  assertInvalidInput(createError);
  assert.equal(fetch.mock.callCount(), 0);
});

test("plugin bridge open and comment-open params rejected by schema fail as invalid_input", () => {
  // bridge.ts turns a CommandError into JSON-RPC -32600 with data.code, so the
  // plugin's HostError reads invalid_input instead of an internal error.
  const input = rowInput(() => 0);
  assert.throws(
    () => input.consume({ element: "nothing" }, true),
    (error) => {
      assertInvalidInput(error);
      return true;
    },
  );
  assert.throws(
    () => input.consumeComments({ threadId: 7 }, true),
    (error) => {
      assertInvalidInput(error);
      return true;
    },
  );
});
