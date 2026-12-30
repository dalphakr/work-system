import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { conversationDraftStorage } from "../src/features/account/shell-storage.ts";
import {
  fileCommentDraftKey,
  readFileCommentDraft,
  saveFileCommentDraft,
} from "../src/features/local/file-comment-draft.ts";

test("the account shell stores one file-source draft without plugin anchors or stale writes", () => {
  const session = { workspace: { id: "ws" }, member: { id: "author" } };
  const file = { projectId: "project", path: "test.ts" };
  const source = { folder: "/private/synthetic", revision: "main" };
  const key = fileCommentDraftKey(session, file, file, source);
  assert.equal(key.includes(source.folder), false);
  const entries = new Map();
  const storage = conversationDraftStorage(session, {
    getItem: (name) => entries.get(name),
    setItem: (name, value) => entries.set(name, value),
    removeItem: (name) => entries.delete(name),
  });
  const draft = {
    body: "[File](https://example.test)",
    privatePost: true,
    anchor: { quote: "text", prefix: "", suffix: "", line: 1 },
    mentions: [{ ordinal: 0, ...file }],
  };
  const first = saveFileCommentDraft(key, storage, null, draft);
  assert.deepEqual(readFileCommentDraft(key, storage).draft, draft);
  assert.equal(
    saveFileCommentDraft(key, storage, first.raw, {
      ...draft,
      anchor: { plugin: "app", data: "private", label: "Plugin anchor" },
    }),
    undefined,
  );
  const edited = { ...draft, body: "Newer edit", mentions: [] };
  const next = saveFileCommentDraft(key, storage, first.raw, edited);
  assert.equal(
    saveFileCommentDraft(key, storage, first.raw, {
      ...draft,
      body: "",
      anchor: null,
    }),
    undefined,
  );
  assert.deepEqual(readFileCommentDraft(key, storage).draft, edited);
  saveFileCommentDraft(key, storage, next.raw, {
    ...edited,
    body: "",
    anchor: null,
  });
  assert.equal(readFileCommentDraft(key, storage).draft, undefined);
});

