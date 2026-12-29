import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { listFileActivity } from "@work-system/protocol/file-activity";
import { issuePullEffect, issueStatus } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { isPostAfterReadCursor as desktopPosition } from "../../web/src/features/conversations/read-cursor.ts";
import { parseWorkspaceLink } from "../src/address.ts";
import type { Session } from "../src/api.ts";
import { cycleSort, displayCell, entityKey } from "../src/data/read.ts";
import {
  clearDrafts,
  draft,
  draftKey,
  loadDraft,
  saveDraft,
} from "../src/drafts.ts";
import { children, inspect } from "../src/files/kinds.ts";
import { internalLink, threadUrl } from "../src/links.ts";
import {
  active,
  pop,
  publicThreads,
  push,
  rootNavigation,
} from "../src/navigation.ts";
import { isPostAfterReadCursor } from "../src/read-cursor.ts";

test("registration preserves exact HTTPS origins and asks for explicit local HTTP", () => {
  const site = "https://team.example.test";
  assert.deepEqual(parseWorkspaceLink(" TEAM.example.test "), {
    origin: site,
    insecure: false,
  });
  assert.equal(parseWorkspaceLink("http://127.0.0.1:3210").insecure, true);
  assert.equal(parseWorkspaceLink("http://studio.local:3210").insecure, true);
  assert.equal(parseWorkspaceLink("http://[::1]:3210").insecure, true);
  assert.deepEqual(parseWorkspaceLink(`${site}/invite/test`).account, {
    action: "invite",
    token: "test",
  });
  assert.deepEqual(parseWorkspaceLink(`${site}/reset/test`).account, {
    action: "reset",
    token: "test",
  });
  for (const invalid of [
    "http://workspace.example.test",
    "https://user@site.test",
    "file:///tmp",
    "javascript:alert(1)",
    `${site}/other`,
    `${site}?q=1`,
    `${site}/invite/key#/thread/1`,
  ]) {
    assert.throws(() => parseWorkspaceLink(invalid), invalid);
  }
});

test("a pasted link does not switch workspace identities", () => {
  const origin = "https://team.example.test";
  const link = threadUrl(origin, "id-123");
  assert.deepEqual(internalLink(link, origin), {
    kind: "thread",
    id: "id-123",
  });
  assert.deepEqual(
    parseWorkspaceLink(link).destination,
    internalLink(link, origin),
  );
  assert.equal(internalLink(link, "https://other.test"), undefined);
  assert.equal(
    internalLink("https://other@team.example.test/#/channel/test", origin),
    undefined,
  );
  assert.deepEqual(internalLink("thread://abc", origin), {
    kind: "thread",
    id: "abc",
  });
});

test("tab stacks retain the conversation behind a file", () => {
  const home = push(rootNavigation(), { kind: "channel", id: "channel" });
  const chat = push(home, { kind: "thread", id: "one" });
  const files = push(
    { ...chat, tab: "files" },
    { kind: "file", projectId: "p", path: "doc.md" },
  );
  assert.deepEqual(active(pop(files)).route, { kind: "files" });
  assert.deepEqual(active({ ...files, tab: "home" }).route, active(chat).route);
  assert.deepEqual(active(pop(chat)).route, active(home).route);
  assert.deepEqual(active(pop(pop(chat))).route, { kind: "home" });
});

test("read position matches desktop when publishing, sorting ties or marking unread", () => {
  const at = "2026-01-02T10:00:00Z",
    earlier = "2026-01-01T10:00:00Z",
    after = "2026-01-03T10:00:00Z";
  for (const createdAt of [earlier, at, after])
    for (const publishedAt of [at, null, after])
      for (const id of ["a", "b", "c"]) {
        const post = { id, createdAt, publishedAt };
        for (const cursor of [
          null,
          { at },
          { at, id: "b", createdAt: at },
          { at, id: "b", createdAt: at, exclusive: true },
        ]) {
          assert.equal(
            isPostAfterReadCursor(post, cursor),
            desktopPosition(post, cursor),
          );
        }
      }
});
test("a share destination can never use an unpublished private post", () => {
  const publicDm = { id: "dm", isPrivate: false };
  assert.deepEqual(
    publicThreads([publicDm, { id: "private", isPrivate: true }]),
    [publicDm],
  );
});

test("mobile supports private posts without device agents, community installs or file and database writes", () => {
  const allow: string[] = JSON.parse(
    readFileSync(new URL("../public/commands.json", import.meta.url), "utf8"),
  );
  assert.equal(new Set(allow).size, allow.length);
  for (const name of [
    c.createThread,
    c.publishThread,
    c.listReplies,
    c.mentionableAgents,
    rdbCommands.listMembers,
    c.addReaction,
    c.shareThread,
    contextCommands.editChannel,
    listFileActivity,
  ])
    assert.ok(allow.includes(name.name));
  for (const name of allow) {
    if (name.startsWith("reader.")) assert.equal(name, "reader.documentData");
    // Data-only pulls have no GitHub URL. A phone can read the current
    // member's change summary, but cannot check, apply or review a pull.
    if (
      name === "projects.review.listPrivate" ||
      name === "agentRun.list" ||
      name === "pullRequest.getDataChanges" ||
      name === c.publishThread.name
    )
      continue;
    if (name.startsWith("projects.pull."))
      assert.ok(["projects.pull.get", "projects.pull.list"].includes(name));
    assert.doesNotMatch(
      name,
      /^(plugin|local|agent|data\.|dataBranch|dataDiff|sql|docQuery|github\.|pullRequest|review)|private|publish/i,
    );
    // The first comment uses the database roster before a channel exists.
    if (name === rdbCommands.listMembers.name) continue;
    // Resolve a file's discussion at Send. No file content is written and
    // thread.create handles the actual comment under the member's authority.
    if (name === "fileChannel.ensure" || name === listFileActivity.name)
      continue;
    if (
      /^(?:rdb|table|schema|entity|metric|metricView|dataChannel|fileChannel|projects\.files)\./.test(
        name,
      )
    )
      assert.match(
        name,
        /\.(?:list|get|listTree|read|readAtRef|describe|rows|query)$/,
      );
  }
});

