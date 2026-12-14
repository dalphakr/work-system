import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  conversationDraftKey,
  conversationDraftStorage,
  layoutKey,
  openShellStorage,
} from "../src/features/account/shell-storage.ts";
import { DescriptionDraft } from "../src/features/projects/description-draft.ts";
import {
  preferredMergeMethod,
  saveMergeMethod,
} from "../src/features/projects/merge-method.ts";
import { readRecents, writeRecents } from "../src/features/search/state.ts";
import {
  readStorage,
  readStorageJson,
  removeStorage,
  storageArea,
  writeStorage,
} from "../src/storage.ts";

const session = {
  workspace: { id: "ws-1", name: "Work System" },
  member: { id: "member-1", name: "Alice", role: "member" },
};

function installGlobal(t, name, descriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    ...descriptor,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}

function throwingStorage(
  readError = new DOMException("Storage access denied.", "SecurityError"),
  writeError = new DOMException(
    "Storage quota exceeded.",
    "QuotaExceededError",
  ),
) {
  return {
    getItem() {
      throw readError;
    },
    setItem() {
      throw writeError;
    },
    removeItem() {
      throw writeError;
    },
  };
}

function writeOnlyFailingStorage(
  backing = new Map(),
  writeError = new DOMException(
    "Storage quota exceeded.",
    "QuotaExceededError",
  ),
) {
  const attempts = [];
  return {
    attempts,
    storage: {
      getItem: (key) => backing.get(key) ?? null,
      setItem(key, value) {
        attempts.push({ op: "set", key, value });
        throw writeError;
      },
      removeItem(key) {
        attempts.push({ op: "remove", key });
        throw writeError;
      },
    },
  };
}

const captured = {
  filesMenuProps: null,
  pullComposerProps: null,
  lastEditorProps: null,
};

const spyPlugin = {
  name: "storage-test-spy",
  enforce: "pre",
  resolveId(source) {
    if (source === "@work-system/ui/patterns/files/index")
      return "\0spy-files-menu";
    if (source === "@work-system/ui/patterns/composer/composer")
      return "\0spy-composer";
    if (source === "@work-system/editor") return "\0spy-editor";
    return null;
  },
  load(id) {
    if (id === "\0spy-files-menu") {
      return `
        import React from "react";
        export function ProjectFilesMenu(props) {
          globalThis.__storageTestCaptured.filesMenuProps = props;
          return React.createElement("div", { "data-files-menu": props.projectId }, (props.paths ?? []).join(","));
        }
      `;
    }
    if (id === "\0spy-composer") {
      return `
        import React from "react";
        export function Composer(props) {
          globalThis.__storageTestCaptured.pullComposerProps = props;
          return React.createElement("div", { "data-composer": "true" }, props.editor);
        }
      `;
    }
    if (id === "\0spy-editor") {
      return `
        import React from "react";
        export function MarkdownEditor(props) {
          globalThis.__storageTestCaptured.lastEditorProps = props;
          return React.createElement("div", { "data-editor": "true" }, props.value ?? "");
        }
      `;
    }
    return null;
  },
};

globalThis.__storageTestCaptured = captured;

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
  plugins: [spyPlugin],
});

test.after(async () => {
  await vite.close();
  delete globalThis.__storageTestCaptured;
});

const { FilesSidebar } = await vite.ssrLoadModule(
  "/src/features/local/files-sidebar.tsx",
);
const { ProjectPullComposer } = await vite.ssrLoadModule(
  "/src/features/projects/pull-composer.tsx",
);
const { PostComposer, reviewReplyId } = await vite.ssrLoadModule(
  "/src/features/conversations/composer.tsx",
);
const { useFileMentionSelection } = await vite.ssrLoadModule(
  "/src/features/conversations/file-mention-selection.ts",
);
const { applyDataVersion } = await vite.ssrLoadModule(
  "/src/features/projects/data-apply.ts",
);
const { loadDraft } = await vite.ssrLoadModule(
  "/src/features/projects/pull-draft.ts",
);

