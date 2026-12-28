import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands, projectCommands } from "@work-system/protocol/projects";
import { loadingThread, threadContext } from "../src/thread-loading.ts";
import {
  canSuggestIssue,
  discussionFile,
  firstIncomingReply,
  passageLine,
  readingChange,
  readingEnd,
  relatedFiles,
  sectionTop,
  tabOffset,
  threadFirstLine,
} from "../src/timeline-state.ts";

test("a cold route borrows only the matching public channel and issue, never a stale place", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 20000 } },
  });
  const threadId = "original";
  const channelId = "discussion";
  const source = {
    id: threadId,
    channelId,
    parentThreadId: null,
    type: "thread" as const,
    isIssue: true,
    isPrivate: false,
    deletedAt: null,
  };
  assert.equal(loadingThread(client, threadId), undefined);
  assert.equal(client.getQueryCache().getAll().length, 0);
  const key = ["chat", c.getChannel.name, { channelId }];
  client.setQueryData(key, {
    id: channelId,
    name: "design",
    type: "project",
    projectId: "p",
  });
  client.setQueryData(["files", projectCommands.list.name, {}], {
    projects: [{ id: "p", name: "Studio" }],
  });
  client.setQueryData(["chat", c.listThreads.name, channelId, "events"], {
    pages: [{ threads: [source] }],
  });
  client.setQueryData(["chat", issueCommands.get.name, { threadId }], {
    threadId,
    projectId: "p",
    identifier: "STU-3",
    isPrivate: false,
  });
  const header = loadingThread(client, threadId);
  assert.ok(header?.channel);
  assert.equal(
    threadContext(header.channel, header.project, "self", "Work"),
    "Studio › # design",
  );
  assert.equal(header.identifier, "STU-3");
  assert.equal(loadingThread(client, "another"), undefined);
  assert.equal(
    loadingThread(client, threadId, { ...source, isPrivate: true }),
    undefined,
  );
  assert.equal(
    loadingThread(client, threadId, { ...source, parentThreadId: "root" }),
    undefined,
  );
  assert.equal(
    loadingThread(client, threadId, { ...source, deletedAt: "now" }),
    undefined,
  );
  await client.invalidateQueries({ queryKey: key });
  assert.equal(loadingThread(client, threadId), undefined);
  client.clear();
});

test("an issue list provides its public identifier without guessing a channel", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 20000 } },
  });
  client.setQueryData(["chat", issueCommands.list.name, { mine: true }], {
    pages: [
      {
        issues: [
          { threadId: "hidden", identifier: "STU-1", isPrivate: true },
          { threadId: "public", identifier: "STU-2", isPrivate: false },
        ],
      },
    ],
  });
  assert.equal(loadingThread(client, "hidden"), undefined);
  const result = loadingThread(client, "public");
  assert.equal(result?.identifier, "STU-2");
  assert.equal(result?.channel, undefined);
  client.clear();
});

test("the first incoming reply excludes the sender, deleted and private posts but includes their Cloud Agent", () => {
  const original = {
    id: "seen",
    authorId: "other",
    deletedAt: null,
    isPrivate: false,
  };
  const own = { ...original, id: "own", authorId: "me" };
  const rows = [
    original,
    own,
    { ...original, id: "removed", deletedAt: "now" },
    { ...original, id: "hidden", isPrivate: true },
    { ...own, id: "agent", authorCloudAgent: { id: "cloud" } },
    { ...original, id: "last" },
  ];
  assert.equal(firstIncomingReply(rows, "seen", "me"), "agent");
  assert.equal(firstIncomingReply(rows, "agent", "me"), "last");
  assert.equal(firstIncomingReply(rows, "last", "me"), undefined);
  assert.equal(firstIncomingReply(rows, "paged-out", "me"), undefined);
});

test("thread titles use readable mention and attachment names and stop before the next line", () => {
  const origin = "https://example.test";
  assert.equal(
    threadFirstLine("## Check [@Mina](member://member)\nDetails", origin),
    "Check @Mina",
  );
  assert.equal(
    threadFirstLine("![photo.png](attachment://a)", origin),
    "Image",
  );
  assert.equal(
    threadFirstLine("[q1_sales.csv](attachment://b)", origin),
    "q1_sales.csv",
  );
  assert.equal(threadFirstLine("🌱".repeat(81), origin), "🌱".repeat(80));
  assert.equal(threadFirstLine("", origin), "Thread");
});

