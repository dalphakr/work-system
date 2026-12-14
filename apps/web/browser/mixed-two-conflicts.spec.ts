import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

const target = { schema: "public", table: "web_input" };
const diff = (page: Page) => page.locator('[data-slot="data-diff"]');
const command = (page: Page, name: string) =>
  page.waitForResponse(
    (reply) =>
      reply.request().method() === "POST" && reply.url().endsWith("/" + name),
  );

async function openTarget(page: Page) {
  if (!(await diff(page).isVisible()))
    await page
      .locator('[data-slot="data-changes"]')
      .getByRole("button", { name: target.table, exact: true })
      .click();
  await expect(diff(page)).toBeVisible();
  return diff(page);
}

test("two original conflicts require a new approval from an RDB member", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      origin,
      b,
      rdb,
      branch,
      channelId,
      author,
      reader,
      selectedPath,
      excludedPath,
      addOriginalLabel,
      originalFile,
      invoke,
      addProjectMember,
      createDevice,
      connectGitHub,
      providerActions,
    }) => {
      const c = await addProjectMember("Contributor");
      await connectGitHub(c, "third");
      await invoke(c, "rdb.join", { rdbId: rdb });
      await invoke(b, "rdb.leave", { rdbId: rdb });
      const issue = await invoke(c, "projects.issue.create", {
        channelId,
        title: "Update the original rows",
        body: "Change row two and remove row three",
        assigneeId: c.id,
        status: "in_progress",
      });
      const contributor = await createDevice(c, issue.threadId);
      await addOriginalLabel("Original row two");
      await addOriginalLabel("Original row three");
      await author.updateLabel("A proposes row two", "2");
      await author.updateLabel("A proposes row three", "3");
      await contributor.updateLabel("C changed row two", "2");
      await contributor.updateLabel(null, "3");
      const originalPull = await contributor.uploadNewPull(
        "C's data-only proposal",
      );
      expect(originalPull.dataVersion).toBe(1);

      const contexts = await Promise.all(
        [a, b, c].map(() => browser.newContext()),
      );
      try {
        const [A, B, C] = await Promise.all(
          [
            [a, author],
            [b, reader],
            [c, contributor],
          ].map(([member, device], i) =>
            openSession(
              contexts[i],
              origin,
              member.state.headers,
              device.discovery,
            ),
          ),
        );
        const aDataReview = await contexts[0].newPage();
        const addr = (id: string) => `${origin}/#/pull-request/${id}`;
        const merge = A.getByRole("button", {
          name: "Squash and merge",
          exact: true,
        });
        const rows = async () => {
          const result = await invoke(a, "table.rows", { rdb, ...target });
          return result.rows.map((row) => [row.values.id, row.values.label]);
        };
        // 03 PT-08: the PR row in the Issue's replies shows the header's status.
        const issueReply = async (
          context: (typeof contexts)[number],
          label: string,
        ) => {
          const page = await context.newPage();
          await page.goto(`${origin}/#/thread/${branch}`);
          const summary = page
            .locator('[data-slot="thread-row"]')
            .filter({ hasText: "A's mixed proposal" })
            .locator('[data-slot="review-summary"]');
          await expect(summary).toContainText(label);
          await expect(summary).toHaveCount(1);
          return page;
        };

        await A.goto(`${origin}/#/thread/${branch}`);
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await A.getByRole("checkbox", {
          name: `Include ${excludedPath}`,
        }).uncheck();
        for (const choice of [selectedPath, target.table])
          await expect(
            A.getByRole("checkbox", { name: `Include ${choice}`, exact: true }),
          ).toBeChecked();
        await reply.fill("A's mixed proposal");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const creating = command(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const created = await creating;
        expect(created.status()).toBe(200);
        const { pullId, headSha, dataUpload } = await created.json();
        expect(dataUpload.dataVersion).toBe(1);
        await A.goto(addr(pullId));
        await expect(
          A.locator('[data-slot="data-changes"]').getByRole("button", {
            name: target.table,
            exact: true,
          }),
        ).toBeVisible();

        await aDataReview.goto(addr(originalPull.requestId));
        const originalDiff = await openTarget(aDataReview);
        await expect(originalDiff).toContainText("C changed row two");
        await expect(originalDiff).toContainText("Original row three");
        const cReview = command(aDataReview, "thread.create");
        await aDataReview
          .getByRole("button", { name: "Approve", exact: true })
          .click();
        const cApproved = await cReview;
        expect(cApproved.status()).toBe(200);
        expect(cApproved.request().postDataJSON()).toMatchObject({
          parentThreadId: originalPull.requestId,
          review: { verdict: "approve", data_version: 1 },
        });
        await expect(
          aDataReview
            .getByRole("button", { name: "Reviewers", exact: true })
            .getByRole("img", { name: /: Approved$/ }),
        ).toBeVisible();
        await aDataReview.close();
        await C.goto(addr(originalPull.requestId));
        await openTarget(C);
        const cApplying = command(C, "pullRequest.merge");
        await C.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        const cApplied = await cApplying;
        expect(cApplied.status()).toBe(200);
        const { applyId: cApplyId } = await cApplied.json();
        expect(await rows()).toEqual([
          ["1", "Existing"],
          ["2", "C changed row two"],
        ]);
        expect(await originalFile(selectedPath)).toBe("Release notes.\n");

        await A.reload();
        await expect(
          A.getByText("2 conflicts with original data", { exact: true }),
        ).toBeVisible();
        await expect(merge).toBeDisabled();
        await (
          await issueReply(contexts[0], "Conflicts with original data")
        ).close();
        const pullDiff = await openTarget(A);
        const conflicts = pullDiff.getByRole("button", {
          name: "Conflict",
          exact: true,
        });
        await expect(conflicts).toHaveCount(2);
        await conflicts.first().click();
        const values = pullDiff.getByRole("table", { name: "Conflict values" });
        for (const label of [
          "C changed row two",
          "Original row two",
          "A proposes row two",
        ])
          await expect(
            values.getByRole("cell", { name: label, exact: true }),
          ).toBeVisible();
        await A.screenshot({
          path: info.outputPath("two-conflicts-row-2.png"),
        });

        async function resolve(
          choice: "Keep pull request" | "Keep original",
          version: number,
        ) {
          const resolving = command(A, "pullRequest.resolveDataConflict");
          await pullDiff
            .getByRole("button", { name: choice, exact: true })
            .click();
          const resolved = await resolving;
          expect(resolved.status()).toBe(200);
          const input = resolved.request().postDataJSON();
          expect(input).toMatchObject({
            pullRequestId: pullId,
            expectedDataVersion: version,
          });
          expect(input.stamp).toBeTruthy();
          expect((await resolved.json()).dataVersion).toBe(version + 1);
          return input.changeId;
        }
        const rowTwo = await resolve("Keep pull request", 1);
        await expect(
          A.getByText("1 conflict with original data", { exact: true }),
        ).toBeVisible();
        await expect(conflicts).toHaveCount(1);
        await conflicts.click();
        await expect(
          pullDiff.getByRole("button", {
            name: "Keep pull request",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(pullDiff).toContainText("A proposes row three");
        await A.screenshot({ path: info.outputPath("deleted-row-3.png") });
        const rowThree = await resolve("Keep original", 2);
        expect(rowThree).not.toBe(rowTwo);
        await expect(conflicts).toHaveCount(0);
        await expect(pullDiff).not.toContainText("A proposes row three");
        await expect(
          A.getByText("Data version 3", { exact: true }),
        ).toBeVisible();

        async function approve(page: Page, body: string) {
          await page.goto(addr(pullId));
          await expect(await openTarget(page)).toContainText(
            "A proposes row two",
          );
          const input = page.getByRole("textbox", {
            name: "Review",
            exact: true,
          });
          await input.fill(body);
          await page.getByRole("tab", { name: "Approve", exact: true }).click();
          const pending = command(page, "projects.review.submit");
          await page
            .getByRole("button", { name: "Submit review", exact: true })
            .click();
          const review = await pending;
          expect(review.status()).toBe(200);
          expect(review.request().postDataJSON()).toMatchObject({
            pullId,
            headSha,
            expectedDataVersion: 3,
            verdict: "approve",
          });
        }
        const currentReview = async () =>
          (
            await invoke(a, "pullRequest.getDataChanges", {
              pullRequestId: pullId,
              includeReviewState: true,
            })
          ).reviewState;
        await approve(B, "B approved files");
        await A.reload();
        await expect(
          A.getByText("B approved files", { exact: true }),
        ).toBeVisible();
        await expect(
          A.getByText("Workspace needs approval from another member", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(merge).toBeDisabled();
        // 03 PT-02 with 08 DR-12: the header waits for the RDB's approval.
        await expect(
          A.getByText("Review required", { exact: true }),
        ).toBeVisible();
        await expect(
          A.getByText("Ready to merge", { exact: true }),
        ).toHaveCount(0);
        const afterB = await currentReview();
        expect(afterB.mergeAllowed).toBe(false);
        expect(afterB.mergeBlockReason).toBe("review_required");
        expect(afterB.uncountedApproval).toBeUndefined();
        // P-308: only B learns why the approval didn't count.
        const forB = await invoke(b, "pullRequest.getDataChanges", {
          pullRequestId: pullId,
          includeReviewState: true,
        });
        expect(forB.reviewState.uncountedApproval).toEqual({
          rdbIds: [rdb],
          restricted: false,
        });
        await B.reload();
        // B can't merge, and the status line stays the same for B (08 DR-12).
        await expect(
          B.getByText("Review required", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByText("Ready to merge", { exact: true }),
        ).toHaveCount(0);
        await expect(
          B.getByText("Workspace needs approval from another member", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          B.getByText(
            "Your approval doesn't count for Workspace because you aren't a member of it.",
            { exact: true },
          ),
        ).toBeVisible();
        const viewport = B.viewportSize();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 900 });
          await B.screenshot({
            path: info.outputPath(`uncounted-approval-${width}.png`),
          });
        }
        if (viewport) await B.setViewportSize(viewport);
        const bIssue = await issueReply(contexts[1], "Review required");
        await expect(
          bIssue.getByText("Ready to merge", { exact: true }),
        ).toHaveCount(0);
        for (const width of [1424, 710, 480]) {
          await bIssue.setViewportSize({ width, height: 900 });
          await bIssue.screenshot({
            path: info.outputPath(`issue-reply-review-required-${width}.png`),
          });
        }
        await bIssue.close();
        // Search results show the same status (03 PT-08).
        const bSearch = await contexts[1].newPage();
        await bSearch.goto(`${origin}/#/search`);
        const searchBox = bSearch.getByPlaceholder(
          "Search threads, channels, people, and projects",
        );
        await searchBox.fill("mixed proposal");
        await searchBox.press("Enter");
        await expect(
          bSearch
            .locator('[data-slot="search-thread-result"]')
            .filter({ hasText: "A's mixed proposal" })
            .locator('[data-slot="review-summary"]'),
        ).toContainText("Review required");
        for (const width of [1424, 710, 480]) {
          await bSearch.setViewportSize({ width, height: 900 });
          await bSearch.screenshot({
            path: info.outputPath(`search-review-required-${width}.png`),
          });
        }
        await bSearch.close();
        await expect(
          A.getByText("Your approval doesn't count", { exact: false }),
        ).toHaveCount(0);
        await A.screenshot({ path: info.outputPath("non-rdb-approval.png") });
        expect(await rows()).toEqual([
          ["1", "Existing"],
          ["2", "C changed row two"],
        ]);
        expect(await originalFile(selectedPath)).toBe("Release notes.\n");

        await approve(C, "C approved files and final data");
        await A.reload();
        await expect(merge).toBeEnabled();
        await expect(
          A.getByText("Ready to merge", { exact: true }),
        ).toBeVisible();
        await B.reload();
        // Approved by a member, B sees the same status with the button off.
        await expect(
          B.getByText("Ready to merge", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByRole("button", { name: "Squash and merge" }),
        ).toBeDisabled();
        await (await issueReply(contexts[1], "Ready to merge")).close();
        expect((await currentReview()).mergeAllowed).toBe(true);
        const pending = command(A, "projects.pull.merge");
        await merge.click();
        const merged = await pending;
        expect(merged.status()).toBe(200);
        expect(merged.request().postDataJSON()).toMatchObject({
          pullId,
          headSha,
          expectedDataVersion: 3,
        });
        expect(await rows()).toEqual([
          ["1", "Existing"],
          ["2", "A proposes row two"],
        ]);
        expect(await originalFile(selectedPath)).toBe("Ready for review.\n");
        const histories = await invoke(a, "dataHistory.list", {
          rdb,
          ...target,
        });
        const originalHistory = histories.items.find(
          (item) => item.pullRequest?.id === originalPull.requestId,
        );
        expect(originalHistory?.id).toBe(cApplyId);
        const mergedHistory = histories.items.find(
          (item) => item.pullRequest?.id === pullId,
        );
        expect(
          mergedHistory?.changes.map((item) => [item.id, item.op]),
        ).toEqual([[rowTwo, "update"]]);
        expect(
          providerActions.filter((item) => item.action === "merge"),
        ).toHaveLength(1);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            pullId,
            headSha,
            originalPullId: originalPull.requestId,
            cApplyId,
            initialConflicts: 2,
            resolutions: [rowTwo, rowThree],
            afterB: afterB.mergeBlockReason,
            approvedVersion: 3,
            mergedHistory: mergedHistory?.id,
            finalRows: await rows(),
          }),
        );
      } finally {
        await Promise.all(contexts.map((context) => context.close()));
      }
    },
    { seedDeviceRows: false },
  );
});