test("shared storage helpers swallow access, quota, and JSON parse errors", (t) => {
  installGlobal(t, "localStorage", {
    get() {
      throw new DOMException("Blocked by policy.", "SecurityError");
    },
  });
  installGlobal(t, "sessionStorage", {
    get() {
      throw new DOMException("Blocked by policy.", "SecurityError");
    },
  });
  assert.equal(storageArea("local"), undefined);
  assert.equal(storageArea("session"), undefined);
  assert.equal(readStorage("k"), null);
  assert.equal(readStorageJson("k"), undefined);
  assert.equal(writeStorage("k", "v"), false);
  assert.equal(removeStorage("k"), false);

  const shell = openShellStorage(session);
  assert.equal(shell.read(), null);
  assert.doesNotThrow(() => shell.save("{}"));

  const backing = new Map([["bad-json", "{broken"]]);
  const { storage } = writeOnlyFailingStorage(backing);
  assert.equal(readStorage("bad-json", storage), "{broken");
  assert.equal(readStorageJson("bad-json", storage), undefined);
  assert.equal(writeStorage("k", "v", storage), false);
  assert.equal(removeStorage("k", storage), false);

  const working = new Map();
  const okStorage = {
    getItem: (key) => working.get(key) ?? null,
    setItem: (key, value) => working.set(key, value),
    removeItem: (key) => working.delete(key),
  };
  assert.equal(writeStorage("k", '{"ok":true}', okStorage), true);
  assert.deepEqual(readStorageJson("k", okStorage), { ok: true });
  assert.equal(removeStorage("k", okStorage), true);
  assert.equal(readStorage("k", okStorage), null);
});

test("loadDraft, DescriptionDraft, mergeMethod, and recents survive storage failures in memory", (t) => {
  const attempts = [];
  const baseStorage = throwingStorage();
  installGlobal(t, "localStorage", {
    value: {
      getItem: (key) => baseStorage.getItem(key),
      setItem(key, value) {
        attempts.push({ op: "set", key, value });
        baseStorage.setItem(key, value);
      },
      removeItem(key) {
        attempts.push({ op: "remove", key });
        baseStorage.removeItem(key);
      },
    },
  });
  const defaults = { draft: true, isPrivate: false };
  assert.deepEqual(loadDraft("pull-draft-key", defaults), {
    ...defaults,
    body: "",
    sendToChannel: false,
    excluded: [],
    excludedData: [],
    attempt: null,
  });
  assert.equal(
    preferredMergeMethod("ws-1", "proj-1", ["squash", "merge"]),
    "squash",
  );
  assert.doesNotThrow(() => saveMergeMethod("ws-1", "proj-1", "merge"));
  assert.deepEqual(readRecents(session), []);
  assert.doesNotThrow(() => writeRecents(session, ["query"]));
  assert.equal(attempts.length, 2);

  const staleId = randomUUID();
  const backing = new Map([
    [
      "author/issue/draft/description",
      JSON.stringify({ id: staleId, base: "", stopped: true }),
    ],
  ]);
  const { storage } = writeOnlyFailingStorage(backing);
  const draft = new DescriptionDraft(storage, "author/issue/draft");
  const request = draft.start(randomUUID(), "Own draft");
  assert.deepEqual(draft.read(), request);
  assert.equal(draft.owns(request), true);
  assert.equal(draft.stop(), request.id);
  assert.equal(draft.owns(request), false);
  assert.equal(draft.stop(), undefined);
});

