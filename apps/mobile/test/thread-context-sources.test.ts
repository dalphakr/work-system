import assert from "node:assert/strict";
import test from "node:test";
import { contextCommands } from "@work-system/protocol/context";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  earlierSource,
  emptyEarlier,
  replySources,
  summaryContent,
  type ThreadSummary,
} from "../src/context-summary.ts";
import { countLabel, sectionCount } from "../src/thread-counts.ts";

Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
const { ContextByline, ContextReadout } = await import(
  "../src/thread-context-sources.tsx"
);

const channel = { id: "launch", name: "discussion", type: "project" } as const;
const thread = { id: "original", channelId: channel.id, parentThreadId: null };
const timestamp = "2026-12-27T13:56:00Z";
const earlier = {
  editedBy: null,
  updatedAt: timestamp,
  sources: [],
  changesSinceEdit: 0,
  summary: "",
};
const first = { threadId: thread.id, summaries: { preceding: earlier } };

test("the first post has a named source, a separate summary status and confirmed empty history", () => {
  const data = contextCommands.getThread.output.parse(first);
  const html = renderToStaticMarkup(
    createElement(ContextReadout, {
      data,
      thread,
      channel,
      part: "preceding",
      asWritten: !summaryContent(data, "preceding", "Original").saved?.summary,
      openChannel: () => assert.fail("Unexpected navigation"),
      status: null,
      children: "Unexpected body",
    }),
  );
  assert.match(html, /Built from <button[^>]*># discussion<\/button>/);
  assert.match(html, /Sent as written\. No summary yet\./);
  assert.match(html, /role="status".*No earlier messages/);
  assert.doesNotMatch(html, /its sources|Unexpected body|Updated|Refresh/);
  assert.deepEqual(earlierSource(thread, channel), {
    id: channel.id,
    label: "# discussion",
  });
  assert.equal(
    earlierSource({ ...thread, parentThreadId: "parent" }, channel),
    undefined,
  );
  assert.equal(
    earlierSource(thread, { ...channel, id: "different" }),
    undefined,
  );
  assert.equal(earlierSource(thread, { ...channel, name: "  " }), undefined);
  assert.equal(
    earlierSource(thread, { ...channel, type: "dm", name: "Mina" })?.label,
    "Mina",
  );
});

test("unavailable, legacy, edited and nonempty material never claim that history is empty", () => {
  const examples: (ThreadSummary | undefined)[] = [
    undefined,
    { ...first, summaries: {} },
    { ...first, summaries: { preceding: null } },
    { ...first, preceding: "<thread>Agent routing</thread>" },
    ...[
      { sources: ["one"] },
      { editedBy: "peer" },
      { changesSinceEdit: 1 },
      { summary: "Visible text" },
      {
        bylines: [
          {
            threadId: "one",
            postedAt: timestamp,
            author: "Anna",
            codeUnits: 1,
          },
        ],
      },
    ].map((patch) => ({
      ...first,
      summaries: { preceding: { ...earlier, ...patch } },
    })),
  ];
  for (const data of examples) assert.equal(emptyEarlier(data), false);
});

test("an original keeps the sender, time and source breaks independently of its mention and summary", () => {
  const people = new Map([
    ["sender", { name: "Anna Park" }],
    ["reader", { name: "Jinsu Choi" }],
  ]);
  const post = { authorId: "sender", authorAgent: null, createdAt: timestamp };
  const original =
    "Release plan.\n\n[@Jinsu Choi](member://reader) can you check this?";
  const data = {
    threadId: thread.id,
    summaries: { body: null },
    body: "<thread>envelope</thread>",
  };
  assert.equal(summaryContent(data, "body", original).original, original);
  const render = (
    input:
      | typeof post
      | { authorId: null; authorAgent: string | null; createdAt: string },
  ) =>
    renderToStaticMarkup(createElement(ContextByline, { post: input, people }));
  const html = render(post);
  assert.match(html, /<b>Anna Park<\/b>/);
  assert.ok(html.includes(timestamp));
  assert.doesNotMatch(html, /Jinsu|envelope/);
  assert.doesNotMatch(render({ ...post, authorId: "missing" }), /<b>/);
  assert.doesNotMatch(render({ ...post, createdAt: "" }), /<time/);
  assert.equal(render({ ...post, authorId: null, createdAt: "" }), "");
  assert.match(
    render({ ...post, authorId: null, authorAgent: "Dot" }),
    /<b>Dot<\/b>/,
  );
  assert.equal(
    summaryContent(
      { ...data, summaries: { body: { ...earlier, summary: "Edited" } } },
      "body",
      original,
    ).original,
    undefined,
  );
});

test("reply sources preserve the direct conversation's order and exclude hidden or unrelated posts", () => {
  const first = {
    parentThreadId: thread.id,
    channelId: thread.channelId,
    isPrivate: false,
    type: "thread",
    deletedAt: null,
    body: "Plan\n\nNotes",
  } as const;
  const last = { ...first, body: "Ready." };
  const replies = [
    first,
    { ...first, parentThreadId: "other" },
    { ...first, channelId: "other" },
    { ...first, isPrivate: true },
    { ...first, type: "activity" as const },
    { ...first, deletedAt: timestamp },
    last,
  ];
  assert.deepEqual(replySources(thread, replies), [first, last]);
});

test("the thread strip distinguishes pending, visible zero, unavailable and paged totals", () => {
  assert.equal(
    countLabel("Shares", sectionCount("pending", 0)),
    "Shares, count loading",
  );
  assert.equal(countLabel("Files", sectionCount("success", 0)), "Files 0");
  assert.equal(countLabel("Shares", sectionCount("error", 1)), undefined);
  assert.equal(
    countLabel("Issues", sectionCount("success", 32, true)),
    undefined,
  );
  assert.equal(
    countLabel("Issues", sectionCount("success", 32, true, 41)),
    "Issues 41",
  );
  assert.equal(countLabel("Replies", 2), "Replies 2");
});
