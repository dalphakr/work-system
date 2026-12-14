import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { activeTab, current, focus, fresh, navigate } from "../src/layout.ts";
import {
  forSession,
  notificationLocation,
  openNotificationFrame,
} from "../src/notification-target.ts";

const target = {
  workspaceId: "workspace",
  memberId: "member",
  notificationId: "n",
  threadId: "reply",
  parentThreadId: "parent",
  type: "reply",
};
test("accept a notification only for the signed-in workspace and account", () => {
  assert.equal(
    forSession(target, {
      workspace: { id: "other" },
      member: { id: "member" },
    }),
    undefined,
  );
  assert.equal(
    forSession(target, {
      workspace: { id: "workspace" },
      member: { id: "other" },
    }),
    undefined,
  );
  assert.deepEqual(
    forSession(target, {
      workspace: { id: "workspace" },
      member: { id: "member" },
    }),
    target,
  );
});
test("a reply banner opens the parent and reuses its frame for later replies", () => {
  const s = fresh({ kind: "channel", id: "general" }),
    left = s.focus;
  openNotificationFrame(s, notificationLocation(target));
  const right = s.focus;
  assert.deepEqual(activeTab(s).panes, [left, right]);
  assert.equal(current(s.frames[right]).replyId, "reply");
  focus(s, left);
  openNotificationFrame(
    s,
    notificationLocation({ ...target, threadId: "second" }),
  );
  assert.equal(s.focus, right);
  assert.equal(s.frames[right].entries.length, 1);
  assert.equal(current(s.frames[right]).replyId, "second");
  assert.deepEqual(notificationLocation({ ...target, type: "pr_activity" }), {
    kind: "pull-request",
    id: "reply",
  });
  assert.deepEqual(
    notificationLocation({ ...target, type: "review_requested" }),
    {
      kind: "pull-request",
      id: "reply",
    },
  );
  assert.deepEqual(notificationLocation({ ...target, type: "pr_reviewed" }), {
    kind: "pull-request",
    id: "parent",
    replyId: "reply",
  });
  assert.deepEqual(
    notificationLocation({ ...target, type: "issue_status_changed" }),
    {
      kind: "issue",
      id: "reply",
    },
  );
});
test("a notification opened while a Drawer has focus leaves the Drawer alone", () => {
  const s = fresh({ kind: "channel", id: "general" }),
    left = s.focus;
  navigate(s, left, { kind: "fileComments" }, { target: "drawer" });
  const drawer = s.focus;
  openNotificationFrame(s, notificationLocation(target));
  assert.equal(current(s.frames[drawer]).kind, "fileComments");
  assert.equal(activeTab(s).panes.length, 2);
  assert.equal(current(s.frames[s.focus]).id, "parent");
});

test("a banner prefers an open standalone main tab over the same thread in a floating frame", () => {
  const loc = notificationLocation(target);
  const s = fresh(loc),
    main = s.focus;
  navigate(s, main, loc, { target: "floating" });
  assert.notEqual(s.focus, main);
  openNotificationFrame(s, loc);
  assert.equal(s.focus, main);
});

