import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import { dataPullReviews } from "@work-system/db/schema/data-pulls";
import {
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { asc, eq, inArray } from "drizzle-orm";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 08 DR-09: row and cell comments on the data Diff go with the review of a
// data-only pull request, whether it is submitted directly or as a private review.
test("DR-09 data-only pull request reviews carry their data comments", async (t) => {
  let preview;
  await exerciseRowPreview(
    t,
    ({ change }) => {
      preview = change;
    },
    async ({ db, a, b, invoke, rdb, projectId, channelId, branch }) => {
      const uuid7 = async () => (await db.$client`select uuidv7() as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      const primaryKey = Object.fromEntries(
        preview.primaryKey.map((name) => [name, preview.after[name]]),
      );
      const column = Object.keys(preview.after).find(
        (name) => !Object.hasOwn(primaryKey, name),
      );
      assert.ok(column);
      const change = {
        op: "insert",
        id: randomUUID(),
        targetId: await uuid7(),
        seq: 1,
        version: 1,
        recordedBy: a.id,
        recordedAgent: null,
        recordedAt: new Date().toISOString(),
        rdbId: rdb,
        targetKind: "table",
        schemaName: preview.schemaName,
        tableName: preview.tableName,
        relationOid: preview.relationOid,
        structureReadAt: preview.structureReadAt,
        rowKey: preview.rowKey,
        primaryKey,
        after: preview.after,
      };
      const pullId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullId,
        parentThreadId: branch,
        body: "People rows",
        pull_request: {
          draft: false,
          title: "People rows",
          data_changes: [change],
        },
      });
      const dataComments = [
        { data_anchor: { changeId: change.id }, body: "Check this row" },
        {
          data_anchor: { changeId: change.id, column },
          body: "Check this cell",
        },
      ];
      const review = (id, data_comments) =>
        invoke(b, "thread.create", {
          id,
          parentThreadId: pullId,
          body: "Review comments",
          review: { verdict: "comment", data_version: 1, data_comments },
        });
      const saved = async (reviewId) => {
        const [row] = await db
          .select({ dataComments: dataPullReviews.dataComments })
          .from(dataPullReviews)
          .where(eq(dataPullReviews.threadId, reviewId));
        return row?.dataComments;
      };

      // A comment needs a changed row of this pull request.
      await assert.rejects(
        review(await uuid7(), [
          { data_anchor: { changeId: randomUUID() }, body: "Elsewhere" },
        ]),
        { status: 400 },
      );

      const reviewId = await uuid7();
      await review(reviewId, dataComments);
      const comments = await saved(reviewId);
      assert.deepEqual(
        comments.map(({ body, data_anchor }) => [
          body,
          data_anchor.changeId,
          data_anchor.column,
          data_anchor.primaryKey,
        ]),
        [
          ["Check this row", change.id, undefined, primaryKey],
          ["Check this cell", change.id, column, primaryKey],
        ],
      );
      const posts = await db
        .select({
          id: threads.id,
          parent: threads.parentThreadId,
          rdb: threads.dataReviewRdbId,
          isPrivate: threads.isPrivate,
        })
        .from(threads)
        .where(
          inArray(
            threads.id,
            comments.map((comment) => comment.threadId),
          ),
        );
      assert.equal(posts.length, 2);
      for (const post of posts)
        assert.deepEqual(
          { parent: post.parent, rdb: post.rdb, isPrivate: post.isPrivate },
          { parent: reviewId, rdb, isPrivate: false },
        );

      // A retried submission keeps its comments and can't swap them.
      await review(reviewId, dataComments);
      assert.deepEqual(await saved(reviewId), comments);
      await assert.rejects(review(reviewId, dataComments.slice(0, 1)), {
        status: 409,
      });

      // The author reads the comments with their review on the pull request.
      const read = await invoke(a, "pullRequest.getDataReviewComments", {
        pullRequestId: pullId,
      });
      assert.deepEqual(read.hiddenDataComments, []);
      assert.deepEqual(
        read.dataComments.map((comment) => [
          comment.reviewId,
          comment.threadId,
          comment.body,
          comment.outdated,
        ]),
        comments.map((comment) => [
          reviewId,
          comment.threadId,
          comment.body,
          false,
        ]),
      );

      // A private review keeps its data comments as private posts until it
      // is submitted, then they become the review's comment threads.
      const privateId = await uuid7();
      const privateComments = dataComments.map((comment) => ({
        ...comment,
        id: randomUUID(),
      }));
      const draft = await invoke(b, "projects.review.savePrivate", {
        pullId,
        id: privateId,
        body: "",
        verdict: "comment",
        comments: [],
        dataComments: privateComments,
        expectedDataVersion: 1,
        expectedVersion: 0,
      });
      assert.deepEqual(
        draft.dataComments.map((comment) => comment.id),
        privateComments.map((comment) => comment.id),
      );
      const privatePosts = () =>
        db
          .select({
            isPrivate: threads.isPrivate,
            parent: threads.parentThreadId,
          })
          .from(threads)
          .where(
            inArray(
              threads.id,
              privateComments.map((comment) => comment.id),
            ),
          )
          .orderBy(asc(threads.id));
      assert.deepEqual(await privatePosts(), [
        { isPrivate: true, parent: privateId },
        { isPrivate: true, parent: privateId },
      ]);
      assert.equal(await saved(privateId), undefined);
      assert.deepEqual(
        await invoke(b, "projects.review.publishPrivate", {
          pullId,
          id: privateId,
          expectedVersion: 1,
          scope: "thread_only",
        }),
        { threadId: privateId },
      );
      assert.deepEqual(await privatePosts(), [
        { isPrivate: false, parent: privateId },
        { isPrivate: false, parent: privateId },
      ]);
      assert.deepEqual(
        (await saved(privateId)).map((comment) => [
          comment.threadId,
          comment.body,
        ]),
        privateComments.map((comment) => [comment.id, comment.body]),
      );
      const after = await invoke(a, "pullRequest.getDataReviewComments", {
        pullRequestId: pullId,
      });
      assert.equal(after.dataComments.length, 4);

      // A private reply below the pull request converts with its data comments.
      // An ordinary reply still needs repository access.
      await db.insert(repositoryGrants).values({
        projectId,
        memberId: b.id,
        login: b.id,
        state: "granted",
      });
      const reply = await uuid7();
      await invoke(b, "thread.create", {
        id: reply,
        parentThreadId: pullId,
        body: "Checked privately",
        visibility: "private",
      });
      await invoke(b, "review.createFromThread", {
        threadId: reply,
        review: {
          verdict: "comment",
          data_version: 1,
          data_comments: dataComments.slice(0, 1),
        },
      });
      const [converted] = (
        await invoke(b, "projects.review.listPrivate", { pullId })
      ).reviews;
      assert.deepEqual(
        converted.dataComments.map((comment) => comment.body),
        ["Check this row"],
      );
    },
  );
});