test("an issue status depends on work remaining on the linked pull", () => {
  for (const status of issueStatus.options) {
    assert.equal(issuePullEffect(status, "merged"), undefined);
    assert.equal(issuePullEffect(status, "closed"), undefined);
  }
  for (const state of ["open", "draft", "files_merged"] as const) {
    for (const status of ["in_progress", "backlog", "todo"] as const)
      assert.equal(issuePullEffect(status, state), undefined);
    assert.equal(
      issuePullEffect("need_review", state),
      state === "draft" ? "ready" : undefined,
    );
    assert.equal(
      issuePullEffect("closed", state),
      state === "files_merged" ? undefined : "close",
    );
    assert.equal(
      issuePullEffect("completed", state),
      state === "files_merged" ? "apply" : "merge",
    );
  }
});

test("draft identity includes server, workspace, member, conversation and parent", () => {
  const me = { member: { id: "a" }, workspace: { id: "one" } } as Session;
  const key = draftKey("https://a.test", me, "chat");
  const saved = draft.parse({ body: "draft", id: crypto.randomUUID() });
  saveDraft(key, saved);
  assert.equal(loadDraft(key).id, saved.id);
  assert.equal(
    loadDraft(draftKey("https://a.test", me, "chat", "reply")).body,
    "",
  );
  assert.notEqual(key, draftKey("https://b.test", me, "chat"));
  assert.notEqual(
    key,
    draftKey(
      "https://a.test",
      { ...me, member: { ...me.member, id: "b" } },
      "chat",
    ),
  );
  clearDrafts();
  assert.equal(loadDraft(key).body, "");
});

test("folder names respect path boundaries and search returns project-relative files", () => {
  const paths = [
    "README.md",
    "qa/test.md",
    "plan.png",
    "qa/b/test.md",
    "qa-1/c.mp4",
  ];
  assert.deepEqual(
    children(paths, "qa", "").map((v) => v.path),
    ["qa/b", "qa/test.md"],
  );
  assert.deepEqual(
    children(paths, "qa", "mp4").map((v) => v.path),
    ["qa-1/c.mp4"],
  );
});
test("every bundled file extension uses its matching read-only handler on mobile", () => {
  // The manifests are test inputs only. No plugin executable is shipped here.
  for (const reader of ["markdown", "pdf", "media", "text-editor"]) {
    const url = new URL(
      `../../../plugins/${reader}/plugin.json`,
      import.meta.url,
    );
    const types: Array<{ name: string; extension: string }> = JSON.parse(
      readFileSync(url, "utf8"),
    ).extensions["work-system"].fileTypes;
    assert.ok(types.length);
    for (const { name, extension } of types) {
      const expected =
        reader === "text-editor"
          ? "text"
          : reader === "media"
            ? name.toLowerCase()
            : reader;
      const path = `docs/spring.v2.${extension.toUpperCase()}`;
      assert.equal(inspect(path).kind, expected, path);
      if (expected === "text") {
        const source =
          "import Widget from './report.js'\n\n<Widget data={rows} />\n";
        const result = inspect(path, new TextEncoder().encode(source));
        assert.equal(result.kind, "text");
        assert.equal(result.text, source);
      }
    }
  }
});
test("the file reader does not render active uploaded HTML or try to edit unknown files", () => {
  const text = new TextEncoder().encode("<html>example</html>");
  assert.equal(inspect("page.html", text).kind, "text");
  assert.equal(inspect("README.MD", text).kind, "markdown");
  assert.equal(inspect("paper.PDF").kind, "pdf");
  assert.equal(inspect("photo.jpg").kind, "image");
  assert.equal(inspect("clip.mov").kind, "video");
  assert.equal(inspect("track.m4a").kind, "audio");
  assert.equal(inspect("unknown", new Uint8Array([0, 255])).kind, "binary");
});
test("read-only grid preserves nulls, redacted references, precision and composite keys", () => {
  const up = cycleSort(undefined, "name");
  assert.equal(up?.direction, "asc");
  assert.equal(cycleSort(cycleSort(up, "name"), "name"), undefined);
  assert.equal(displayCell(null), "NULL");
  assert.equal(displayCell(""), "Empty");
  assert.equal(
    displayCell("internal-id", { state: "restricted" }),
    "Restricted",
  );
  assert.deepEqual(entityKey(["a", "b"], { a: "9007199254740993", b: "C" }), [
    "9007199254740993",
    "C",
  ]);
  assert.equal(
    entityKey(["a"], { a: "id" }, { a: { state: "restricted" } }),
    undefined,
  );
});
