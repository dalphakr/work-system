import assert from "node:assert/strict";
import test from "node:test";
import {
  bindPluginQuote,
  cancelQuoteExpansion,
  commentJump,
  commentsDrawer,
  commitPluginQuote,
  finishQuoteExpansion,
  openPluginCommentQuote,
  registerCommentFrame,
  takeCommentJump,
} from "../src/features/plugins/comment-origin.ts";

const target = {
  source: "installed",
  pluginId: "crm",
  entrypoint: "file",
  projectId: "p",
  fileSource: "remote",
  filePath: "Clients/Hanbit.company",
  ref: "a".repeat(40),
  refOrigin: { kind: "pull", pullId: "qa-pr" },
};
const origin = {
  workspaceId: "w",
  memberId: "m",
  frameId: "first",
  target,
  checkout: null,
};
const session = { workspace: { id: "w" }, member: { id: "m" } };
const file = { projectId: "p", path: target.filePath };
test("a Drawer quote returns only to its original File, or reopens its checked PR source once", async (t) => {
  let visible = true;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    if (path.endsWith("/fileChannel.get"))
      return Response.json({
        canPost: true,
        channelId: "ch",
        threadCount: 1,
        parents: [],
        anchors: visible
          ? [
              {
                threadId: "comment",
                authorId: "m",
                postedAt: "2026-11-28T03:00:00.000Z",
                isPrivate: false,
                anchor: {
                  plugin: "crm",
                  data: { field: "owner" },
                  label: "Owner",
                },
              },
            ]
          : [],
      });
    assert.equal(path, "/api/commands/plugin.resolveProjectFile");
    assert.deepEqual(JSON.parse(options.body), {
      projectId: "p",
      filePath: file.path,
      kind: "folder",
      ref: target.ref,
      refOrigin: target.refOrigin,
    });
    return Response.json({
      viewer: {
        pluginId: "11111111-1111-4111-8111-111111111111",
        releaseId: "22222222-2222-4222-8222-222222222222",
        preview: null,
      },
    });
  });
  const { pluginOrigin } = JSON.parse(commentsDrawer(origin).id);
  const reached = [],
    opened = [];
  const click = (s = session) =>
    openPluginCommentQuote(
      pluginOrigin,
      file,
      "comment",
      s,
      (place) => opened.push(place),
      new AbortController().signal,
    );
  const remove = registerCommentFrame(origin, async (id) => {
    reached.push(id);
  });
  try {
    await click({ workspace: session.workspace, member: { id: "other" } });
    await click();
    assert.deepEqual(reached, ["comment"]);
    assert.deepEqual(opened, []);
  } finally {
    remove();
  }
  visible = false;
  await click();
  assert.deepEqual(opened, []);
  visible = true;
  await click();
  assert.equal(opened.length, 1);
  const ticket = commentJump(opened[0]);
  assert.equal(
    takeCommentJump(ticket, {
      ...origin,
      target: { ...target, ref: "b".repeat(40) },
    }),
    undefined,
  );
  assert.equal(
    takeCommentJump(ticket, { ...origin, frameId: "reopened" }),
    "comment",
  );
  assert.equal(takeCommentJump(ticket, origin), undefined);
});

test("a quote moved with its Drawer can only post under the expanded File's checked grant", async (t) => {
  const text = { line: 1, quote: "Release notes.", prefix: "", suffix: "" };
  const key = "live-drawer-quote";
  const submit = (signal = new AbortController().signal) =>
    commitPluginQuote(
      key,
      session,
      file,
      {
        requestId: "12345678-4321-4210-8210-123456789abc",
        body: "Hello",
        isPrivate: false,
      },
      signal,
    );
  const unregister = registerCommentFrame(origin, async () => {});
  bindPluginQuote(key, origin, "before", text, "v1");
  unregister();
  const expanded = { ...origin, frameId: "right" };
  const cleanup = registerCommentFrame(expanded, async () => {});
  t.after(() => {
    cleanup();
    cancelQuoteExpansion(key);
  });
  const requests = [];
  let permitted = true;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    const input = JSON.parse(options.body);
    assert.equal(input.viewId, "after");
    requests.push(path);
    if (path.endsWith("/plugin.viewStatus"))
      return Response.json({
        state: "active",
        writable: false,
        canComment: permitted,
        attachment: false,
      });
    assert.equal(path, "/api/commands/plugin.comments.create");
    assert.deepEqual(input.anchor, text);
    return Response.json({
      id: "posted",
      body: "Hello",
      firstLine: "Hello",
      authorId: "m",
      createdAt: new Date().toISOString(),
      replyCount: 0,
      isPrivate: false,
      anchor: text,
      viaPlugin: "crm",
    });
  });
  const posting = submit();
  finishQuoteExpansion(key, expanded, "v2", "wrong");
  finishQuoteExpansion(key, expanded, "v1", "before");
  const elsewhere = { ...expanded, memberId: "other", frameId: "other-frame" };
  const remove = registerCommentFrame(elsewhere, async () => {});
  finishQuoteExpansion(key, elsewhere, "v1", "wrong");
  remove();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, []);
  finishQuoteExpansion(key, expanded, "v1", "after");
  assert.equal((await posting).id, "posted");
  assert.deepEqual(requests, [
    "/api/commands/plugin.viewStatus",
    "/api/commands/plugin.comments.create",
  ]);
  permitted = false;
  await assert.rejects(submit, /Commenting is unavailable/);
  bindPluginQuote(key, expanded, "after", text, "v1");
  const closed = submit();
  cancelQuoteExpansion(key);
  await assert.rejects(closed, /original file/);
});
