import assert from "node:assert/strict";
import test from "node:test";
import { submitGithubReview } from "./inline-review.ts";

const pull = "/repos/example/repository/pulls/4";
const head = "1".repeat(40);
const input = {
  id: "00000000-0000-7000-8000-000000000001",
  headSha: head,
  verdict: "comment",
  body: "A converted private review.",
  comments: [
    {
      path: "file.md",
      line: 1,
      side: "RIGHT",
      body: "An inline comment.",
      hunk: "@@ -0,0 +1 @@\n+Text",
    },
  ],
};

function provider(t, originalLine = 1) {
  let posted;
  let posts = 0;
  let fullReads = 0;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const { pathname } = new URL(url);
    if (pathname === `${pull}/reviews`) {
      if (request.method === "POST") {
        posts++;
        posted = JSON.parse(request.body);
        return Response.json({ id: 7, node_id: "review-7" });
      }
      return Response.json(
        posted
          ? [
              {
                id: 7,
                commit_id: head,
                body: posted.body,
                state: "COMMENTED",
                user: { id: 5 },
              },
            ]
          : [],
      );
    }
    const summaries = posted.comments.map(({ path, body }) => ({
      id: 9,
      node_id: "comment-9",
      path,
      body,
      original_commit_id: head,
      original_position: 1,
      diff_hunk: input.comments[0].hunk,
    }));
    // The review-specific endpoint omits the line and side even after the
    // review is public. The pull-level endpoint returns the full anchor.
    if (pathname === `${pull}/reviews/7/comments`)
      return Response.json(summaries);
    if (pathname === `${pull}/comments`) {
      fullReads++;
      return Response.json(
        summaries.map((row) => ({
          ...row,
          side: "RIGHT",
          original_line: originalLine,
        })),
      );
    }
    throw new Error(`Unexpected GitHub request: ${pathname}`);
  });
  return {
    submit: () =>
      submitGithubReview(
        input,
        `${pull}/reviews`,
        "test-token",
        "5",
        { head: { sha: head }, state: "closed", node_id: "pull-4" },
        (body) => body,
      ),
    counts: () => ({ posts, fullReads }),
  };
}

test("a published inline comment restores its missing line and side without posting twice", async (t) => {
  const fixture = provider(t);
  const receipt = await fixture.submit();
  assert.equal(receipt.id, 7);
  assert.equal(receipt.comments[0].id, 9);
  assert.equal(receipt.comments[0].original_line, 1);
  assert.equal(receipt.comments[0].side, "RIGHT");
  assert.deepEqual(await fixture.submit(), receipt);
  assert.deepEqual(fixture.counts(), { posts: 1, fullReads: 2 });
});

test("the full GitHub anchor still has to match the reviewed line", async (t) => {
  const fixture = provider(t, 2);
  await assert.rejects(fixture.submit(), { code: "inline_anchor_changed" });
  assert.deepEqual(fixture.counts(), { posts: 1, fullReads: 1 });
});
