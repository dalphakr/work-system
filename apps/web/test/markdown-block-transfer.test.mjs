import assert from "node:assert/strict";
import test from "node:test";
import {
  readBlocks,
  rememberBlocks,
  threadBlockTransfer,
} from "../src/features/markdown/block-transfer.ts";
import { fileBlockInput } from "../src/features/plugins/block-input.ts";

const scope = { workspaceId: "workspace", memberId: "member" };
const id = "404f027d-89c6-48fe-a6b0-70bc1917602a";
const source = {
  kind: "file",
  projectId: "p",
  path: "docs/안내.md",
  fileSource: "remote",
  viewId: "source",
};
const dest = {
  ...source,
  path: "notes/대상.md",
  fileSource: "local",
  viewId: "dest",
};
const thread = {
  kind: "thread",
  projectId: "p",
  channelId: "channel",
  parentThreadId: "reply",
};
const origin = "https://workspace.test";
const session = {
  workspace: { id: scope.workspaceId },
  member: { id: scope.memberId },
};
const text = "- parent\n  - ![Flow](assets/flow.png)";
function fixture(t, override = () => undefined) {
  const data = new Map();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin } },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
    },
  });
  t.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else delete globalThis.window;
    if (oldStorage)
      Object.defineProperty(globalThis, "localStorage", oldStorage);
    else delete globalThis.localStorage;
  });
  return async (command, input) => {
    const supplied = override(command.name, input);
    if (supplied !== undefined) return supplied;
    switch (command.name) {
      case "me.get":
        return session;
      case "plugin.viewStatus":
        return { state: "active", writable: input.viewId === "dest" };
      case "channel.get":
        return { id: "channel", projectId: "p", canPost: true };
      case "thread.get":
        return { thread: { id: "reply", channelId: "channel" } };
      case "projects.get":
        return { id: "p", identifier: "FLOW" };
      case "navigation.checkLocations":
        return {
          readable: input.locations.map(
            (location) => location.kind !== "thread",
          ),
        };
      default:
        throw new Error(command.name);
    }
  };
}

test("file blocks rebase nested paths and retain the source pull commit in a thread", async (t) => {
  const command = fixture(t);
  rememberBlocks(scope, source, "copy", id, text);
  assert.equal(
    await readBlocks(scope, dest, "copy", id, text, command),
    text.replace("assets/", "../docs/assets/"),
  );
  const ref = "ab".repeat(20);
  rememberBlocks(
    scope,
    { ...source, ref, refOrigin: { kind: "pull", pullId: "pull" } },
    "drag",
    id,
    text,
  );
  assert.equal(
    await readBlocks(scope, thread, "drag", id, text, command),
    text.replace(
      "assets/flow.png",
      origin +
        "/projects/FLOW/files/docs/assets/flow.png?ref=" +
        ref +
        "&amp;pullId=pull",
    ),
  );
});

test("the operation, body and account must match; a revoked destination receives nothing", async (t) => {
  let revoked = false,
    member = scope.memberId;
  const command = fixture(t, (name, input) => {
    if (name === "me.get") return { ...session, member: { id: member } };
    if (revoked && input.viewId === "dest") return { state: "revoked" };
  });
  rememberBlocks(scope, source, "copy", id, text);
  assert.equal(await readBlocks(scope, dest, "drag", id, text, command), text);
  assert.equal(
    await readBlocks(scope, dest, "copy", id, text + "!", command),
    text + "!",
  );
  member = "different";
  assert.equal(await readBlocks(scope, dest, "copy", id, text, command), "");
  member = scope.memberId;
  revoked = true;
  assert.equal(await readBlocks(scope, dest, "copy", id, text, command), "");
});

test("verified blocks mask private link text and keep code examples verbatim", async (t) => {
  const command = fixture(t);
  const url = "thread://" + id;
  const input = "[Secret](" + url + ") and `[Secret](" + url + ")`";
  rememberBlocks(scope, source, "copy", id, input);
  assert.equal(
    await readBlocks(scope, thread, "copy", id, input, command),
    "[Private conversation](" + url + ") and `[Secret](" + url + ")`",
  );
});