test("FilesSidebar renders and keeps project and folder interactions working when localStorage throws", (t) => {
  installGlobal(t, "window", {
    value: { location: { origin: "http://127.0.0.1:4173" } },
  });
  installGlobal(t, "location", { value: { origin: "http://127.0.0.1:4173" } });
  const attempts = [];
  const baseStorage = throwingStorage();
  installGlobal(t, "localStorage", {
    value: {
      getItem: (key) => baseStorage.getItem(key),
      setItem(key, value) {
        attempts.push({ op: "set", key, value });
        baseStorage.setItem(key, value);
      },
      removeItem(key) {
        attempts.push({ op: "remove", key });
        baseStorage.removeItem(key);
      },
    },
  });

  const navigated = [];
  const client = new QueryClient();
  client.setQueryData(
    ["local-projects", session.workspace.id, session.member.id],
    [
      {
        id: "proj-1",
        identifier: "APP",
        name: "App",
        repository: "org/app",
        defaultBranch: "main",
        role: "member",
        access: "granted",
        archived: false,
      },
      {
        id: "proj-2",
        identifier: "DOCS",
        name: "Docs",
        repository: "org/docs",
        defaultBranch: "main",
        role: "member",
        access: "granted",
        archived: false,
      },
    ],
  );

  captured.filesMenuProps = null;
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(FilesSidebar, {
        session,
        location: { kind: "files" },
        navigate: (loc) => navigated.push(loc),
        command: async () => ({}),
        setTitle: () => {},
      }),
    ),
  );
  assert.match(html, /data-files-menu="proj-1"/);
  assert.ok(captured.filesMenuProps);

  captured.filesMenuProps.onSelectProject("proj-2");
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0].kind, "project-files");
  captured.filesMenuProps.onExpandedPathsChange(["src", "src/features"]);
  assert.equal(attempts.filter((entry) => entry.op === "set").length, 2);
});

test("ProjectPullComposer keeps draft edits in memory when localStorage throws", (t) => {
  installGlobal(t, "window", {
    value: { location: { origin: "http://127.0.0.1:4173" } },
  });
  installGlobal(t, "location", { value: { origin: "http://127.0.0.1:4173" } });
  const { storage, attempts } = writeOnlyFailingStorage();
  installGlobal(t, "localStorage", { value: storage });

  const issue = {
    threadId: "issue-1",
    projectId: "proj-1",
    identifier: "APP-1",
    title: "Fix storage",
    status: "in_progress",
    branch: "feat/fix-storage",
  };
  const client = new QueryClient();
  const baseKey = ["projects", session.workspace.id, session.member.id];
  client.setQueryData(
    [
      ...baseKey,
      "projects.pull.list",
      { issueId: issue.threadId, includeDataPull: true },
    ],
    { pulls: [] },
  );
  client.setQueryData(
    [...baseKey, "projects.issue.get", { threadId: issue.threadId }],
    issue,
  );
  client.setQueryData(
    [...baseKey, "projects.get", { projectId: issue.projectId }],
    {
      id: "proj-1",
      identifier: "APP",
      name: "App",
      repository: "org/app",
      defaultBranch: "main",
      role: "member",
      access: "granted",
      archived: false,
    },
  );
  client.setQueryData([...baseKey, "github.status", {}], {
    login: "alice",
    needsReconnect: false,
  });

  captured.pullComposerProps = null;
  captured.lastEditorProps = null;
  renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(ProjectPullComposer, {
        p: {
          session,
          location: { kind: "thread", id: issue.threadId },
          navigate: () => {},
          command: async () => ({}),
          setTitle: () => {},
        },
        issue,
        parentPrivate: false,
        onMode: () => {},
      }),
    ),
  );
  assert.ok(captured.lastEditorProps);
  assert.ok(captured.pullComposerProps);

  // Editing the body and toggling sendToChannel keep in-memory state despite QuotaExceededError.
  captured.lastEditorProps.onChange("PR draft body");
  captured.pullComposerProps.onSendToChannelChange(true);
  assert.equal(attempts.length, 2);
  const saved = JSON.parse(attempts[1].value).projectDrafts;
  const latestAttempt = JSON.parse(Object.values(saved)[0]);
  assert.equal(latestAttempt.body, "PR draft body");
  assert.equal(latestAttempt.sendToChannel, true);
});

