import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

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
const { ReviewActivity } = await vite.ssrLoadModule(
  "/src/features/projects/review-activity.tsx",
);

const activity = (row) => ({
  id: row.id,
  kind: "draft_opened",
  actorId: "mem-1",
  headSha: "abc",
  createdAt: "2026-12-04T10:00:00.000Z",
  ...row,
});
const render = (activities) =>
  renderToStaticMarkup(
    React.createElement(ReviewActivity, {
      fileScope: {},
      timeline: { activities, reviews: [], comments: [] },
      threads: [],
      person: (id) => ({ name: id === "mem-1" ? "Alice" : id }),
      memberProfile: () => null,
      findMember: () => undefined,
      head: "abc",
      hunkFor: () => "",
      openFile: () => {},
      openThread: () => {},
    }),
  );

// #1997 / P-249: a pull request a cloud Agent opened names the Agent on the
// activity row with its cloud avatar; a member's row stays as it was.
test("a cloud Agent's activity row is labeled with its alias and cloud avatar", () => {
  const html = render([
    activity({
      id: "a1",
      actorCloudAgent: {
        id: "agent-1",
        service: "chatgpt_dot",
        disconnected: false,
      },
      actorAgent: "Dot",
    }),
  ]);
  assert.match(html, /aria-label="Dot \(Agent\)"/);
  assert.match(html, /lucide-cloud/);
  assert.doesNotMatch(html, /aria-label="Alice"/);
  const member = render([activity({ id: "a2" })]);
  assert.match(member, /aria-label="Alice"/);
  assert.doesNotMatch(member, /lucide-cloud/);
});

test("review comment actions expose the inline reply count and respect a private review", async () => {
  const { ReviewCommentActions, inlineReviewReplyLabel } =
    await vite.ssrLoadModule("/src/features/projects/review-activity.tsx");
  const html = renderToStaticMarkup(
    React.createElement(ReviewCommentActions, {
      id: "inline",
      isPrivate: true,
      canReact: false,
      replyCount: 3,
      replyLabel: inlineReviewReplyLabel("src/example.ts", 1002, 3),
      openThread() {},
      onAction() {},
    }),
  );
  assert.match(
    html,
    /aria-label="View 3 replies to comment on src\/example.ts:1002"/,
  );
  assert.match(
    html,
    /aria-label="Add reaction"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Add reaction"/,
  );
  assert.match(
    html,
    /aria-label="Share"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Share"/,
  );
});

test("PR share visibility distinguishes loading, empty, and restricted conversations", async () => {
  const { PullShareVisibility } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/pr/share-visibility",
  );
  const shareVisibility = (props) =>
    renderToStaticMarkup(React.createElement(PullShareVisibility, props));
  assert.match(shareVisibility({ total: 0 }), /Loading shares/);
  assert.doesNotMatch(shareVisibility({ total: 0 }), /Not shared yet/);
  assert.match(shareVisibility({ total: 0, visible: 0 }), /Not shared yet/);
  assert.match(
    shareVisibility({ total: 12, visible: 0 }),
    /12 more in conversations/,
  );
  assert.match(
    shareVisibility({ total: 12, visible: 9 }),
    /3 more in conversations/,
  );
  assert.equal(shareVisibility({ total: 12, visible: 12 }), "");
});

test("the individual diff trigger names the action and carries the expanded state", async () => {
  const { DiffFile } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/pr/diff",
  );
  const file = {
    path: "src/shared/example.ts",
    status: "modified",
    additions: 2,
    deletions: 1,
  };
  for (const [open, action] of [
    [false, "Expand"],
    [true, "Collapse"],
  ]) {
    const html = renderToStaticMarkup(
      React.createElement(DiffFile, { file, open }),
    );
    const trigger = html.match(
      /<button[^>]+aria-label="(?:Collapse|Expand) [^"]+"[^>]*>/,
    )?.[0];
    assert.ok(trigger);
    assert.ok(trigger.includes(`aria-label="${action} ${file.path}"`));
    assert.ok(trigger.includes(`aria-expanded="${open}"`));
  }
});

test("merge failure keeps the complete reason and the same retry label in progress", async () => {
  const { MergeFailure } = await vite.ssrLoadModule(
    "@work-system/ui/patterns/pr/merge-button",
  );
  const reason =
    "GitHub couldn't merge feature/very-long-branch-name after another change.";
  const failure = (retrying) =>
    renderToStaticMarkup(
      React.createElement(MergeFailure, { reason, retrying, onRetry() {} }),
    );
  const idle = failure(false);
  assert.match(idle, /after another change\./);
  assert.ok(idle.indexOf("after another change.") < idle.indexOf("Try again"));
  assert.match(idle, /lucide-rotate-cw/);
  const pending = failure(true);
  assert.match(pending, /aria-busy="true"/);
  assert.match(pending, /Try again/);
  assert.doesNotMatch(pending, /lucide-rotate-cw/);
});