test("data_updated pr_activity and event-only banners use NT-14 sentences without leaking PR body or RDB values", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { notificationSentence } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/notifications/notification-item",
  );
  const { bannerBody } = await vite.ssrLoadModule(
    "/src/notification-delivery.ts",
  );
  assert.equal(
    notificationSentence({ type: "pr_activity", activity: "data_updated" }),
    "updated data in the pull request",
  );
  assert.equal(
    notificationSentence({ type: "pr_activity", activity: "files_merged" }),
    "merged on GitHub. Data changes not applied yet",
  );
  assert.equal(
    notificationSentence({ type: "review_requested" }),
    "requested your review",
  );
  assert.deepEqual(
    bannerBody(
      {
        type: "pr_activity",
        detail: "",
        event: { type: "pr_activity", activity: "data_updated" },
        thread: { body: "Sensitive PR description body" },
      },
      "Alice",
    ),
    {
      sentence: "Alice updated data in the pull request",
      plainText: null,
    },
  );
  assert.deepEqual(
    bannerBody(
      {
        type: "review_requested",
        detail: "",
        event: { type: "review_requested" },
        thread: { body: "PR body" },
      },
      "Alice",
    ),
    {
      sentence: "Alice requested your review",
      plainText: null,
    },
  );
  assert.deepEqual(
    bannerBody(
      {
        type: "pr_reviewed",
        detail: "",
        event: { type: "pr_reviewed", result: "approved" },
        thread: { body: "Looks **good** to merge" },
      },
      "Bob",
    ),
    {
      sentence: "Bob approved your pull request",
      plainText: "Looks good to merge",
    },
  );
  // 05 NT-14 & 01 T-10: prefer server-redacted excerpt over raw body, and use sentence for non-completed agent_run.
  assert.deepEqual(
    bannerBody(
      {
        type: "mention",
        detail: "",
        event: { type: "mention", location: "# general" },
        thread: { body: "Check [Secret DM](thread://priv-1)" },
        excerpt: "Check Private conversation",
      },
      "Bob",
    ),
    {
      sentence: "Bob mentioned you in # general",
      plainText: "Check Private conversation",
    },
  );
  assert.deepEqual(
    bannerBody(
      {
        type: "agent_run",
        detail: "",
        event: { type: "agent_run", state: "waiting_approval" },
        thread: { body: "Partial answer body" },
        excerpt: "Partial answer body",
      },
      "Codex",
    ),
    {
      sentence: "Codex needs your approval",
      plainText: null,
    },
  );
  const { bannerActorName } = await vite.ssrLoadModule(
    "/src/notification-delivery.ts",
  );
  assert.equal(
    bannerActorName(
      {
        type: "agent_run",
        actor: { agent: "Codex", cloudAgent: null, github: null },
        thread: { authorAgent: "Codex" },
      },
      "Jinsu Choi",
    ),
    "Codex",
  );
  // 05 4.13 / UR-03: clicking an edit-mention on a reply opens the edited reply's own detail.
  const { targetFor } = await vite.ssrLoadModule(
    "/src/features/conversations/notice-target.ts",
  );
  const session = { workspace: { id: "ws-1" }, member: { id: "bob" } };
  assert.deepEqual(
    notificationLocation(
      targetFor(session, {
        id: "n-edit",
        type: "mention",
        event: { type: "mention", location: "# general", origin: "edit" },
        thread: { id: "reply-1", parentThreadId: "root-1" },
      }),
    ),
    { kind: "thread", id: "reply-1" },
  );
  assert.deepEqual(
    notificationLocation(
      targetFor(session, {
        id: "n-post",
        type: "mention",
        event: { type: "mention", location: "# general" },
        thread: { id: "reply-1", parentThreadId: "root-1" },
      }),
    ),
    { kind: "thread", id: "root-1", replyId: "reply-1" },
  );

  // Spec 05 pr_activity: clicking a pr_activity notification opens the PR at the specific activity row.
  const prActivityTarget = targetFor(session, {
    id: "n-pr-act",
    type: "pr_activity",
    activityId: "act-42",
    event: {
      type: "pr_activity",
      activity: "pushed",
      commits: 2,
    },
    thread: { id: "pr-1", parentThreadId: "issue-1" },
  });
  assert.equal(prActivityTarget.activityId, "act-42");
  const prLoc = notificationLocation(prActivityTarget);
  assert.deepEqual(prLoc, {
    kind: "pull-request",
    id: "pr-1",
    activityId: "act-42",
  });
  const s = fresh({ kind: "channel", id: "general" });
  openNotificationFrame(s, prLoc);
  const prPane = s.focus;
  assert.equal(current(s.frames[prPane]).kind, "pull-request");
  assert.equal(current(s.frames[prPane]).id, "pr-1");
  assert.equal(current(s.frames[prPane]).activityId, "act-42");
  openNotificationFrame(s, {
    kind: "pull-request",
    id: "pr-1",
    activityId: "act-99",
  });
  assert.equal(s.focus, prPane);
  assert.equal(current(s.frames[prPane]).activityId, "act-99");
});

test("unread count has its own response state, including a confirmed zero", async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { NotificationsMenu } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/notifications/notifications-menu",
  );
  const renderMenu = (content, unreadCount) =>
    renderToStaticMarkup(
      createElement(NotificationsMenu, {
        section: "all",
        onSectionChange() {},
        content,
        unreadCount,
      }),
    );
  const count = /data-slot="notifications-unread-count"[^>]*>(\d+)</;
  assert.doesNotMatch(renderMenu({ state: "loading" }), count);
  assert.doesNotMatch(renderMenu({ state: "ready", notifications: [] }), count);
  assert.equal(count.exec(renderMenu({ state: "loading" }, 3))?.[1], "3");
  assert.equal(count.exec(renderMenu({ state: "error" }, 0))?.[1], "0");
  assert.match(
    renderMenu({ state: "ready", notifications: [], retryMore() {} }),
    /load more notifications/,
  );
});
