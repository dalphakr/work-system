import { expect, test } from "@playwright/test";
import { withConversionHarness } from "../../../tests/e2e/thread-conversion.fixture.mjs";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { inspectPrivatePullLayouts } from "./private-pull-layouts";

test("04 10-1 keeps a converted mixed PR and private review on their original threads", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      author,
      reader,
      origin,
      channelId,
      branch,
      projectId,
      selectedPath,
      invoke,
      mergedFiles,
    }) => {
      const writer = await browser.newContext(),
        reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        await withConversionHarness(async (start) => {
          const pr = await start({
            runtime: author.runtime,
            member: a,
            invoke,
            channelId,
            projectId,
            parentThreadId: branch,
            body: "Publish the chosen file and customer.",
          });
          const pullId = pr.threadId;
          const change = (await author.list()).changes.find(
            (change) => change.tableName === "web_input",
          );
          try {
            const target = change.targetId;
            await pr.call("pullRequest_createFromThread", {
              threadId: pullId,
              pull_request: {
                draft: false,
                title: "Customer release",
                included_paths: [selectedPath],
                data_targets: [target],
              },
            });
          } finally {
            pr.finish();
          }
          await A.goto(origin + "/#/thread/" + pullId);
          await expect(A.locator('[data-slot="data-diff"]')).toContainText(
            "Selected device row",
          );
          await inspectPrivatePullLayouts(
            A,
            info,
            origin,
            branch,
            pullId,
            (input) => invoke(a, "thread.create", input),
          );
          await A.getByRole("button", { name: "Make public", exact: true })
            .first()
            .click();
          const dialog = A.getByRole("dialog");
          await expect(dialog).toContainText("1 file · 1 table");
          const posted = A.waitForResponse((r) =>
            r.url().endsWith("/local.data.upload"),
          );
          await dialog
            .getByRole("button", { name: "Create pull request", exact: true })
            .click();
          expect(await (await posted).json()).toMatchObject({ dataVersion: 1 });
          const { headSha, title } = await invoke(b, "projects.pull.get", {
            pullId,
          });
          expect(title).toBe("Customer release");
          const summary = "I checked the file and the customer change.";
          const review = await start({
            runtime: reader.runtime,
            member: b,
            invoke,
            channelId,
            parentThreadId: pullId,
            body: summary,
          });
          const id = review.threadId;
          const input = {
            threadId: id,
            review: {
              head_sha: headSha,
              data_version: 1,
              verdict: "approve",
              data_comments: [
                {
                  body: "Check the customer label.",
                  data_anchor: { changeId: change.id, column: "label" },
                },
              ],
              comments: [
                {
                  path: selectedPath,
                  side: "RIGHT",
                  line: 1,
                  body: "Checked this line.",
                  diff_hunk: "@@ -1 +1 @@",
                },
              ],
            },
          };
          try {
            await expect(
              invoke(b, "review.createFromThread", {
                ...input,
                review: { ...input.review, data_version: 2 },
              }),
            ).rejects.toMatchObject({ code: "pull_request_changed" });
            await review.call("review_createFromThread", input);
            await review.call("review_createFromThread", input);
          } finally {
            review.finish();
          }
          await expect(
            invoke(a, "thread.get", { threadId: id }),
          ).rejects.toMatchObject({ code: "not_found" });
          const draft = await invoke(b, "projects.review.getPrivate", {
            id,
            pullId,
          });
          expect(draft).toMatchObject({
            id,
            version: 1,
            body: summary,
            expectedDataVersion: 1,
            headSha,
          });
          expect(draft.comments).toHaveLength(1);
          expect(draft.dataComments).toMatchObject(input.review.data_comments);
          expect(
            (
              await invoke(b, "thread.get", {
                threadId: draft.dataComments[0].id,
              })
            ).thread.isPrivate,
          ).toBe(true);
          await B.goto(origin + "/#/thread/" + id);
          await expect(
            B.getByText(summary, { exact: true }).first(),
          ).toBeVisible();
          await B.screenshot({ path: info.outputPath("private-review.png") });
          await B.goto(origin + "/#/pull-request/" + pullId);
          const draftRow = B.locator('[data-slot="thread-row"]').filter({
            has: B.getByRole("button", { name: "Edit review" }),
          });
          await expect(draftRow).toContainText("Check the customer label.");
          await draftRow.getByRole("button", { name: "Submit review" }).click();
          const confirm = B.getByRole("dialog");
          await confirm
            .getByRole("radio", { name: "Thread and all replies (2)" })
            .click();
          await B.screenshot({
            path: info.outputPath("review-publication.png"),
          });
          const submitting = B.waitForResponse((r) =>
            r.url().endsWith("/projects.review.publishPrivate"),
          );
          await confirm
            .getByRole("button", { name: "Submit review", exact: true })
            .click();
          expect(await (await submitting).json()).toMatchObject({
            threadId: id,
          });
          expect(
            await invoke(b, "projects.review.publishPrivate", {
              id,
              pullId,
              expectedVersion: 1,
              scope: "with_replies",
            }),
          ).toEqual({ threadId: id });
          const timeline = await invoke(a, "projects.pull.timeline", {
            pullId,
            includeDataComments: true,
          });
          expect(timeline.dataComments).toEqual([
            expect.objectContaining({
              body: "Check the customer label.",
              reviewId: id,
            }),
          ]);
          for (const [threadId, parentThreadId] of [
            [id, pullId],
            [draft.comments[0].id, id],
            [draft.dataComments[0].id, id],
          ]) {
            expect(
              (await invoke(a, "thread.get", { threadId })).thread,
            ).toMatchObject({ id: threadId, parentThreadId, isPrivate: false });
          }
          await invoke(b, "projects.pull.merge", {
            pullId,
            headSha,
            expectedDataVersion: 1,
            method: "squash",
          });
          expect(await mergedFiles()).toEqual([selectedPath]);
        });
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { liveEvents: true },
  );
});

