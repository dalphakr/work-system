import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { channelMembers, threads } from "@work-system/db/schema/conversations";
import { dataPullReviews } from "@work-system/db/schema/data-pulls";
import {
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

// 03 RV private reviews on a data-only pull request (08 DR): a draft stays
// with its author, binds one data version, and counts only once submitted.
test("RV private review of a data-only pull request counts after submission", async (t) => {
  let previews;
  await exerciseRowPreview(
    t,
    ({ change, keyExamples }) => {
      previews = [change, keyExamples[0]];
    },
    async ({ db, a, b, invoke, rdb, projectId, channelId, branch }) => {
      const uuid7 = async () => (await db.$client`select uuidv7() as id`)[0].id;
      for (const who of [a, b]) {
        await db
          .insert(projectMembers)
          .values({ projectId, userId: who.id, role: "member" });
        await db.insert(channelMembers).values({ channelId, userId: who.id });
      }
      const changes = [];
      for (const preview of previews) {
        changes.push({
          op: "insert",
          id: randomUUID(),
          targetId: await uuid7(),
          seq: changes.length + 1,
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
          primaryKey: Object.fromEntries(
            preview.primaryKey.map((name) => [name, preview.after[name]]),
          ),
          after: preview.after,
        });
      }
      const pullId = await uuid7();
      await invoke(a, "thread.create", {
        id: pullId,
        parentThreadId: branch,
        body: "People rows",
        pull_request: {
          draft: false,
          title: "People rows",
          data_changes: [changes[0]],
        },
      });
      const list = async (who) =>
        (await invoke(who, "projects.review.listPrivate", { pullId })).reviews;
      const save = (who, input) =>
        invoke(who, "projects.review.savePrivate", {
          pullId,
          comments: [],
          expectedVersion: 0,
          ...input,
        });
      const merge = (version) =>
        invoke(a, "pullRequest.merge", {
          pullRequestId: pullId,
          expectedDataVersion: version,
        });

      // The review takes a body and a decision for one data version only.
      const reviewId = await uuid7();
      for (const extra of [
        { headSha: "a".repeat(40) },
        {
          comments: [
            {
              id: randomUUID(),
              headSha: "a".repeat(40),
              path: "README.md",
              line: 1,
              side: "RIGHT",
              body: "Line",
            },
          ],
        },
        { expectedDataVersion: undefined },
      ])
        await assert.rejects(
          save(b, {
            id: reviewId,
            body: "Looks right",
            verdict: "approve",
            expectedDataVersion: 1,
            ...extra,
          }),
          { status: 400 },
        );
      await assert.rejects(
        save(b, {
          id: reviewId,
          body: "Looks right",
          verdict: "approve",
          expectedDataVersion: 2,
        }),
        { status: 409 },
      );
      await assert.rejects(
        save(a, {
          id: await uuid7(),
          body: "Mine",
          verdict: "approve",
          expectedDataVersion: 1,
        }),
        { status: 403, code: "own_pull_request" },
      );
      const draft = await save(b, {
        id: reviewId,
        body: "Looks right",
        verdict: "approve",
        expectedDataVersion: 1,
      });
      assert.equal(draft.headSha, undefined);
      assert.equal(draft.expectedDataVersion, 1);
      assert.deepEqual(
        (await list(b)).map((r) => r.id),
        [reviewId],
      );
      assert.deepEqual(await list(a), []);
      const [root] = await db
        .select({
          isPrivate: threads.isPrivate,
          parent: threads.parentThreadId,
        })
        .from(threads)
        .where(eq(threads.id, reviewId));
      assert.deepEqual(root, { isPrivate: true, parent: pullId });
      assert.deepEqual(
        await db
          .select()
          .from(dataPullReviews)
          .where(eq(dataPullReviews.pullId, pullId)),
        [],
      );
      await assert.rejects(merge(1), { code: "not_mergeable" });

      // A new data version makes the saved decision stale until it is edited.
      const update = await invoke(a, "pullRequest.addDataChanges", {
        pullRequestId: pullId,
        requestId: await uuid7(),
        expectedDataVersion: 1,
        dataChanges: [changes[1]],
      });
      assert.equal(update.dataVersion, 2);
      const publish = (expectedVersion) =>
        invoke(b, "projects.review.publishPrivate", {
          pullId,
          id: reviewId,
          expectedVersion,
          scope: "thread_only",
        });
      await assert.rejects(publish(1), { status: 409 });
      assert.deepEqual(
        (await list(b)).map((r) => r.id),
        [reviewId],
      );
      const edited = await save(b, {
        id: reviewId,
        body: "Looks right at v2",
        verdict: "approve",
        expectedDataVersion: 2,
        expectedVersion: 1,
      });
      assert.equal(edited.version, 2);
      assert.deepEqual(await publish(2), { threadId: reviewId });
      assert.deepEqual(await list(b), []);
      const counted = await db
        .select({
          version: dataPullReviews.version,
          verdict: dataPullReviews.verdict,
        })
        .from(dataPullReviews)
        .where(eq(dataPullReviews.pullId, pullId));
      assert.deepEqual(counted, [{ version: 2, verdict: "approve" }]);
      const [published] = await db
        .select({ isPrivate: threads.isPrivate, body: threads.body })
        .from(threads)
        .where(eq(threads.id, reviewId));
      assert.deepEqual(published, {
        isPrivate: false,
        body: "Looks right at v2",
      });
      const summary = await invoke(a, "pullRequest.getDataChanges", {
        pullRequestId: pullId,
        includeReviewState: true,
      });
      assert.equal(summary.reviewState.mergeAllowed, true);
      const receipt = await merge(2);
      assert.ok(receipt.applyId);

      // Merging the only pull request completes the Issue (03 ST-07).
      const issue = await invoke(a, "projects.issue.get", { threadId: branch });
      assert.equal(issue.status, "completed");
      // Ordinary replies and Issue edits still need repository access, so grant
      // it before reopening the Issue for the reply-conversion path.
      for (const who of [a, b])
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: who.id,
          login: who.id,
          state: "granted",
        });
      await invoke(a, "projects.issue.update", {
        threadId: branch,
        status: "in_progress",
      });

      // A private reply below the pull request converts into a draft review.
      const second = await uuid7();
      await invoke(a, "thread.create", {
        id: second,
        parentThreadId: branch,
        body: "More rows",
        pull_request: {
          draft: false,
          title: "More rows",
          data_changes: [
            { ...changes[0], id: randomUUID(), targetId: await uuid7() },
          ],
        },
      });
      const reply = await uuid7();
      await invoke(b, "thread.create", {
        id: reply,
        parentThreadId: second,
        body: "Checked privately",
        visibility: "private",
      });
      await assert.rejects(
        invoke(b, "review.createFromThread", {
          threadId: reply,
          review: { verdict: "comment", data_version: 2 },
        }),
        { status: 409 },
      );
      assert.deepEqual(
        await invoke(b, "review.createFromThread", {
          threadId: reply,
          review: { verdict: "comment", data_version: 1 },
        }),
        { threadId: reply },
      );
      const converted = await invoke(b, "projects.review.listPrivate", {
        pullId: second,
      });
      assert.deepEqual(
        converted.reviews.map((r) => [r.id, r.verdict, r.expectedDataVersion]),
        [[reply, "comment", 1]],
      );
    },
  );
});
