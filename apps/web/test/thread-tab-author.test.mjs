import assert from "node:assert/strict";
import test from "node:test";
import {
  beginHistoryCheck,
  finishHistoryCheck,
  historyTargets,
} from "../src/history-access.ts";
import { fresh, navigate, restore, serialize } from "../src/layout.ts";
import {
  acceptsThreadTabIcon,
  tabThread,
  threadTabVisit,
  updateThreadTabIcon,
} from "../src/thread-tab-author.ts";

test("local Agent authors belong to the current visit and the original device only reports its owner", () => {
  const session = { workspace: { id: "w" }, member: { id: "owner" } };
  const author = { threadId: "root", memberId: "owner", name: "Anna" };
  assert.equal(
    tabThread({ kind: "local-agent-cached", id: "root" }),
    undefined,
  );
  const location = { kind: "local-agent-thread", id: "root" };
  const s = fresh(location);
  const frame = s.frames[s.focus];
  const visit = threadTabVisit(session, frame);
  assert.ok(visit);
  assert.equal(acceptsThreadTabIcon(location, "owner", author), true);
  assert.equal(
    acceptsThreadTabIcon(location, "owner", { ...author, threadId: "other" }),
    false,
  );
  assert.equal(
    acceptsThreadTabIcon(location, "owner", { ...author, memberId: "other" }),
    false,
  );
  assert.equal(
    acceptsThreadTabIcon(location, "owner", {
      threadId: "root",
      icon: "list-todo",
    }),
    false,
  );
  const icons = updateThreadTabIcon(new Map(), visit, author);
  assert.equal(
    icons.get(threadTabVisit({ ...session, member: { id: "other" } }, frame)),
    undefined,
  );
  beginHistoryCheck(s);
  assert.equal(threadTabVisit(session, frame, s.historyAccess), undefined);
  finishHistoryCheck(s, s.historyAccess.epoch, historyTargets(s), [false]);
  assert.equal(threadTabVisit(session, frame, s.historyAccess), undefined);
  assert.equal(serialize(s).includes(author.name), false);
});

test("a tab keeps a confirmed author while inactive; account, visit and access checks isolate it", () => {
  const session = { workspace: { id: "w" }, member: { id: "viewer" } };
  const author = {
    threadId: "parent",
    memberId: "writer",
    name: "Author",
    avatarSrc: "/member/photo",
  };
  const location = {
    kind: "search-reply",
    id: JSON.stringify({ parentId: "parent", replyId: "reply" }),
  };
  const state = fresh(location);
  const frame = state.frames[state.focus];
  const original = threadTabVisit(session, frame);
  let authors = updateThreadTabIcon(new Map(), original, author);
  assert.equal(tabThread(location), "parent");
  assert.equal(updateThreadTabIcon(authors, original, { ...author }), authors);
  navigate(state, state.focus, { kind: "new-tab" }, { target: "new-tab" });
  assert.deepEqual(authors.get(threadTabVisit(session, frame)), author);
  assert.equal(
    authors.get(threadTabVisit({ ...session, member: { id: "other" } }, frame)),
    undefined,
  );
  assert.equal(
    authors.get(
      threadTabVisit({ ...session, workspace: { id: "other" } }, frame),
    ),
    undefined,
  );
  const saved = serialize(state);
  assert.ok(
    !saved.includes(author.avatarSrc) && !saved.includes(author.memberId),
  );
  const restored = restore(saved);
  assert.equal(
    threadTabVisit(session, restored.frames[frame.id], restored.historyAccess),
    undefined,
  );
  beginHistoryCheck(state);
  assert.equal(threadTabVisit(session, frame, state.historyAccess), undefined);
  const targets = historyTargets(state);
  finishHistoryCheck(
    state,
    state.historyAccess.epoch,
    targets,
    targets.map(() => true),
  );
  const verified = threadTabVisit(session, frame, state.historyAccess);
  assert.notEqual(verified, original);
  assert.equal(authors.get(verified), undefined);
  authors = updateThreadTabIcon(authors, verified, author);
  assert.equal(
    updateThreadTabIcon(authors, verified, null).has(verified),
    false,
  );
  navigate(
    state,
    frame.id,
    { kind: "thread", id: "next" },
    { target: "current" },
  );
  assert.equal(
    authors.get(threadTabVisit(session, frame, state.historyAccess)),
    undefined,
  );
  assert.equal(tabThread({ kind: "search-reply", id: "broken" }), undefined);
});

test("designation replaces the author in the same visit and removing it restores the author", () => {
  const session = { workspace: { id: "w" }, member: { id: "viewer" } };
  const state = fresh({ kind: "thread", id: "post", title: "The first line" });
  const frame = state.frames[state.focus];
  const visit = threadTabVisit(session, frame);
  const author = { threadId: "post", memberId: "writer", name: "Anna" };
  const issue = { threadId: "post", icon: "list-todo" };
  const ordinary = updateThreadTabIcon(new Map(), visit, author);
  const designated = updateThreadTabIcon(ordinary, visit, issue);
  assert.deepEqual(designated.get(visit), issue);
  assert.equal(
    updateThreadTabIcon(designated, visit, { ...issue }),
    designated,
  );
  assert.deepEqual(
    updateThreadTabIcon(designated, visit, author).get(visit),
    author,
  );
  assert.equal(updateThreadTabIcon(designated, visit, null).has(visit), false);
  assert.equal(frame.entries[frame.index].title, "The first line");
  assert.ok(!serialize(state).includes("list-todo"));
  const restored = restore(serialize(state));
  assert.equal(
    threadTabVisit(session, restored.frames[frame.id], restored.historyAccess),
    undefined,
  );
  beginHistoryCheck(state);
  assert.equal(threadTabVisit(session, frame, state.historyAccess), undefined);
});
