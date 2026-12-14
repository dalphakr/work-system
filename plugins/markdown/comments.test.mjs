import assert from "node:assert/strict";
import test from "node:test";
import { indexText } from "@work-system/markdown/quote-index";
import { pluginBridge } from "@work-system/protocol/plugins";
import {
  commentTooltipPreview,
  fileComments,
  hitCommentsAt,
  locateComments,
  overlapRect,
} from "./comments.ts";

const quote = (text, line, prefix = "", suffix = "") => ({
  text: { quote: text, line, prefix, suffix },
});
const comment = (id, anchor, isPrivate = false) => ({
  id,
  anchor,
  isPrivate,
  authorId: "fixture-member",
  createdAt: "2026-11-28T00:00:00Z",
  firstLine: "A file comment",
  body: "A file comment",
  replyCount: 0,
  viaPlugin: null,
});

test("restores anchors by context before line distance and pairs overlapping hits", () => {
  const text = "첫 줄: alpha beta.\n나중 줄: alpha   beta!";
  const comments = [
    comment("first", quote("alpha beta", 2, "첫 줄: ", ".")),
    comment("second", quote("alpha beta", 1, "나중 줄: ", "!"), true),
    comment("overlap", quote("beta", 2)),
    comment("missing", quote("deleted", 5)),
    comment("plugin", {
      plugin: "markdown",
      data: { id: 1 },
      label: "Custom anchor",
    }),
    comment("unanchored", null),
  ];
  const { located, outdated } = locateComments(comments, indexText(text));
  assert.deepEqual(
    located.map(({ comment, span }) => [
      comment.id,
      comment.isPrivate,
      text.slice(span.start, span.end),
    ]),
    [
      ["first", false, "alpha beta"],
      ["second", true, "alpha   beta"],
      ["overlap", false, "beta"],
    ],
  );
  assert.ok(located[1].span.start <= located[2].span.start);
  assert.equal(located[1].span.end, located[2].span.end);
  assert.deepEqual(outdated, ["missing"]);
});

test("uses the common bridge for composition, overlap, and restoration", async () => {
  const calls = [];
  const scopes = [];
  const anchor = quote("alpha", 1);
  const rows = [
    comment("private", anchor, true),
    comment("removed", quote("deleted", 1)),
  ];
  const session = fileComments(
    {
      async request(method, params) {
        calls.push([method, pluginBridge[method].parse(params)]);
        return method === "work-system/comments.list" ? { comments: rows } : {};
      },
    },
    (items) => scopes.push(items),
  );
  await session.refresh();
  assert.deepEqual(scopes, [null, rows]);
  await session.compose({ anchor, quote: "alpha" });
  session.open(["private", "removed"], "modifierClick", 5, 7);
  session.report(locateComments(rows, indexText("alpha")).outdated);
  session.report(locateComments(rows, indexText("alpha deleted")).outdated);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    ["work-system/comments.list", {}],
    ["work-system/comments.compose", { anchor, quote: "alpha" }],
    [
      "work-system/comments.open",
      {
        threadIds: ["private", "removed"],
        gesture: "modifierClick",
        x: 5,
        y: 7,
      },
    ],
    ["work-system/comments.setOutdated", { threadIds: ["removed"] }],
    ["work-system/comments.setOutdated", { threadIds: [] }],
  ]);
});

test("does not restore authorized comments after a newer reply or teardown", async () => {
  const requests = [];
  const rows = [];
  const session = fileComments(
    {
      request() {
        return new Promise((resolve) => requests.push(resolve));
      },
    },
    (value) => rows.push(value),
  );
  const old = session.refresh();
  const current = session.refresh();
  requests[1]({ comments: [] });
  await current;
  requests[0]({ comments: [comment("private", quote("secret", 1), true)] });
  await old;
  const last = session.refresh();
  session.dispose();
  requests[2]({ comments: [comment("private", quote("secret", 1), true)] });
  await last;
  assert.deepEqual(rows, [null, null, [], null, null]);
});

test("formats hover tooltip previews for overlaps, empty first lines, and legacy responses", () => {
  const older = {
    ...comment("comment-1", quote("alpha beta", 1)),
    authorName: "Alice",
    createdAt: "2026-11-28T00:00:00.000Z",
    firstLine: "Older first line",
  };
  const newest = {
    ...comment("comment-2", quote("beta", 1)),
    authorName: "Codex Agent",
    createdAt: "2026-11-28T00:05:00.000Z",
    firstLine: "Latest first line\r",
  };
  const middle = {
    ...comment("comment-3", quote("beta", 1), true),
    authorName: "Bob",
    createdAt: "2026-11-28T00:02:00.000Z",
    firstLine: "Middle first line",
  };

  assert.deepEqual(commentTooltipPreview([older, newest, middle, newest]), {
    author: "Codex Agent +2",
    baseAuthor: "Codex Agent",
    firstLine: "Latest first line",
    primaryId: "comment-2",
    additionalCount: 2,
  });

  const emptyFirstLine = {
    ...comment("comment-4", quote("beta", 1)),
    authorName: "Dana",
    createdAt: "2026-11-28T00:10:00.000Z",
    firstLine: "   \r",
  };
  assert.deepEqual(commentTooltipPreview([emptyFirstLine]), {
    author: "Dana",
    baseAuthor: "Dana",
    firstLine: null,
    primaryId: "comment-4",
    additionalCount: 0,
  });
  assert.deepEqual(commentTooltipPreview([older, emptyFirstLine]), {
    author: "Dana +1",
    baseAuthor: "Dana",
    firstLine: null,
    primaryId: "comment-4",
    additionalCount: 1,
  });

  const legacyGithub = {
    ...comment("comment-5", quote("beta", 1)),
    authorId: null,
    githubAuthor: { id: "gh-1", login: "octocat", avatarUrl: null },
    firstLine: "From GitHub",
  };
  assert.deepEqual(commentTooltipPreview([legacyGithub]), {
    author: "octocat",
    baseAuthor: "octocat",
    firstLine: "From GitHub",
    primaryId: "comment-5",
    additionalCount: 0,
  });

  const legacyMember = {
    ...comment("comment-6", quote("beta", 1)),
    authorId: "raw-member-id",
    firstLine: "Legacy comment",
  };
  assert.deepEqual(commentTooltipPreview([legacyMember]), {
    author: "",
    baseAuthor: "",
    firstLine: "Legacy comment",
    primaryId: "comment-6",
    additionalCount: 0,
  });
  assert.equal(
    commentTooltipPreview([{ ...legacyMember, firstLine: "" }]),
    null,
  );

  const hits = [
    {
      comment: older,
      range: {
        getClientRects: () => [{ left: 10, top: 20, right: 100, bottom: 40 }],
      },
    },
    {
      comment: newest,
      range: {
        getClientRects: () => [{ left: 60, top: 20, right: 100, bottom: 40 }],
      },
    },
  ];
  const matched = hitCommentsAt(hits, 75, 30);
  assert.deepEqual(
    matched.map(({ hit }) => hit.comment.id),
    ["comment-1", "comment-2"],
  );
  assert.deepEqual(overlapRect(matched.map(({ rect }) => rect)), {
    left: 60,
    top: 20,
    right: 100,
    bottom: 40,
  });
  assert.deepEqual(hitCommentsAt(hits, 5, 30), []);
});
