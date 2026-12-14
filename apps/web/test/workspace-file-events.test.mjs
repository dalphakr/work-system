import assert from "node:assert/strict";
import test from "node:test";
import { viewGateway } from "../src/features/plugins/gateway.ts";
import { mediaUrl } from "../src/features/plugins/media.ts";
import { remoteFileUpdates } from "../src/features/plugins/remote-file-updates.ts";
import {
  workspaceEventStream,
  workspaceFileEvent,
} from "../src/workspace-events.ts";

const identity = { workspaceId: "workspace", memberId: "reader" };
const projectId = "project",
  path = "docs/notes.md",
  uri = "ws-file://DEMO/docs/notes.md";
const target = {
  source: "installed",
  entrypoint: "file",
  projectId,
  filePath: path,
  fileSource: "remote",
  pluginId: "viewer",
};
const context = {
  workspace: { id: identity.workspaceId },
  member: { id: identity.memberId },
  file: { projectId, path, resourceUri: uri, writable: false },
};
const sha = (n) => String(n).repeat(40);
function tree(sequence, commitSha, paths = [path], project = projectId) {
  return JSON.stringify({
    sequence,
    type: "file.treeChanged",
    payload: { projectId: project, commitSha, paths },
  });
}
function fixture() {
  const events = new EventTarget();
  const life = new AbortController();
  const stream = workspaceEventStream(identity, events, life.signal);
  const accessEvents = new EventTarget();
  let state = "active";
  const access = {
    get: () => ({ state }),
    subscribe(listener) {
      accessEvents.addEventListener("change", listener);
      return () => accessEvents.removeEventListener("change", listener);
    },
    set(value) {
      state = value;
      accessEvents.dispatchEvent(new Event("change"));
    },
  };
  const notices = [];
  const updates = remoteFileUpdates(
    target,
    context,
    access,
    events,
    life.signal,
    (uri) => notices.push(uri),
  );
  assert.ok(updates);
  return { events, life, stream, access, notices, updates };
}

test("one workspace cursor relays repository changes and private comment renames separately", () => {
  const { events, life, stream } = fixture();
  const details = [];
  events.addEventListener(workspaceFileEvent, (e) => details.push(e.detail));
  const project = {
    projectId,
    commitSha: sha(1),
    paths: ["docs/old.md", path],
  };
  const event = JSON.stringify({
    sequence: 1,
    type: "file.treeChanged",
    payload: { ...project, channelId: "must not be forwarded" },
    memberId: "other",
  });
  stream.receive(event);
  stream.receive(event);
  stream.receive(tree(2, sha(1), project.paths));
  const rename = {
    projectId,
    channelId: "comment-channel",
    oldPath: "docs/old.md",
    newPath: path,
  };
  const moved = JSON.stringify({
    sequence: 3,
    type: "fileChannel.pathChanged",
    payload: rename,
  });
  stream.receive(moved);
  stream.receive(moved);
  stream.receive(tree(4, sha(2), ["../invalid"]));
  assert.deepEqual(details, [
    { ...identity, type: "file.treeChanged", payload: project },
    { ...identity, type: "fileChannel.pathChanged", payload: rename },
  ]);
  assert.equal(stream.after, 4);
  // Returning to an older Git head is a real change after an intervening head.
  stream.receive(tree(5, sha(2)));
  stream.receive(tree(6, sha(1)));
  assert.equal(details.length, 4);
  life.abort();
  stream.receive(tree(7, sha(3)));
  assert.equal(details.length, 4);
});

test("only the matching default-branch File follows a push, preserving pinned, nested, and local sources", () => {
  const { events, life, stream, access, notices, updates } = fixture();
  for (const other of [
    { ...target, ref: sha(1), refOrigin: { kind: "pull", pullId: "pr" } },
    { ...target, entrypoint: "preview" },
    { ...target, entrypoint: "preview", ref: sha(1) },
    { ...target, fileSource: "local" },
    { ...target, entrypoint: "global" },
  ])
    assert.equal(
      remoteFileUpdates(
        other,
        context,
        access,
        events,
        life.signal,
        assert.fail,
      ),
      undefined,
    );
  assert.equal(
    remoteFileUpdates(
      target,
      { ...context, file: { ...context.file, ref: sha(2) } },
      access,
      events,
      life.signal,
      assert.fail,
    ),
    undefined,
  );
  stream.receive(tree(1, sha(1), [path], "another-project"));
  stream.receive(tree(2, sha(2), ["docs/other.md"]));
  updates.start();
  assert.deepEqual(notices, []);
  stream.receive(tree(3, sha(3)));
  stream.receive(tree(4, sha(3)));
  assert.deepEqual(notices, [uri]);
  for (const scope of [
    { ...identity, memberId: "another-member" },
    { ...identity, workspaceId: "another-workspace" },
  ]) {
    workspaceEventStream(scope, events, life.signal).receive(tree(5, sha(4)));
  }
  assert.deepEqual(notices, [uri]);
});

test("a push before initialization or during an access check is delivered only when readable", () => {
  const { stream, updates, access, notices } = fixture();
  stream.receive(tree(1, sha(1)));
  access.set("checking");
  updates.start();
  assert.deepEqual(notices, []);
  stream.receive(tree(2, sha(2)));
  access.set("active");
  assert.deepEqual(notices, [uri]);
  access.set("checking");
  stream.receive(tree(3, sha(3)));
  access.set("revoked");
  assert.deepEqual(notices, [uri]);
});

test("late file and media responses cannot update a revoked, superseded, or signed-out frame", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(String(url).endsWith("/plugin.readResource"));
    assert.deepEqual(JSON.parse(options.body), { viewId: "grant", uri });
    const pending = Promise.withResolvers();
    requests.push(pending);
    return pending.promise;
  });
  for (const action of ["push", "permission", "switch account"]) {
    const { life, stream, access, updates } = fixture();
    const view = { viewId: "grant", hostContext: context };
    updates.start();
    const signal = updates.signalFor(uri);
    const gateway = viewGateway(target, view, life.signal);
    const count = requests.length;
    const read = gateway.resource(uri, signal);
    const ticket = Promise.withResolvers();
    const media = mediaUrl(
      view,
      { uri },
      updates.signalFor,
      () => ticket.promise,
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests.length, count + 1);
    if (action === "push") stream.receive(tree(1, sha(1)));
    if (action === "permission") {
      access.set("checking");
      access.set("revoked");
    }
    if (action === "switch account") life.abort();
    assert.equal(signal.aborted, true);
    requests[count].resolve(
      Response.json({ contents: [{ uri, text: "old contents" }] }),
    );
    ticket.resolve({
      url: "https://workspace.example.test/old-media",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    const results = await Promise.allSettled([read, media]);
    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason.name, "AbortError");
    }
    if (action === "push") {
      const refreshed = gateway.resource(uri, updates.signalFor(uri));
      await new Promise((resolve) => setImmediate(resolve));
      requests[count + 1].resolve(
        Response.json({ contents: [{ uri, text: "after the push" }] }),
      );
      assert.deepEqual((await refreshed).contents, [
        { uri, text: "after the push" },
      ]);
    }
    life.abort();
  }
});