test("one observed copy confirms only one matching RPC even if the RPC arrives first", async (t) => {
  fixture(t);
  const bound = fileBlockInput(
    scope,
    source,
    () => true,
    async () => {},
    () => assert.fail(),
    new AbortController().signal,
  );
  const request = { format: "markdownBlocks", operation: "copy", text };
  const first = bound.confirm(request);
  bound.observe({ action: "write", id, text, operation: "copy" });
  await first;
  await assert.rejects(bound.confirm(request), { code: "forbidden" });
  const api = threadBlockTransfer({
    session,
    channelId: "channel",
    command: () => assert.fail(),
  });
  assert.equal(api.write({ type: "copy", isTrusted: false }, text), false);
  assert.equal(api.read({ type: "paste", isTrusted: false }), undefined);
});

test("a closed File is verified at its original address; a revoked pull never falls back to another source", async (t) => {
  const sha = "cd".repeat(20);
  const refOrigin = { kind: "pull", pullId: "pull-1" };
  let canRead = true;
  const calls = [];
  const command = fixture(t, (name, input) => {
    if (name === "plugin.viewStatus") {
      assert.equal(input.viewId, dest.viewId);
      return { state: "active", writable: true };
    }
    if (name === "navigation.checkLocations") {
      calls.push(input.locations);
      return {
        readable: input.locations.map(
          (loc) => loc.kind === "project" || canRead,
        ),
      };
    }
  });
  const local = async (name, input) => {
    assert.equal(name, "local.files.info");
    assert.deepEqual(input, {
      projectId: "p",
      path: source.path,
      ref: sha,
      expectedMemberId: scope.memberId,
      expectedWorkspaceId: scope.workspaceId,
    });
    return { regular: true };
  };
  for (const fileSource of ["local", "remote"]) {
    const original = { ...source, fileSource, ref: sha, refOrigin };
    rememberBlocks(scope, original, "copy", id, text);
    canRead = true;
    assert.match(
      await readBlocks(scope, dest, "copy", id, text, command, local),
      /flow\.png\?ref=.*pullId=pull-1/,
    );
    canRead = false;
    assert.equal(
      await readBlocks(scope, dest, "copy", id, text, command, local),
      text,
    );
    assert.deepEqual(
      calls.at(-1),
      fileSource === "local"
        ? [
            { kind: "project", id: "p" },
            { kind: "pull-request", id: "pull-1" },
          ]
        : [
            {
              kind: "file",
              path: source.path,
              projectId: "p",
              ref: sha,
              refOrigin,
            },
          ],
    );
  }
});

test("a posted project file URL becomes relative in its own project; a read-only reply does not consume it", async (t) => {
  let writable = true;
  const command = fixture(t, (name) =>
    name === "channel.get"
      ? { id: "channel", projectId: "p", canPost: writable }
      : undefined,
  );
  const input =
    "![Flow](" + origin + "/projects/FLOW/files/docs/assets/flow.png)";
  rememberBlocks(scope, thread, "drag", id, input);
  assert.equal(
    await readBlocks(scope, dest, "drag", id, input, command),
    "![Flow](../docs/assets/flow.png)",
  );
  writable = false;
  assert.equal(await readBlocks(scope, thread, "drag", id, input, command), "");
});

test("a clipboard marker from a different registration keeps relative paths plain and masks private labels", async (t) => {
  const command = fixture(t);
  const url = "thread://" + id;
  const input = `[Private thread title](${url}) and ![](assets/flow.png)`;
  rememberBlocks({ ...scope, memberId: "previous" }, source, "copy", id, input);
  assert.equal(
    await readBlocks(scope, dest, "copy", id, input, command),
    `[Private conversation](${url}) and ![](assets/flow.png)`,
  );
});
