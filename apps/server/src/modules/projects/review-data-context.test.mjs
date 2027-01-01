import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { signDiscussion } from "./discussion-receipt.ts";
import { commentContext } from "./review-data-comments.ts";

import { dataCommentFooter, localReviewText } from "./review-data-footer.ts";

const pull = "pull-1";
const footer =
  "1 comments on data changes: https://example.test/#/thread/pull-1";

test("only the signed final paragraph for the bound review, pull and count is removed locally", () => {
  const receipt = { id: "review", parent: pull };
  const read = (body) => localReviewText(body, pull, "review", receipt, 1);
  const authored = `**My note**\n\n> ${footer}\n\n${footer}`;
  assert.equal(dataCommentFooter(1, pull, "https://example.test"), footer);
  assert.equal(read(footer), "");
  assert.equal(read(`${authored}\n\n${footer}`), authored);
  assert.equal(localReviewText(footer, pull, "review", receipt, 2), footer);
  assert.equal(localReviewText(footer, pull, "other", receipt, 1), footer);
  assert.equal(localReviewText(footer, pull, "review", undefined, 1), footer);
  assert.equal(localReviewText(footer, pull, "review", receipt, null), footer);
  assert.equal(
    localReviewText(footer, "another", "review", receipt, 1),
    footer,
  );
  for (const body of [
    `> ${footer}`,
    `${footer}/edit`,
    `${footer}\nmore`,
    `**${footer}**`,
    footer.replace("pull-1", "pull-2"),
  ])
    assert.equal(read(body), body);
});

test("a verified sync can identify an old binding without editing it, and loses proof on an unsigned edit", async () => {
  const { saveDiscussionPost, isGeneratedReviewSummary } = await import(
    "./github-discussion-posts.ts"
  );
  const { recoverPost } = await import("./github-review-sync.ts");
  const source = {
    kind: "review",
    memberId: "member",
    githubId: "7",
    pullId: pull,
  };
  const label = "Review comments";
  const stamp = "2027-01-01T10:00:00.000Z";
  const binding = {
    ...source,
    githubId: "9",
    githubAuthorId: "7",
    threadId: "review",
    parentThreadId: pull,
    remoteUpdatedAt: stamp,
    remoteDigest: createHash("sha256").update(label).digest("hex"),
  };
  const ctx = {
    db: {
      update: () => ({
        set: (value) => ({ where: () => Object.assign(binding, value) }),
      }),
    },
  };
  const signed = signDiscussion("fixture", source, "review", pull, footer);
  const read = (body, id = pull) =>
    recoverPost(ctx, "fixture", "review", id, 7, body, binding);
  assert.equal(await read(signed, "another"), undefined);
  assert.equal(
    await read(signed.replace("1 comments", "2 comments")),
    undefined,
  );
  async function sync(body) {
    const receipt = await read(body);
    await saveDiscussionPost(ctx, {
      kind: "review",
      pullId: pull,
      parentThreadId: pull,
      bindings: new Map([["9", binding]]),
      generatedSummary:
        localReviewText(
          body === signed ? footer : body,
          pull,
          binding.threadId,
          receipt,
          1,
        ) === "",
      row: {
        id: 9,
        user: { id: 7, login: "writer" },
        body: label,
        updated_at: stamp,
      },
    });
  }
  assert.equal(isGeneratedReviewSummary(binding.remoteDigest, label), false);
  await sync(signed);
  assert.equal(isGeneratedReviewSummary(binding.remoteDigest, label), true);
  assert.equal(
    isGeneratedReviewSummary(binding.remoteDigest, `Edited\n\n${footer}`),
    false,
  );
  await sync(label);
  assert.equal(isGeneratedReviewSummary(binding.remoteDigest, label), false);
});

test("a live anchor must match the exact row, revision and saved cell or snapshot", () => {
  const primaryKey = { id: "42", region: "East" };
  const before = { ...primaryKey, status: "active", budget: 200 };
  const after = { status: "paused", budget: 300 };
  const change = {
    id: "change",
    op: "update",
    targetId: "ads",
    rdbId: "workspace",
    schemaName: "public",
    tableName: "ads",
    primaryKey,
    before,
    after,
  };
  const row = {
    changeId: change.id,
    rdb: change.rdbId,
    schema: "public",
    table: "ads",
    primaryKey,
    newValue: { ...before, ...after },
  };
  const cell = { ...row, column: "status", newValue: "paused" };
  const get = (anchor, version = 4) =>
    commentContext(anchor, change, pull, 4, version);
  assert.deepEqual(get(row).previousValues, { status: "active", budget: 200 });
  assert.deepEqual(get(cell).previousValues, { status: "active" });
  assert.equal(get(cell, 3).previousValues, undefined);
  assert.equal(get({ ...row, newValue: after }), undefined);
  for (const key of [
    "rdb",
    "schema",
    "table",
    "changeId",
    "column",
    "newValue",
  ])
    assert.equal(get({ ...cell, [key]: "different" }), undefined);
  assert.equal(get({ ...cell, primaryKey: { id: "42" } }), undefined);
  assert.equal(commentContext(cell, undefined, pull, 4, 4), undefined);
  assert.equal(
    commentContext(
      { ...row, newValue: null },
      { ...change, op: "delete" },
      pull,
      4,
      4,
    ).previousValues,
    undefined,
  );
});