test("01 I-15: closing an inline file comment and opening Comments restores the draft", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const originals = new Map();
  for (const key of [
    "window",
    "document",
    "location",
    "localStorage",
    "customElements",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "MutationObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "CustomEvent",
    "DOMParser",
    "DOMRect",
    "Range",
    "Selection",
  ]) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: dom.window[key],
    });
  }
  originals.set(
    "WebSocket",
    Object.getOwnPropertyDescriptor(globalThis, "WebSocket"),
  );
  globalThis.WebSocket = class {
    close() {}
  };
  globalThis.ResizeObserver = globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.PointerEvent = window.MouseEvent;
  HTMLElement.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => [];
  Range.prototype.getBoundingClientRect = () => DOMRect.fromRect({});
  const [
    { createElement },
    { createRoot },
    { QueryClient, QueryClientProvider },
  ] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("@tanstack/react-query"),
  ]);
  const { userEvent } = await import("@testing-library/user-event");
  const user = userEvent.setup();
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    appType: "custom",
    logLevel: "error",
  });
  const { FileComments } = await vite.ssrLoadModule(
    "/src/features/local/file-comments.tsx",
  );
  const { addressKey, rememberQuote } = await vite.ssrLoadModule(
    "/src/features/local/file-comment-state.ts",
  );
  const { handleFileAction } = await vite.ssrLoadModule(
    "/src/features/local/file-navigation.ts",
  );
  const { TooltipProvider } = await vite.ssrLoadModule(
    "@work-system/ui/components/ui/tooltip",
  );
  const { FrameNavigation } = await vite.ssrLoadModule(
    "/src/location-link.tsx",
  );
  const host = document.querySelector("main");
  const renderErrors = [];
  const recordError = (error) => {
    console.error(error);
    renderErrors.push(error);
  };
  const root = createRoot(host, {
    onUncaughtError: recordError,
    onRecoverableError: recordError,
  });
  let client;
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    root.unmount();
    client?.clear();
    globalThis.fetch = originalFetch;
    delete globalThis.ResizeObserver;
    delete globalThis.IntersectionObserver;
    await vite.close();
    dom.window.close();
    await delay(20);
    for (const [key, previous] of originals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    }
  });
  const session = { workspace: { id: "workspace" }, member: { id: "member" } };
  const file = { projectId: "project", path: "src/ledger.ts" };
  const anchor = { quote: "line 342", prefix: "", suffix: "", line: 342 };
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:7777",
      token: "synthetic",
    }),
  };
  let projectAccess = true;
  let canPost = true;
  let localPaths = [file.path, "src/other.ts"];
  const folder = "/synthetic/qa";
  let branch = "main";
  let postError = true;
  const posts = [];
  const fixtureErrors = [];
  const channel = {
    id: "file-channel",
    name: file.path,
    description: "",
    memberCount: 1,
    participants: [],
    unreadNotifications: 0,
    canPost: true,
    notificationLevel: "mentions",
    unreadCount: 0,
    type: "file",
    projectId: file.projectId,
    folderPath: "src",
    isDefault: false,
    joined: true,
    archived: false,
    unread: false,
    lastReadAt: null,
    creatorId: session.member.id,
    createdAt: "2026-12-13T00:00:00Z",
  };
  const project = {
    id: file.projectId,
    name: "Ledger",
    identifier: "LED",
    defaultBranch: "main",
    role: "member",
    access: "granted",
    visibility: "private",
    repository: "test/ledger",
    archived: false,
    members: [],
  };
  let published;
  globalThis.fetch = async (url, request) => {
    const name = decodeURIComponent(String(url).split("/").at(-1));
    if (name === "local.files.listTree")
      return Response.json({ paths: localPaths, branch, folderPath: folder });
    if (name === "local.files.pathInfo")
      return Response.json({
        branch,
        kind: localPaths.includes(JSON.parse(request.body).path)
          ? "file"
          : "missing",
      });
    if (name === "projects.get") {
      if (!projectAccess)
        return Response.json(
          { error: { code: "not_found", message: "Project not found." } },
          { status: 404 },
        );
      return Response.json(project);
    }
    if (name === "fileChannel.get")
      return Response.json({
        canPost,
        pathState: "present",
        channelId: published ? channel.id : null,
        threadCount: published ? 1 : 0,
        parents: [],
        anchors: [],
      });
    fixtureErrors.push(name);
    return Response.json(
      { error: { code: "not_found", message: "Unmapped command." } },
      { status: 404 },
    );
  };
  async function command(definition, input) {
    try {
      definition.input.parse(input);
      const result = (raw) => definition.output.parse(raw);
      switch (definition.name) {
        case "agentRun.list":
          return result({ runs: [] });
        case "member.list":
          return result({ members: [] });
        case "unread.getSummary":
          return result({
            channels: [],
            unreadChannelIds: [],
            unreadThreadIds: [],
            notifications: 0,
            threads: 0,
            home: 0,
            dm: 0,
            dock: 0,
          });
        case "channel.list":
          return result([channel]);
        case "channel.get":
          return result(channel);
        case "projects.get":
          return result(project);
        case "thread.listInChannel":
          return result({
            threads: published ? [published] : [],
            nextBefore: null,
          });
        case "fileChannel.ensure":
          return result({ channelId: channel.id });
        case "fileChannel.listActivity":
          return result({ items: [], nextBefore: null });
        case "preference.getSendKey":
          return result({ sendKey: "mod_enter" });
        case "thread.create": {
          posts.push(input);
          if (postError) break;
          published = result({
            id: input.id,
            rootId: input.id,
            channelId: channel.id,
            parentThreadId: null,
            authorId: session.member.id,
            authorAgent: null,
            body: input.body,
            isFollowing: false,
            savedState: null,
            agentPostKind: null,
            type: "thread",
            isPrivate: input.visibility === "private",
            sendToChannel: false,
            createdAt: "2026-12-13T00:00:00Z",
            publishedAt: null,
            editedAt: null,
            deletedAt: null,
            source: null,
            shared: false,
            sourceDeleted: false,
            replyCount: 0,
            shareCount: 0,
            reactions: [],
          });
          return published;
        }
        default:
          assert.fail(`Unmapped command: ${definition.name}`);
      }
    } catch (error) {
      fixtureErrors.push(`${definition.name}: ${error.message}`);
      throw error;
    }
    throw new Error("Temporary posting error.");
  }
  async function waitFor(read, description) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value;
      await delay(10);
    }
    assert.fail(description);
  }
  function mount(location, account) {
    client?.clear();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          TooltipProvider,
          {},
          createElement(
            FrameNavigation.Provider,
            { value: { drawer: true, navigate() {} } },
            createElement(FileComments, {
              location,
              session: account,
              placement: "drawer",
              navigate() {},
              setTitle() {},
              command,
            }),
          ),
        ),
      ),
    );
  }
  const currentEditor = () => host.querySelector('[contenteditable="true"]');
  const composerQuote = () =>
    host.querySelector('[data-slot="composer-quote"]');
  async function open(location, account = session) {
    mount(location, account);
    return waitFor(currentEditor, "comment editor did not open");
  }
  async function close() {
    root.render(null);
    await waitFor(() => !host.firstChild, "drawer did not close");
  }
  async function commentsLocation(target = file, workingCopy = true) {
    let location;
    await handleFileAction(
      (next) => {
        location = next;
      },
      "LED",
      target,
      "open-comments",
      workingCopy,
    );
    return location;
  }
  const privateOption = () => host.querySelector('label [role="checkbox"]');
  const send = () => host.querySelector('button[aria-label="Send"]')?.click();
  const localDraftKey = fileCommentDraftKey(session, file, file, {
    folder,
    revision: branch,
  });
  const quoteKey = rememberQuote(
    addressKey(session, file),
    anchor,
    localDraftKey,
  );
  const editor = await open({
    kind: "fileComments",
    id: JSON.stringify({ ...file, workingCopy: true, quoteKey }),
  });
  assert.equal(composerQuote()?.textContent, anchor.quote);
  editor.editor.commands.insertContent("Keep this unsent note");
  await waitFor(
    () => editor.textContent === "Keep this unsent note",
    "note was not entered",
  );
  await user.click(privateOption());
  assert.equal(privateOption().getAttribute("aria-checked"), "true");
  await close();
  const comments = await commentsLocation();
  let reopened = await open(comments);
  assert.equal(reopened.textContent, "Keep this unsent note");
  assert.equal(composerQuote()?.textContent, anchor.quote);
  assert.equal(privateOption().getAttribute("aria-checked"), "true");
  canPost = false;
  await client.invalidateQueries({ queryKey: ["file-comments"] });
  await waitFor(
    () => !currentEditor(),
    "revoked write access still showed the draft",
  );
  assert.equal(host.textContent.includes("Keep this unsent note"), false);
  assert.equal(composerQuote(), null);
  canPost = true;
  await client.invalidateQueries({ queryKey: ["file-comments"] });
  reopened = await waitFor(
    currentEditor,
    "authorized comment editor did not return",
  );
  assert.equal(reopened.textContent, "Keep this unsent note");
  assert.equal(composerQuote()?.textContent, anchor.quote);
  await user.click(
    composerQuote().querySelector('button[aria-label="Remove quote"]'),
  );
  assert.equal(composerQuote(), null);
  await close();

  const otherQuote = rememberQuote(
    addressKey(session, file),
    {
      ...anchor,
      quote: "another line",
    },
    localDraftKey,
  );
  reopened = await open({
    ...comments,
    id: JSON.stringify({ ...file, workingCopy: true, quoteKey: otherQuote }),
  });
  assert.equal(reopened.textContent, "Keep this unsent note");
  assert.equal(composerQuote(), null);
  send();
  await waitFor(
    () => host.textContent.includes("Temporary posting error."),
    "post failure was not shown",
  );
  assert.equal(posts[0]?.visibility, "private");
  assert.equal(posts[0]?.fileAnchor, undefined);
  await close();

  branch = "different-branch";
  assert.equal((await open(comments)).textContent, "");
  await close();
  branch = "main";

  for (const [location, account] of [
    [await commentsLocation({ ...file, path: "src/other.ts" }), session],
    [await commentsLocation(file, false), session],
    [await commentsLocation({ ...file, ref: "a".repeat(40) }, false), session],
    [comments, { ...session, member: { id: "other" } }],
    [comments, { ...session, workspace: { id: "other" } }],
  ]) {
    assert.equal((await open(location, account)).textContent, "");
    await close();
  }
  projectAccess = false;
  mount(comments, session);
  await waitFor(
    () =>
      client.getQueryState([
        "file-project",
        "workspace",
        "member",
        file.projectId,
      ])?.status === "error",
    "read denial not observed",
  );
  assert.equal(currentEditor(), null);
  assert.equal(host.textContent.includes("Keep this unsent note"), false);
  await close();
  projectAccess = true;
  canPost = false;
  mount(comments, session);
  await waitFor(
    () =>
      client.getQueryState([
        "file-project",
        "workspace",
        "member",
        file.projectId,
      ])?.status === "success",
    "project read not observed",
  );
  assert.equal(currentEditor(), null);
  await close();
  canPost = true;
  localPaths = ["src/other.ts"];
  assert.equal((await open(comments)).textContent, "");
  await close();
  localPaths = [file.path, "src/other.ts"];
  // A fresh client and composer restore the device's snapshot after an error.
  reopened = await open(comments);
  assert.equal(reopened.textContent, "Keep this unsent note");
  assert.equal(privateOption().getAttribute("aria-checked"), "true");
  postError = false;
  send();
  await waitFor(
    () =>
      host
        .querySelector('[data-conversation-channel="file-channel"]')
        ?.textContent.includes("Keep this unsent note") &&
      !currentEditor()?.textContent,
    "successful post did not appear in the file discussion with the draft cleared",
  );
  assert.equal(posts.length, 2);
  await close();
  // The posted thread no longer appears after the last visible comment is deleted.
  published = undefined;
  reopened = await open(comments);
  assert.equal(reopened.textContent, "");
  reopened.editor.commands.insertContent("Discard this text");
  await waitFor(
    () => reopened.textContent === "Discard this text",
    "replacement note was not entered",
  );
  reopened.editor.commands.clearContent();
  await waitFor(() => !reopened.textContent, "draft was not emptied");
  await close();
  assert.equal((await open(comments)).textContent, "");
  await close();
  assert.deepEqual(fixtureErrors, []);
  assert.deepEqual(renderErrors, []);
});