test("the shell moves only the current member's legacy drafts and preserves edits across layout writes", (t) => {
  const other = { ...session, member: { id: "member-2" } };
  const draftKey = conversationDraftKey(session, "channel-a", "thread-a");
  const otherKey = conversationDraftKey(other, "channel-a", "thread-a");
  const mentionsKey = `${draftKey}:file-mentions`;
  const shellKey = layoutKey(session.workspace.id, session.member.id);
  const items = new Map([
    [draftKey, "legacy body"],
    [mentionsKey, "legacy mentions"],
    [otherKey, "other member"],
    [shellKey, JSON.stringify({ dataBranch: "issue-a" })],
  ]);
  const local = {
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index],
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  };
  installGlobal(t, "localStorage", { value: local });

  const shell = openShellStorage(session);
  const draft = conversationDraftStorage(session);
  assert.equal(items.has(draftKey), false);
  assert.equal(items.get(otherKey), "other member");
  assert.equal(draft.getItem(draftKey), "legacy body");
  assert.equal(draft.getItem(mentionsKey), "legacy mentions");
  draft.setItem(draftKey, "latest edit");
  shell.save(JSON.stringify({ active: "tab-a" }));
  assert.equal(JSON.parse(shell.read()).dataBranch, "issue-a");
  assert.equal(draft.getItem(draftKey), "latest edit");
  draft.removeItem(draftKey);
  draft.removeItem(mentionsKey);
  shell.save(JSON.stringify({ active: "tab-b" }));
  assert.equal(draft.getItem(draftKey), null);
  assert.equal(draft.getItem(mentionsKey), null);
  assert.equal(items.get(otherKey), "other member");
});

test("project drafts and send receipts follow only their account's shell to a new origin", (t) => {
  const other = { ...session, member: { id: "member-2" } };
  const [workspace, member] = [session.workspace.id, session.member.id];
  const key = layoutKey(workspace, member);
  const pull = JSON.stringify([
    "pull-composer",
    workspace,
    member,
    "issue",
    null,
  ]);
  const review = JSON.stringify(["review-draft", workspace, member, "pull"]);
  const dataReview = JSON.stringify([
    "data-review-draft",
    workspace,
    member,
    "data-pull",
  ]);
  const sibling = JSON.stringify([
    "review-draft",
    workspace,
    other.member.id,
    "pull",
  ]);
  const foreignWorkspace = JSON.stringify([
    "review-draft",
    "other",
    member,
    "pull",
  ]);
  const upload = `${pull}/device-upload`;
  const mixed = `${upload}/mixed`;
  const legacy = new Map([
    [key, JSON.stringify({ dataBranch: "issue" })],
    [pull, JSON.stringify({ body: "legacy PR", attempt: { id: "pending" } })],
    [review, JSON.stringify({ body: "legacy review" })],
    [sibling, "other account"],
    [foreignWorkspace, "other workspace"],
  ]);
  let items = legacy;
  installGlobal(t, "localStorage", {
    value: {
      get length() {
        return items.size;
      },
      key: (index) => [...items.keys()][index],
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => items.set(key, value),
      removeItem: (key) => items.delete(key),
    },
  });

  const shell = openShellStorage(session);
  assert.equal(legacy.has(pull), false);
  assert.equal(legacy.has(review), false);
  assert.equal(legacy.get(sibling), "other account");
  assert.equal(legacy.get(foreignWorkspace), "other workspace");
  assert.equal(readStorageJson(pull).attempt.id, "pending");
  const draft = {
    id: "same-review-request",
    body: "unsent review",
    comments: [{ body: "inline comment", path: "notes.md" }],
    dataNotes: [{ body: "data comment" }],
  };
  assert.equal(writeStorage(review, JSON.stringify(draft)), true);
  assert.equal(writeStorage(dataReview, "data-only review"), true);
  assert.equal(writeStorage(upload, "upload request"), true);
  assert.equal(writeStorage(mixed, "mixed request"), true);
  const description = new DescriptionDraft("local", pull);
  description.start(randomUUID(), "legacy PR");
  shell.save(JSON.stringify({ active: "tab" }));
  const snapshot = shell.read();
  // A new gateway has an empty localStorage; native restores only this account.
  items = new Map([[key, snapshot]]);
  const restored = openShellStorage(session);
  assert.deepEqual(readStorageJson(review), draft);
  assert.equal(readStorage(dataReview), "data-only review");
  assert.equal(readStorageJson(pull).body, "legacy PR");
  assert.equal(readStorage(upload), "upload request");
  assert.equal(readStorage(mixed), "mixed request");
  assert.equal(description.read().base, "legacy PR");
  assert.equal(JSON.parse(restored.read()).dataBranch, "issue");
  assert.equal(readStorage(sibling), null);
  assert.equal(readStorage(foreignWorkspace), null);
  assert.equal(openShellStorage(other).read(), null);
  assert.equal(removeStorage(review), true);
  assert.equal(removeStorage(mixed), true);
  restored.save(JSON.stringify({ active: "after-send" }));
  assert.equal(readStorage(review), null);
  assert.equal(readStorage(mixed), null);
  assert.equal(readStorage(upload), "upload request");
});