test("RV-09 publishes a file-only converted review while its AI conversation stays private", async () => {
  await withMixedFixture(
    async ({
      a,
      b,
      author,
      reader,
      invoke,
      projectId,
      channelId,
      branch,
      selectedPath,
      providerReviews,
    }) => {
      await withConversionHarness(async (start) => {
        const pr = await start({
          member: a,
          runtime: author.runtime,
          invoke,
          channelId,
          projectId,
          parentThreadId: branch,
          body: "Release notes only.",
        });
        const pullId = pr.threadId;
        try {
          await pr.call("pullRequest_createFromThread", {
            threadId: pullId,
            pull_request: { draft: false, included_paths: [selectedPath] },
          });
        } finally {
          pr.finish();
        }
        const identity = {
          threadId: pullId,
          projectId,
          expectedMemberId: a.id,
        };
        const { title, branch: gitBranch } = await invoke(
          a,
          "projects.pull.privateDraft",
          { threadId: pullId },
        );
        await author.runtime.command("local.preparePullCommit", {
          ...identity,
          message: title,
          paths: [selectedPath],
          branch: gitBranch,
        });
        const { sha } = await author.runtime.command(
          "local.pushPullCommit",
          identity,
        );
        await invoke(a, "thread.publish", {
          threadId: pullId,
          expectedHeadSha: sha,
          expectedPaths: [selectedPath],
          scope: "thread_only",
          draft: false,
        });
        const review = await start({
          member: b,
          runtime: reader.runtime,
          invoke,
          channelId,
          parentThreadId: pullId,
          body: "",
        });
        const id = review.threadId;
        const children = (
          await invoke(b, "thread.listReplies", { threadId: id })
        ).threads;
        try {
          const input = {
            threadId: id,
            review: { head_sha: sha, verdict: "approve" },
          };
          const other = await invoke(b, "thread.create", {
            parentThreadId: pullId,
            body: "Unrelated private reply",
            visibility: "private",
          });
          await expect(
            review.call("review_createFromThread", {
              ...input,
              threadId: other.id,
            }),
          ).rejects.toThrow(/current AI thread/);
          await review.call("review_createFromThread", input);
          await Promise.all([
            invoke(b, "review.createFromThread", input),
            invoke(b, "review.createFromThread", input),
          ]);
          expect(providerReviews).toHaveLength(0);
        } finally {
          review.finish();
        }
        await invoke(b, "projects.review.publishPrivate", {
          id,
          pullId,
          expectedVersion: 1,
          scope: "thread_only",
        });
        expect(providerReviews).toHaveLength(1);
        expect(
          (await invoke(a, "thread.get", { threadId: id })).thread.isPrivate,
        ).toBe(false);
        for (const child of children)
          await expect(
            invoke(a, "thread.get", { threadId: child.id }),
          ).rejects.toMatchObject({ code: "not_found" });
      });
    },
    { seedDeviceRows: false },
  );
});
