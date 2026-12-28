import assert from "node:assert/strict";
import test from "node:test";
import {
  liveArrival,
  passageSlack,
  readingEnd,
  readingTop,
  type TimelinePost,
  tabsAtEdge,
  visiblePost,
} from "../src/timeline-state.ts";

const seen: TimelinePost = {
  id: "b",
  publishedAt: "2026-06-19T12:00:00.000Z",
  createdAt: "2026-06-19T11:00:00.000Z",
  authorId: "peer",
  isPrivate: false,
  deletedAt: null,
};

test("opening history, getting the last historical page, edits and a removed tail do not announce arrivals", () => {
  const older = { ...seen, id: "a" };
  const edited = { ...seen, body: "The caption has changed." };
  assert.equal(liveArrival([seen], undefined, "me"), undefined);
  assert.equal(liveArrival([older, seen], undefined, "me"), undefined);
  assert.equal(liveArrival([older, edited], seen, "me"), undefined);
  assert.equal(liveArrival([older], seen, "me"), undefined);
  assert.equal(liveArrival([], seen, "me"), undefined);
  assert.equal(liveArrival([seen], null, "me"), seen.id);
});

test("the first held ID includes a channel copy and the member's Cloud Agent but skips their own send", () => {
  const own = { ...seen, id: "c", authorId: "me" };
  const mirrored = {
    ...seen,
    id: "d",
    sendToChannel: true,
    parentThreadId: "origin",
  };
  const agent = { ...own, id: "e", authorCloudAgent: { id: "cloud" } };
  assert.equal(liveArrival([seen, own], seen, "me"), undefined);
  assert.equal(liveArrival([seen, own, mirrored, agent], seen, "me"), "d");
  assert.equal(
    liveArrival(
      [seen, own, { ...mirrored, deletedAt: seen.createdAt }, agent],
      seen,
      "me",
    ),
    "e",
  );
});

test("a reconnect that rolled off the old ID compares publication, creation and ID in order", () => {
  const old = { ...seen, id: "z", createdAt: "2026-06-19T10:00:00.000Z" };
  const tied = { ...seen, id: "d" };
  const created = { ...seen, id: "a", createdAt: "2026-06-19T11:00:00.001Z" };
  const published = {
    ...old,
    id: "a",
    publishedAt: "2026-06-19T12:00:00.001Z",
  };
  assert.equal(liveArrival([old], seen, "me"), undefined);
  assert.equal(liveArrival([old, tied, created], seen, "me"), "d");
  assert.equal(liveArrival([old, created], seen, "me"), "a");
  assert.equal(liveArrival([published], seen, "me"), "a");
});

test("a reader can leave the end by less than a line and regain it at a fractional scroll offset", () => {
  const port = { scrollHeight: 880, clientHeight: 306, scrollTop: 558 };
  assert.equal(readingEnd(port), false);
  assert.equal(readingEnd({ ...port, scrollTop: 573.5 }), true);
  assert.equal(readingEnd({ ...port, scrollTop: 580 }), true);
  assert.equal(readingEnd({ ...port, scrollTop: 0, scrollHeight: 306 }), true);
});

test("the lower reading edge survives dock growth, a prepended page and picker dismissal", () => {
  for (const row of [44, 48]) {
    const height = 322;
    const passage = 860;
    const top = passage + 24 - height;
    const waiting = readingTop(top, height, height - row, 0);
    assert.equal(waiting + height - row - passage, 24);
    const picking = readingTop(waiting, height - row, height, 121);
    assert.equal(picking, top + 121);
    assert.equal(readingTop(picking, height, height - row, 0), waiting + 121);
    assert.equal(readingTop(0, height, height - row, 0), 0);
    assert.equal(readingTop(0, height, height, 121), 121);
  }
});

test("enlarged text gives back only spare space when a whole passage fits", () => {
  assert.equal(passageSlack(162, 144, 24), 14);
  assert.equal(passageSlack(160, 144, 24), 16);
  assert.equal(passageSlack(155, 144, 24), 0);
  assert.equal(passageSlack(260, 144, 24), 0);
  assert.equal(passageSlack(80, 48, 8), 0);
});

test("only a strip meeting the top edge while following stays pinned during keyboard use", () => {
  assert.equal(tabsAtEdge(true, -11, 45), true);
  assert.equal(tabsAtEdge(true, -4, 49), true);
  assert.equal(tabsAtEdge(false, -11, 45), false);
  assert.equal(tabsAtEdge(true, -106, 45), false);
});

test("only the portion between the pinned tabs and the picker can advance a read receipt", () => {
  const reply = { top: 45, bottom: 110, height: 65 };
  assert.equal(visiblePost(reply, 96, 218), false);
  assert.equal(visiblePost(reply, 52, 76), false);
  assert.equal(visiblePost(reply, 52, 101), true);
  assert.equal(visiblePost(reply, 110, 218), false);
  assert.equal(visiblePost({ top: 60, bottom: 60, height: 0 }, 10, 90), false);
});
