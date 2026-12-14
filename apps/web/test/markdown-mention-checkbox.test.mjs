import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as tick } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import {
  cachedChannelCanPost,
  canTogglePostCheckboxes,
  memberMentionResolver,
  togglePostTaskCheckbox,
} from "../src/features/conversations/markdown-helpers.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true },
  appType: "custom",
});

test.after(async () => {
  await vite.close();
});

const { MarkdownFileProvider, MarkdownView } = await vite.ssrLoadModule(
  "../../packages/markdown/src/index.ts",
);
const { findTaskCheckboxes } = await vite.ssrLoadModule(
  "../../packages/markdown/src/task-checkbox.ts",
);
const { editorExtensions } = await vite.ssrLoadModule(
  "../../packages/editor/src/extensions.ts",
);
const { FileMentionsProvider } = await vite.ssrLoadModule(
  "/src/file-mentions/provider.tsx",
);
const { PersonalFeed } = await vite.ssrLoadModule(
  "/src/features/conversations/home.tsx",
);
const { key: conversationKey } = await vite.ssrLoadModule(
  "/src/features/conversations/data.ts",
);
const { FrameNavigation } = await vite.ssrLoadModule("/src/location-link.tsx");

test("M-06: MarkdownView renders member:// mentions with updated names, self highlight, fallback label, and preserved href", () => {
  const resolveMemberMention = memberMentionResolver(
    [
      { id: "m-alice", name: "Alice Kim" },
      { id: "m-me", name: "Jinsu Choi" },
    ],
    { id: "m-me", name: "Jinsu Choi" },
  );

  const source = [
    "Hi [@Alice](member://m-alice), cc [@Old Me](member://m-me) and [@Former Member](member://m-gone).",
    "Code literal: `[@Alice](member://m-alice)`",
  ].join("\n\n");

  const html = renderToStaticMarkup(
    React.createElement(
      MarkdownFileProvider,
      { value: { resolveMemberMention } },
      React.createElement(MarkdownView, { source }),
    ),
  );

  // Updated display name for renamed member, with member:// href preserved for copy.
  assert.match(
    html,
    /<a[^>]*href="member:\/\/m-alice"[^>]*data-member-mention="m-alice"[^>]*>@Alice Kim<\/a>/,
  );
  assert.doesNotMatch(
    html,
    /data-member-mention="m-alice"[^>]*data-member-mention-self/,
  );

  // Self mention uses current name and is emphasized via data-member-mention-self.
  assert.match(
    html,
    /<a[^>]*href="member:\/\/m-me"[^>]*data-member-mention="m-me"[^>]*data-member-mention-self=""[^>]*>@Jinsu Choi<\/a>/,
  );

  // Missing/removed member falls back to stored label while still keeping member:// href.
  assert.match(
    html,
    /<a[^>]*href="member:\/\/m-gone"[^>]*data-member-mention="m-gone"[^>]*>@Former Member<\/a>/,
  );

  // Inline code stays literal (01 M-03).
  assert.match(html, /<code>\[@Alice\]\(member:\/\/m-alice\)<\/code>/);
});

test("M-06: memberMentionResolver uses existing member data without server calls and resolves self before roster loads", () => {
  const beforeLoad = memberMentionResolver(undefined, {
    id: "m-me",
    name: "Jinsu",
  });
  assert.deepEqual(beforeLoad("m-me"), { name: "Jinsu", isSelf: true });
  assert.equal(beforeLoad("m-other"), undefined);

  const afterRename = memberMentionResolver(
    [
      { id: "m-me", name: "Jinsu Renamed" },
      { id: "m-other", name: "Anna Renamed" },
    ],
    { id: "m-me", name: "Jinsu" },
  );
  assert.deepEqual(afterRename("m-me"), {
    name: "Jinsu Renamed",
    isSelf: true,
  });
  assert.deepEqual(afterRename("m-other"), {
    name: "Anna Renamed",
    isSelf: false,
  });
  assert.equal(afterRename("m-deleted"), undefined);
});

test("M-06: the editor link mark accepts ordinary URLs without treating mentions as links", () => {
  const extensions = editorExtensions(() => "");
  const link = extensions.find((ext) => ext.name === "link");
  const isAllowedUri = link?.options.isAllowedUri;
  assert.equal(typeof isAllowedUri, "function");
  assert.equal(isAllowedUri("https://example.com"), true);
  assert.equal(
    isAllowedUri("thread://11111111-1111-4111-8111-111111111111"),
    true,
  );
  assert.equal(isAllowedUri("member://m-alice"), false);
  assert.equal(
    isAllowedUri("agent://11111111-1111-4111-8111-111111111111"),
    false,
  );
  assert.equal(isAllowedUri("member://"), false);
  assert.equal(isAllowedUri("javascript:alert(1)"), false);
});

