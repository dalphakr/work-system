import assert from "node:assert/strict";
import test from "node:test";
import { postId } from "../../apps/local/src/post-id.ts";
import { withMultiRdbDevicePull } from "./multi-rdb-device-pull.fixture.mjs";
import { withConversionHarness } from "./thread-conversion.fixture.mjs";

test("04 10-1 converts and publishes a data-only PR and a private review without replacing their threads", async (t) =>
  withMultiRdbDevicePull(
    t,
    async ({
      a,
      b,
      invoke,
      db,
      device,
      stageIssue,
      workspace,
      channelId,
      projectId,
      command,
    }) => {
      const issue = await stageIssue({ privateIssue: true, stageOrder: false });
      const { issueId } = issue;
      const target = (await issue.snapshot(workspace)).changes[0].targetId;
      const description = "Review the selected customer.";
      const threadId = await withConversionHarness(async (start) => {
        const run = await start({
          runtime: device(),
          member: a,
          invoke,
          channelId,
          parentThreadId: issueId,
          body: description,
        });
        try {
          const input = {
            threadId: run.threadId,
            pull_request: { draft: false, data_targets: [target] },
          };
          await assert.rejects(
            invoke(b, "pullRequest.createFromThread", input),
            { code: "not_found" },
          );
          const children = async () =>
            (
              await invoke(a, "thread.listReplies", { threadId: run.threadId })
            ).threads.map((r) => r.id);
          const before = await children();
          const wrongParent = await invoke(a, "thread.create", {
            id: postId(),
            parentThreadId: run.threadId,
            body: "Keep this nested note.",
            visibility: "private",
          });
          const getWrong = () =>
            invoke(a, "thread.get", { threadId: wrongParent.id });
          const original = (await getWrong()).thread;
          await assert.rejects(
            invoke(a, "pullRequest.createFromThread", {
              ...input,
              threadId: wrongParent.id,
            }),
            { code: "thread_not_eligible" },
          );
          assert.deepEqual((await getWrong()).thread, original);
          const updates = () => db.$client`
            select audience from work_system_internal.ws_event
            where workspace_id=${workspace} and type='thread.updated'
              and payload->>'threadId'=${run.threadId} order by sequence`;
          const initial = await updates();
          await run.call("pullRequest_createFromThread", input);
          await run.call("pullRequest_createFromThread", input);
          const after = await updates();
          assert.equal(after.length, initial.length + 1);
          assert.deepEqual(after.at(-1).audience, { type: "member", id: a.id });
          await assert.rejects(
            invoke(a, "pullRequest.createFromThread", {
              ...input,
              pull_request: { ...input.pull_request, draft: true },
            }),
            { code: "conflict" },
          );
          assert.deepEqual(
            (await children()).sort(),
            [...before, wrongParent.id].sort(),
          );
          assert.equal(
            (await invoke(a, "thread.get", { threadId: run.threadId })).thread
              .body,
            description,
          );
          assert.deepEqual(
            (
              await invoke(a, "projects.pull.privateDraft", {
                threadId: run.threadId,
              })
            ).data_targets,
            [target],
          );
          assert.deepEqual(
            await command("local.data.privatePullOrigin", {
              threadId: run.threadId,
              issueId,
              expectedMemberId: a.id,
              expectedWorkspaceId: workspace,
            }),
            { local: true },
          );
          return run.threadId;
        } finally {
          run.finish();
        }
      });
      const { body, ...plan } = await issue.plan([workspace]);
      const receipt = await issue.submit({
        ...plan,
        destination: "publish_private_pull_request",
        pullRequestId: threadId,
        projectId,
        expectedPaths: [],
        scope: "thread_only",
        includeWorkLogs: false,
      });
      assert.equal(receipt.dataVersion, 1);
      for (const id of [threadId, issueId])
        assert.equal(
          (await invoke(b, "thread.get", { threadId: id })).thread.isPrivate,
          false,
        );
      await assert.rejects(
        invoke(a, "pullRequest.createFromThread", {
          threadId,
          pull_request: { draft: false, data_targets: [target] },
        }),
        { code: "thread_not_eligible" },
      );
      const reviewId = postId();
      await invoke(b, "thread.create", {
        id: reviewId,
        parentThreadId: threadId,
        visibility: "private",
        body: "Keep these review notes.",
      });
      const read = async (member) =>
        (await invoke(member, "thread.get", { threadId: reviewId })).thread;
      const original = await read(b);
      const review = {
        threadId: reviewId,
        review: { verdict: "approve", data_version: 1 },
      };
      const draft = { pullId: threadId, id: reviewId };
      await assert.rejects(invoke(a, "review.createFromThread", review), {
        code: "not_found",
      });
      for (let attempt = 0; attempt < 2; attempt++)
        assert.deepEqual(await invoke(b, "review.createFromThread", review), {
          threadId: reviewId,
        });
      const privateReview = await invoke(
        b,
        "projects.review.getPrivate",
        draft,
      );
      assert.equal(privateReview.id, reviewId);
      assert.equal(privateReview.body, original.body);
      assert.equal(privateReview.verdict, "approve");
      assert.equal(privateReview.version, 1);
      assert.equal(privateReview.expectedDataVersion, 1);
      assert.equal(privateReview.headSha, undefined);
      const privateThread = await read(b);
      assert.equal(privateThread.id, reviewId);
      assert.equal(privateThread.body, original.body);
      assert.equal(privateThread.parentThreadId, threadId);
      assert.equal(privateThread.isPrivate, true);
      await assert.rejects(read(a), { code: "not_found" });
      await assert.rejects(invoke(a, "projects.review.getPrivate", draft), {
        code: "not_found",
      });

      const publish = {
        ...draft,
        expectedVersion: privateReview.version,
        scope: "thread_only",
      };
      await assert.rejects(
        invoke(a, "projects.review.publishPrivate", publish),
        {
          code: "not_found",
        },
      );
      const hasApproval = async () =>
        (
          await invoke(a, "pullRequest.getDataChanges", {
            pullRequestId: threadId,
            includeReviewState: true,
          })
        ).reviewState.mergeAllowed;
      assert.equal(await hasApproval(), false);
      for (let attempt = 0; attempt < 2; attempt++)
        assert.deepEqual(
          await invoke(b, "projects.review.publishPrivate", publish),
          {
            threadId: reviewId,
          },
        );
      for (const member of [a, b]) {
        const published = await read(member);
        assert.equal(published.id, reviewId);
        assert.equal(published.body, original.body);
        assert.equal(published.parentThreadId, threadId);
        assert.equal(published.isPrivate, false);
      }
      assert.equal(await hasApproval(), true);
      assert.ok(
        (
          await invoke(b, "pullRequest.merge", {
            pullRequestId: threadId,
            expectedDataVersion: 1,
          })
        ).applyId,
      );
    },
    { stoppable: false },
  ));