test("PostComposer, reviewReplyId, and useFileMentionSelection keep working when localStorage throws", (t) => {
  installGlobal(t, "window", {
    value: { location: { origin: "http://127.0.0.1:4173" } },
  });
  installGlobal(t, "location", { value: { origin: "http://127.0.0.1:4173" } });
  installGlobal(t, "document", { value: { getSelection: () => null } });
  installGlobal(t, "Element", { value: class Element {} });
  const attempts = [];
  const baseStorage = throwingStorage();
  installGlobal(t, "localStorage", {
    value: {
      getItem: (key) => baseStorage.getItem(key),
      setItem(key, value) {
        attempts.push({ op: "set", key, value });
        baseStorage.setItem(key, value);
      },
      removeItem(key) {
        attempts.push({ op: "remove", key });
        baseStorage.removeItem(key);
      },
    },
  });

  const replyId = reviewReplyId("reply-key", "Looks good", false);
  assert.match(replyId, /^[0-9a-f-]{36}$/i);

  let selectionApi = null;
  function SelectionProbe() {
    selectionApi = useFileMentionSelection(
      "see [a.ts]",
      undefined,
      "draft:test",
    );
    return React.createElement("span");
  }
  renderToStaticMarkup(React.createElement(SelectionProbe));
  assert.ok(selectionApi);
  selectionApi.change("see [a.ts]", [
    { projectId: "proj-1", path: "src/a.ts", ordinal: 0 },
  ]);
  selectionApi.change("", []);

  const client = new QueryClient();
  captured.lastEditorProps = null;
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(PostComposer, {
        session,
        location: { kind: "channel", id: "ch-1" },
        navigate: () => {},
        command: async () => ({}),
        setTitle: () => {},
        channel: {
          id: "ch-1",
          name: "general",
          type: "channel",
          projectId: null,
        },
      }),
    ),
  );
  assert.match(html, /data-editor="true"/);
  assert.ok(captured.lastEditorProps);
  attempts.length = 0;
  captured.lastEditorProps.onChange("Unsaved draft in memory");
  captured.lastEditorProps.onChange("");
  assert.ok(
    attempts.some(
      (entry) =>
        entry.op === "set" &&
        Object.values(
          JSON.parse(entry.value).conversationDrafts ?? {},
        ).includes("Unsaved draft in memory"),
    ),
  );
  assert.ok(attempts.filter((entry) => entry.op === "remove").length >= 3);
});

test("applyDataVersion succeeds even when sessionStorage throws", async () => {
  const calls = [];
  const result = await applyDataVersion(
    {
      session,
      command: async (def, input) => {
        calls.push({ name: def.name, input });
        return { ok: true };
      },
    },
    "pull-1",
    3,
    throwingStorage(),
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.pullRequestId, "pull-1");
});