test("M-06: selected and copied member mentions are chips that keep their Markdown identity", async (t) => {
  const dom = new JSDOM("<!doctype html><main></main>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  class ResizeObserver {
    observe() {}
    disconnect() {}
  }
  const bindings = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver,
    DOMParser: dom.window.DOMParser,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(
    Object.keys(bindings).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  for (const [key, value] of Object.entries(bindings))
    Object.defineProperty(globalThis, key, { value, configurable: true });
  const { createRoot } = await import("react-dom/client");
  const { MarkdownEditor } = await vite.ssrLoadModule(
    "../../packages/editor/src/markdown-editor.tsx",
  );
  const root = createRoot(document.querySelector("main"));
  t.after(async () => {
    await React.act(() => root.unmount());
    await tick(20);
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const ref = React.createRef();
  const prefix = "On this row, ";
  const person = { name: "Mina", id: "11111111-1111-4111-8111-111111111111" };
  const initial = `${prefix}@Mi`;
  const href = `member://${person.id}`;
  let body = initial;
  function Draft() {
    const [value, setValue] = React.useState(initial);
    return React.createElement(MarkdownEditor, {
      ref,
      value,
      layout: "message",
      onChange(next) {
        body = next;
        setValue(next);
      },
    });
  }
  await React.act(() => root.render(React.createElement(Draft)));
  await React.act(() => tick(0));
  const editable = document.querySelector('[contenteditable="true"]');
  const editor = editable.editor;
  editor.setOptions({
    editorProps: {
      ...editor.options.editorProps,
      handleScrollToSelection: () => true,
    },
  });
  await React.act(() => editor.commands.setTextSelection(initial.length + 1));
  assert.equal(editable.textContent, initial);
  await React.act(() =>
    assert.equal(ref.current.insertMemberMention(person, "@Mi"), true),
  );
  const chip = () => editable.querySelector("span.work-markdown-mention");
  assert.equal(chip()?.getAttribute("data-mention-href"), href);
  assert.equal(chip()?.textContent, "@Mina");
  assert.equal(editable.querySelector("a"), null);
  assert.equal(
    editor.state.selection.$from.parentOffset,
    prefix.length + "@Mina ".length,
  );
  assert.ok(!editor.isActive("link"));
  await React.act(() =>
    editor.view.dispatch(editor.state.tr.insertText("확인해 주세요")),
  );
  assert.equal(body, `${prefix}[@Mina](${href}) 확인해 주세요`);
  assert.equal(chip()?.textContent, "@Mina");

  await React.act(() =>
    editor.commands.setContent(
      `<p><a href="${href}">@Mina</a> <a href="https://example.com">Example</a></p>`,
    ),
  );
  assert.equal(chip()?.getAttribute("data-mention-href"), href);
  assert.equal(chip()?.textContent, "@Mina");
  assert.equal(
    editable.querySelector("a")?.getAttribute("href"),
    "https://example.com",
  );
  assert.equal(body, `[@Mina](${href}) [Example](https://example.com)`);
});

test("M-07: MarkdownView renders disabled checkboxes by default and enabled checkboxes with exact mdast offsets when interactive", () => {
  const source = [
    "- [ ] parent [ ]",
    "  - [x] child",
    "",
    "<details>",
    "<summary>More</summary>",
    "",
    "- [ ] inside toggle",
    "",
    "</details>",
  ].join("\n");
  const expectedOffsets = findTaskCheckboxes(source).map((box) => box.offset);
  assert.equal(expectedOffsets.length, 3);

  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(MarkdownView, { source }),
  );
  const readOnlyInputs =
    readOnlyHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(readOnlyInputs.length, 3);
  for (const input of readOnlyInputs) {
    assert.match(input, /\bdisabled=""/);
  }

  const interactiveHtml = renderToStaticMarkup(
    React.createElement(MarkdownView, {
      source,
      onToggleTaskCheckbox: () => {},
    }),
  );
  const interactiveInputs =
    interactiveHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(interactiveInputs.length, 3);
  for (const [index, input] of interactiveInputs.entries()) {
    assert.doesNotMatch(input, /\bdisabled=/);
    assert.match(
      input,
      new RegExp(`data-task-checkbox-offset="${expectedOffsets[index]}"`),
    );
  }

  const busyHtml = renderToStaticMarkup(
    React.createElement(MarkdownView, {
      source,
      onToggleTaskCheckbox: () => {},
      taskCheckboxesDisabled: true,
    }),
  );
  const busyInputs = busyHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(busyInputs.length, 3);
  for (const input of busyInputs) {
    assert.match(input, /\bdisabled=""/);
  }
});

test("M-07: only the human author in a writable channel can toggle checkboxes, and toggling calls thread.update with single-char diff and propagates conflicts", async () => {
  const basePost = {
    id: "thread-1",
    body: "- [ ] First [ ] item\n  - [x] Nested item\n",
    authorId: "member-1",
    authorAgent: null,
    agentPostKind: null,
    deletedAt: null,
    type: "thread",
  };

  assert.equal(canTogglePostCheckboxes(basePost, "member-1", true), true);
  assert.equal(canTogglePostCheckboxes(basePost, "member-2", true), false);
  assert.equal(canTogglePostCheckboxes(basePost, "member-1", false), false);
  assert.equal(
    canTogglePostCheckboxes(
      { ...basePost, agentPostKind: "answer", authorAgent: "Codex" },
      "member-1",
      true,
    ),
    false,
  );
  assert.equal(
    canTogglePostCheckboxes(
      { ...basePost, authorAgent: "mcp-agent" },
      "member-1",
      true,
    ),
    false,
  );
  assert.equal(
    canTogglePostCheckboxes(
      { ...basePost, deletedAt: "2026-12-01T00:00:00.000Z" },
      "member-1",
      true,
    ),
    false,
  );
  assert.equal(
    canTogglePostCheckboxes(
      { ...basePost, type: "activity" },
      "member-1",
      true,
    ),
    false,
  );

  const boxes = findTaskCheckboxes(basePost.body);
  const calls = [];
  const changed = await togglePostTaskCheckbox({
    post: basePost,
    toggle: { offset: boxes[0].offset, checked: true },
    editThread: async (input) => {
      calls.push(input);
    },
  });
  assert.equal(changed, true);
  assert.deepEqual(calls, [
    {
      threadId: "thread-1",
      body: "- [x] First [ ] item\n  - [x] Nested item\n",
    },
  ]);

  // Conflict error from thread.update propagates to caller so UI can report and refresh.
  await assert.rejects(
    togglePostTaskCheckbox({
      post: basePost,
      toggle: { offset: boxes[1].offset, checked: false },
      editThread: async () => {
        throw new Error("conflict: post changed");
      },
    }),
    /conflict: post changed/,
  );
});

test("M-06/M-07 coexist with FileMentionsProvider inheritance, team mentions (#1310), conversation links (#1307/#1309), and {% %} preservation (#1384)", () => {
  const resolveMemberMention = memberMentionResolver(
    [{ id: "m-alice", name: "Alice Kim" }],
    { id: "m-alice", name: "Alice Kim" },
  );
  const source = [
    "- [ ] Ping [@Alice](member://m-alice), @acme/core, [ref](thread://d65dc702-68ab-4b07-ba46-111413f52572), and {% raw_tag %}",
    "",
    '{% ws_widget app="demo" %}',
  ].join("\n");

  const html = renderToStaticMarkup(
    React.createElement(
      MarkdownFileProvider,
      {
        value: {
          resolveMemberMention,
        },
      },
      React.createElement(
        FileMentionsProvider,
        {
          origin: "https://workspace.test",
          sources: [],
          resolveMemberMention: undefined,
          renderConversationLink: (target, link) =>
            target.startsWith("thread://")
              ? React.createElement("span", { "data-conv-chip": target }, link)
              : link,
          onFileAction: () => {},
        },
        React.createElement(MarkdownView, {
          source,
          teamMentions: [{ organization: "acme", slug: "core" }],
          onToggleTaskCheckbox: () => {},
        }),
      ),
    ),
  );

  // Inherited member mention resolved and highlighted even though FileMentionsProvider passed undefined.
  assert.match(
    html,
    /<a[^>]*href="member:\/\/m-alice"[^>]*data-member-mention-self=""[^>]*>@Alice Kim<\/a>/,
  );
  // Team mention (#1310) rendered as GitHub team link.
  assert.match(
    html,
    /href="https:\/\/github\.com\/orgs\/acme\/teams\/core"[^>]*class="work-markdown-mention"[^>]*>@acme\/core<\/a>/,
  );
  // Conversation link (#1307/#1309) rendered through renderConversationLink.
  assert.match(
    html,
    /data-conv-chip="thread:\/\/d65dc702-68ab-4b07-ba46-111413f52572"/,
  );
  // Unimplemented {% %} tag preserved verbatim (#1384).
  assert.match(html, /\{% raw_tag %\}/);
  // Task checkbox interactive (#1390 M-07).
  assert.match(html, /type="checkbox"[^>]*data-task-checkbox-offset="3"/);

  // Standalone ws_widget block still dispatched to renderReference (#1384).
  const widgetHtml = renderToStaticMarkup(
    React.createElement(
      MarkdownFileProvider,
      {
        value: {
          resolveMemberMention,
          renderReference: (ref) =>
            ref.kind === "widget"
              ? React.createElement("div", { "data-widget": ref.markdown })
              : undefined,
        },
      },
      React.createElement(MarkdownView, { source }),
    ),
  );
  assert.match(
    widgetHtml,
    /data-widget="\{% ws_widget app=&quot;demo&quot; %\}"/,
  );
});

test("M-07: PersonalFeed (Threads/Sent/Later) gates checkboxes on cached channel canPost without extra channel.list calls", () => {
  const session = {
    workspace: { id: "ws-1", name: "Test" },
    member: {
      id: "member-1",
      name: "Alice",
      email: "alice@example.test",
      role: "owner",
      avatar: null,
      active: true,
    },
  };
  const basePost = {
    authorId: "member-1",
    authorAgent: null,
    agentPostKind: null,
    githubAuthor: null,
    parentThreadId: null,
    parentFirstLine: null,
    projectId: null,
    type: "thread",
    isPrivate: false,
    isIssue: false,
    shared: false,
    source: null,
    sourceDeleted: false,
    shareCount: 0,
    replyCount: 0,
    replyAuthorIds: [],
    reactions: [],
    unread: false,
    savedState: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    publishedAt: "2026-12-01T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
  };
  const posts = [
    {
      ...basePost,
      id: "post-active",
      channelId: "ch-active",
      location: "# general",
      body: "- [ ] Active channel task",
    },
    {
      ...basePost,
      id: "post-left",
      channelId: "ch-left",
      location: "# left-room",
      body: "- [ ] Left channel task",
    },
    {
      ...basePost,
      id: "post-archived-cached",
      channelId: "ch-archived-cached",
      location: "# archived-cached",
      body: "- [ ] Archived cached task",
    },
    {
      ...basePost,
      id: "post-omitted",
      channelId: "ch-omitted",
      location: "# archived-omitted",
      body: "- [ ] Omitted channel task",
    },
  ];
  const calledCommands = [];
  const command = async (cmd) => {
    calledCommands.push(cmd.name);
    throw new Error(`Unexpected command call during SSR: ${cmd.name}`);
  };
  const renderSent = (cachedChannels) => {
    const previousWindow = globalThis.window;
    globalThis.window = {
      location: {
        origin: "https://workspace.test",
        href: "https://workspace.test/",
      },
    };
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const scope = conversationKey({ session });
      client.setQueryData([...scope, "home-feed", "sent", false, false], {
        pages: [posts],
        pageParams: [{ offset: 0 }],
      });
      if (cachedChannels !== undefined) {
        client.setQueryData([...scope, "channels"], cachedChannels);
      }
      return renderToStaticMarkup(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(
            FrameNavigation.Provider,
            { value: { navigate: () => {}, drawer: false } },
            React.createElement(PersonalFeed, {
              location: { kind: "sent" },
              session,
              navigate: () => {},
              command,
              setTitle: () => {},
            }),
          ),
        ),
      );
    } finally {
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
    }
  };

  const withCacheHtml = renderSent([
    { id: "ch-active", canPost: true, archived: false },
    { id: "ch-left", canPost: false, archived: false },
    { id: "ch-archived-cached", canPost: true, archived: true },
  ]);
  const inputsWithCache =
    withCacheHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(inputsWithCache.length, 4);
  assert.doesNotMatch(
    inputsWithCache[0],
    /\bdisabled=/,
    "active writable channel checkbox should be enabled",
  );
  assert.match(
    inputsWithCache[1],
    /\bdisabled=""/,
    "left/read-only channel checkbox should be disabled",
  );
  assert.match(
    inputsWithCache[2],
    /\bdisabled=""/,
    "archived channel checkbox should be disabled",
  );
  assert.match(
    inputsWithCache[3],
    /\bdisabled=""/,
    "unknown/omitted channel checkbox should be disabled",
  );

  // When channel cache is absent, every checkbox defaults to disabled.
  const withoutCacheHtml = renderSent(undefined);
  const inputsWithoutCache =
    withoutCacheHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(inputsWithoutCache.length, 4);
  for (const input of inputsWithoutCache) {
    assert.match(
      input,
      /\bdisabled=""/,
      "checkboxes should be disabled when channel cache is missing",
    );
  }
  assert.deepEqual(calledCommands, []);
});

test("M-07: cachedChannelCanPost defaults to false when cache is missing or channel is omitted/archived/read-only", () => {
  assert.equal(cachedChannelCanPost(undefined)("ch-1"), false);
  const canPost = cachedChannelCanPost([
    { id: "ch-active", canPost: true, archived: false },
    { id: "ch-readonly", canPost: false, archived: false },
    { id: "ch-archived", canPost: true, archived: true },
  ]);
  assert.equal(canPost("ch-active"), true);
  assert.equal(canPost("ch-readonly"), false);
  assert.equal(canPost("ch-archived"), false);
  assert.equal(canPost("ch-unknown"), false);
});
