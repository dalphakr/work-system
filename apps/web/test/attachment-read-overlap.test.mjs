import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

async function fixture(t) {
  const dom = new JSDOM('<!doctype html><main id="app"></main>', {
    url: "http://localhost",
  });
  for (const key of [
    "window",
    "document",
    "location",
    "Element",
    "HTMLElement",
    "Node",
    "customElements",
    "getComputedStyle",
  ]) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import(
    "@tanstack/react-query"
  );
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  const { AttachmentFile } = await vite.ssrLoadModule(
    "/src/features/local/attachment-file.tsx",
  );
  const { attachmentMetaKey } = await vite.ssrLoadModule(
    "/src/features/conversations/data.ts",
  );
  const { CommandError } = await vite.ssrLoadModule("/src/api.ts");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    root.unmount();
    client.clear();
    await vite.close();
    dom.window.close();
  });
  const id = "2db54b4b-1acf-4d13-a771-d98f58cdc290";
  const session = { workspace: { id: "workspace" }, member: { id: "reader" } };
  return {
    client,
    root,
    vite,
    h: React.createElement,
    QueryClientProvider,
    AttachmentFile,
    CommandError,
    id,
    session,
    attachmentMetaKey,
  };
}

test("a small posted text download can finish first, but cannot display after the File's metadata check refuses access", async (t) => {
  const {
    client,
    root,
    h,
    QueryClientProvider,
    AttachmentFile,
    CommandError,
    id,
    session,
    attachmentMetaKey,
  } = await fixture(t);
  const metadata = Promise.withResolvers();
  const bytes = Promise.withResolvers();
  const secret = "previously readable";
  const file = { id, name: "sample.txt", ready: true, size: secret.length };
  client.setQueryData(attachmentMetaKey({ session }, id, false), {
    source: "remote",
    file,
  });
  const command = async ({ name }) => {
    if (name === "attachment.get") return metadata.promise;
    assert.equal(name, "attachment.read");
    bytes.resolve();
    return { data: btoa(secret) };
  };
  root.render(
    h(
      QueryClientProvider,
      { client },
      h(AttachmentFile, {
        id,
        session,
        location: { kind: "file" },
        command,
        navigate() {},
      }),
    ),
  );
  await Promise.race([
    bytes.promise,
    wait(4000, undefined, { ref: false }).then(() =>
      assert.fail("no overlapping byte read"),
    ),
  ]);
  await wait(25);
  assert.equal(document.body.textContent.includes(secret), false);
  metadata.reject(new CommandError("forbidden", "Access revoked", 403));
  for (let i = 0; i < 100 && !document.body.textContent.includes("access"); i++)
    await wait(20);
  assert.match(document.body.textContent, /access/i);
  assert.equal(document.body.textContent.includes(secret), false);
});

test("only a fresh authorized body confirms deletion, even with warm metadata, revocation and late responses", async (t) => {
  const {
    client,
    root,
    vite,
    h,
    QueryClientProvider,
    CommandError,
    id,
    session,
    attachmentMetaKey,
  } = await fixture(t);
  const { PostedConversationBody } = await vite.ssrLoadModule(
    "/src/features/conversations/posted-conversation-body.tsx",
  );
  const { key } = await vite.ssrLoadModule(
    "/src/features/conversations/data.ts",
  );
  const posted = (status, postId = "visible-copy") => ({
    id: postId,
    channelId: "room",
    authorId: "writer",
    type: "thread",
    body: `[old-name](attachment://${id})`,
    attachmentStates: [{ id, status }],
  });
  const calls = [];
  const command = async ({ name }, input, signal) => {
    if (name === "thread.get" || name === "attachment.get") {
      const request = Promise.withResolvers();
      calls.push({ ...request, name, input, signal });
      return request.promise;
    }
    return { projects: [], members: [], channels: [] };
  };
  function show(status, as = session, postId) {
    const thread = posted(status, postId);
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(PostedConversationBody, {
          session: as,
          thread,
          stored: thread,
          command,
          navigate() {},
        }),
      ),
    );
  }
  async function until(predicate) {
    for (let i = 0; i < 200 && !predicate(); i++) await wait(10);
    assert.ok(predicate(), document.body.textContent);
  }
  const deleted = () =>
    document.body.textContent.includes("This file was deleted.");
  const locked = () =>
    document.body.textContent.includes("You don't have access to this file.");
  const safe = () => {
    assert.ok(locked());
    assert.ok(!deleted());
    assert.doesNotMatch(document.body.textContent, /old-name|cached-secret/);
    assert.equal(document.querySelector("button,a,img"), null);
  };
  client.setQueryData(attachmentMetaKey({ session }, id, false), {
    source: "remote",
    file: { id, name: "cached-secret", ready: true, size: 24 },
  });
  client.setQueryData(
    [...key({ session }), "deleted-attachments", "visible-copy"],
    [id],
  );
  show("unavailable");
  await until(locked);
  safe();
  assert.equal(calls.length, 0);
  show("deleted");
  await until(() => calls.length === 1);
  safe();
  assert.equal(calls[0].name, "thread.get");
  assert.deepEqual(calls[0].input, { threadId: "visible-copy" });
  // A membership event invalidates the first request before it returns.
  const refresh = () =>
    client.invalidateQueries({ queryKey: key({ session }) });
  const denied = refresh();
  await until(() => calls.length === 2);
  assert.equal(calls[0].signal.aborted, true);
  calls[1].reject(new CommandError("not_found", "Not found", 404));
  await denied;
  calls[0].resolve({ thread: posted("deleted") });
  await wait(0);
  safe();
  const allowed = refresh();
  await until(() => calls.length === 3);
  calls[2].resolve({ thread: posted("deleted") });
  await allowed;
  await until(deleted);
  assert.equal(document.querySelector("button,a,img"), null);
  const again = refresh();
  await until(locked);
  safe();
  calls[3].resolve({ thread: posted("unavailable") });
  await again;
  safe();
  show("deleted", { ...session, member: { id: "other" } });
  await until(() => calls.length === 5);
  safe();
  show("deleted", session, "other-post");
  await until(() => calls.length === 6);
  assert.equal(calls[4].signal.aborted, true);
  calls[4].resolve({ thread: posted("deleted") });
  calls[5].resolve({ thread: posted("deleted") }); // mismatched response
  await until(() => client.isFetching() === 0);
  safe();
  show("ready", session, "other-post");
  await until(() => calls.length === 7);
  assert.equal(calls[6].name, "attachment.get");
  assert.doesNotMatch(document.body.textContent, /old-name|cached-secret/);
  calls[6].reject(new CommandError("not_found", "Not found", 404));
  await until(locked);
  safe();
  const restored = refresh();
  await until(() => calls.length === 8);
  assert.equal(calls[7].name, "attachment.get");
  calls[7].resolve({
    id,
    name: "allowed.txt",
    ready: true,
    size: 4,
    preview: null,
  });
  await restored;
  await until(() => document.body.textContent.includes("allowed.txt"));
  show("unavailable", session, "other-post");
  await until(locked);
  safe();
});