test("suggest creating an issue only when replying with Issue is available", () => {
  const channel = {
    type: "project" as const,
    projectId: "p",
    canPost: true,
    archived: false,
  };
  const parent = { type: "thread" as const, deletedAt: null };
  assert.equal(canSuggestIssue(channel, parent, false), true);
  assert.equal(
    canSuggestIssue({ ...channel, canPost: false }, parent, false),
    false,
  );
  assert.equal(
    canSuggestIssue({ ...channel, archived: true }, parent, false),
    false,
  );
  assert.equal(
    canSuggestIssue({ ...channel, type: "file" }, parent, false),
    false,
  );
  assert.equal(
    canSuggestIssue(channel, { ...parent, deletedAt: "now" }, false),
    false,
  );
  assert.equal(
    canSuggestIssue(channel, { ...parent, dataReviewDiscussion: true }, false),
    false,
  );
  assert.equal(
    canSuggestIssue(
      channel,
      { ...parent, parentLocationKind: "pull-request" },
      false,
    ),
    false,
  );
  assert.equal(canSuggestIssue(channel, parent, true), false);
});

test("a file discussion lists its origin once before mentions, even with a namesake in another project", () => {
  const source = discussionFile(
    { type: "file", name: "src/README.md", projectId: "alpha" },
    "Alpha",
  );
  assert.ok(source);
  assert.deepEqual(relatedFiles(source, []), [source]);
  const duplicate = { ...source, mentionCount: 2 };
  const namesake = { ...duplicate, project: "Beta", projectId: "beta" };
  const sibling = { ...duplicate, path: "docs/README.md" };
  const mentions = [namesake, duplicate, sibling];
  assert.deepEqual(relatedFiles(source, mentions), [
    duplicate,
    namesake,
    sibling,
  ]);
  assert.equal(relatedFiles(undefined, mentions), mentions);
  assert.equal(
    discussionFile({ type: "project", name: "README.md", projectId: "alpha" }),
    undefined,
  );
  assert.equal(
    discussionFile({ type: "file", name: "README.md", projectId: null }),
    undefined,
  );
});

test("a moved passage opens on its current line and a removed passage has no line", () => {
  const quote = {
    line: 1,
    quote: "June total",
    prefix: "Sales: ",
    suffix: ".",
  };
  assert.equal(passageLine(quote, "June total\n\nSales: June total."), 3);
  assert.equal(passageLine(quote, "Sales: July total."), undefined);
});

test("switching sections restores the reading position without jumping over the first file or a new reply", () => {
  assert.equal(sectionTop(undefined, 887, 302), 302);
  assert.equal(sectionTop(undefined, 16, 302), 16);
  assert.equal(sectionTop(887, 0, 302), 887);
  assert.equal(sectionTop(0, 302, 302), 0);
  assert.equal(sectionTop(undefined, -7, 302), 0);
});

test("a large-text tab retains its gutter in both directions and does not recenter during count changes", () => {
  const files = tabOffset(0, 320, 346, 80, 16);
  assert.equal(346 + 80 - files, 304);
  assert.equal(tabOffset(files, 320, 150, 72, 16), files);
  assert.equal(tabOffset(files, 320, 16, 90, 16), 0);
  assert.equal(tabOffset(0, 412, 322, 74, 16), 0);
});

test("replacing marked text can clamp a followed reply without a net resize", () => {
  const before = { top: 415, height: 218, extent: 633 };
  for (const row of [44, 48]) {
    const port = {
      scrollTop: before.top,
      clientHeight: before.height,
      scrollHeight: before.extent,
    };
    assert.equal(readingEnd(port), true);
    // The mirror row disappears and returns before the next resize sample.
    port.clientHeight += row;
    port.scrollTop = port.scrollHeight - port.clientHeight;
    port.clientHeight -= row;
    assert.equal(readingEnd(port), false);
    assert.equal(readingChange(before, port, true), "clamp");
    port.scrollTop = before.top;
    assert.equal(readingChange(before, port, true), "none");
    assert.equal(readingEnd(port), true);
  }
});

test("scrollback takes precedence after reader input or when the composer frame ends", () => {
  const before = { top: 415, height: 218, extent: 633 };
  for (const distance of [2, 16, 44, 48, 415]) {
    const port = {
      scrollTop: before.top - distance,
      clientHeight: before.height,
      scrollHeight: before.extent,
    };
    assert.equal(readingChange(before, port, false), "scroll");
    assert.equal(readingEnd(port), false);
  }
});

test("keyboard, tools, picker and live content changes keep normal resize handling", () => {
  const before = { top: 415, height: 218, extent: 633 };
  for (const [clientHeight, scrollHeight] of [
    [174, 633],
    [262, 633],
    [560, 633],
    [218, 721],
    [218, 542],
  ] as const) {
    const port = {
      clientHeight,
      scrollHeight,
      scrollTop: Math.min(before.top, scrollHeight - clientHeight),
    };
    assert.equal(readingChange(before, port, true), "resize");
    assert.equal(readingChange(before, port, false), "resize");
  }
});
