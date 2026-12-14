import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === "POST" && res.url().endsWith(`/${command}`),
  );
}

test("DR-22 reviews the remaining data on a GitHub-merged pull and applies that version", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      origin,
      branch,
      rdb,
      author,
      selectedPath,
      excludedPath,
      worktree,
      invoke,
      setRequireReview,
      mergeExternally,
      mergedFiles,
      originalFile,
      providerActions,
      providerReviews,
    }) => {
      await setRequireReview(true);
      const writer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      const reviewer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(reviewer, origin, b.state.headers);
        await A.goto(`${origin}/#/thread/${branch}`);
        const composer = A.getByRole("textbox", {
          name: "Reply...",
          exact: true,
        });
        await composer.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        for (const name of [excludedPath, "people"])
          await A.getByRole("checkbox", {
            name: `Include ${name}`,
            exact: true,
          }).uncheck();
        await composer.fill("Review the release notes and the selected row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const uploading = response(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await uploading;
        expect(await uploaded.text()).toContain("pullId");
        const { pullId, headSha, dataUpload } = await uploaded.json();
        expect(dataUpload.dataVersion).toBe(1);

        const pull = (who: typeof a) =>
          invoke(who, "projects.pull.get", { pullId });
        const issue = (who: typeof a) =>
          invoke(who, "projects.issue.get", { threadId: branch });
        const reviewSummary = () =>
          invoke(b, "pullRequest.getDataChanges", {
            pullRequestId: pullId,
            includeReviewState: true,
          });
        async function original(who: typeof a) {
          const rows = await invoke(who, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          });
          const history = await invoke(who, "dataHistory.list", { rdb });
          return {
            rows: rows.rows.map(
              (row: { values: { label: string } }) => row.values.label,
            ),
            history: history.items,
            issueStatus: (await issue(who)).status,
          };
        }

        // The GitHub stand-in changes the actual bare repository and its remote
        // PR. Work System discovers that result through its normal refresh.
        const { number } = await pull(a);
        const cleanups: string[] = [];
        A.on("response", async (r) => {
          if (
            r.request().method() === "POST" &&
            r.url().endsWith("/local.cleanupMerged")
          )
            cleanups.push((await r.json()).outcome);
        });
        await mergeExternally(number);
        expect(await mergedFiles()).toEqual([selectedPath]);
        expect(await originalFile(selectedPath)).toBe("Ready for review.\n");
        expect(
          await invoke(b, "projects.pull.refresh", { pullId }),
        ).toMatchObject({
          threadId: pullId,
          state: "files_merged",
          headSha,
          dataVersion: 1,
        });
        // MG-09.4: the file decision precedes applying any rows. The
        // unselected edit must stay on the author's branch.
        await expect.poll(() => cleanups).toEqual(["kept_dirty"]);
        await expect(
          A.getByText(
            "FLOW-001 was merged. Your local changes are still on flow-001",
            { exact: true },
          ),
        ).toBeVisible();
        expect((await git(worktree, "branch", "--show-current")).trim()).toBe(
          "flow-001",
        );
        expect(await git(worktree, "status", "--porcelain")).toContain(
          excludedPath,
        );
        const partial = await original(b);
        expect(partial).toEqual({
          rows: ["Existing"],
          history: [],
          issueStatus: "need_review",
        });
        expect((await reviewSummary()).reviewState.approval).toBe("none");
        expect(providerReviews).toHaveLength(0);

        const views = (who: typeof a, section: "created" | "toReview") =>
          invoke(who, "projects.pull.list", {
            section,
            includeHomeReviews: true,
          });
        expect((await views(a, "created")).pulls).toMatchObject([
          { threadId: pullId, state: "files_merged" },
        ]);
        expect((await views(b, "toReview")).pulls).toEqual([]);
        await A.goto(`${origin}/#/reviews`);
        await A.getByRole("tab", { name: /Created/ }).click();
        const home = A.locator('[data-slot="reviews-screen"]');
        await expect(home.getByRole("tab", { name: /Created/ })).toHaveText(
          /Created\s*1/,
        );
        const createdRow = home.locator('[data-slot="pull-request-row"]');
        await expect(createdRow).toHaveCount(1);
        await expect(createdRow).toContainText("FLOW-001");
        await createdRow.getByRole("link").first().click();
        await expect(A.locator('[data-slot="pr-status"]')).toHaveText(
          "Data not applied",
        );
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        const status = B.locator('[data-slot="pr-status"]');
        const apply = B.getByRole("button", {
          name: "Apply data changes",
          exact: true,
        });
        const filesMerged = B.getByText(
          "Merged on GitHub. Data changes not applied yet",
          { exact: true },
        );
        await expect(status).toHaveText("Data not applied");
        await expect(filesMerged).toBeVisible();
        await expect(apply).toBeDisabled();
        await expect(
          B.getByRole("button", { name: "Squash and merge", exact: true }),
        ).toHaveCount(0);
        await B.screenshot({
          path: info.outputPath("files-merged-no-approval.png"),
        });

        const review = B.getByRole("textbox", { name: "Review", exact: true });
        await review.click();
        const approve = B.getByRole("tab", { name: "Approve", exact: true });
        await expect(approve).toBeEnabled();
        await approve.click();
        const reviewBody = "Approved the remaining data on version 1";
        await review.fill(reviewBody);
        const submitting = response(B, "projects.review.submit");
        await B.getByRole("button", {
          name: "Submit review",
          exact: true,
        }).click();
        const approved = await submitting;
        const approvedBody = await approved.json();
        expect(approved.status(), JSON.stringify(approvedBody)).toBe(200);
        const approvalInput = approved.request().postDataJSON();
        expect(approvalInput).toMatchObject({
          pullId,
          headSha,
          expectedDataVersion: 1,
          verdict: "approve",
          body: reviewBody,
          comments: [],
        });
        expect(approvedBody.threadId).toBe(approvalInput.id);
        expect(providerReviews).toHaveLength(0);
        expect((await views(b, "toReview")).pulls).toMatchObject([
          { threadId: pullId, state: "files_merged" },
        ]);
        await expect(B.getByText(reviewBody, { exact: true })).toBeVisible();
        await expect(apply).toBeEnabled();
        expect((await reviewSummary()).reviewState.approval).toBe("current");
        expect(await original(a)).toEqual(partial);
        await B.goto(`${origin}/#/reviews`);
        const reviewedHome = B.locator('[data-slot="reviews-screen"]');
        await expect(
          reviewedHome.getByText("Reviewed", { exact: true }),
        ).toBeVisible();
        const reviewedRow = reviewedHome.locator(
          '[data-slot="pull-request-row"]',
        );
        await expect(reviewedRow).toHaveCount(1);
        await reviewedRow.getByRole("link").first().click();
        await expect(status).toHaveText("Data not applied");
        await expect(apply).toBeEnabled();
        await B.screenshot({
          path: info.outputPath("approved-data-awaits-apply.png"),
        });

        const applying = response(B, "pullRequest.applyData");
        await apply.click();
        const applied = await applying;
        const applyReceipt = await applied.json();
        expect(applied.status(), JSON.stringify(applyReceipt)).toBe(200);
        const applyInput = applied.request().postDataJSON();
        expect(applyInput).toMatchObject({
          pullRequestId: pullId,
          headSha,
          expectedDataVersion: 1,
        });
        expect(applyReceipt).toMatchObject({ state: "merged", dataVersion: 1 });
        await expect(status).toHaveText("Merged");
        await expect(apply).toHaveCount(0);
        await expect(filesMerged).toHaveCount(1);
        await expect(
          B.locator('[data-slot="activity"]').getByText("Merged", {
            exact: true,
          }),
        ).toHaveCount(1);
        await expect(
          B.getByText("Applied to Workspace", { exact: true }),
        ).toBeVisible();

        const final = await original(a);
        expect(final.issueStatus).toBe("completed");
        expect(final.rows).toEqual(["Existing", "Selected device row"]);
        expect(final.history).toHaveLength(1);
        expect(final.history[0]).toMatchObject({ pullRequest: { id: pullId } });
        expect(await original(b)).toEqual(final);
        expect((await pull(b)).state).toBe("merged");
        expect(
          providerActions.filter(
            (entry: { action: string }) => entry.action === "merge",
          ),
        ).toHaveLength(0);
        expect(await mergedFiles()).toEqual([selectedPath]);
        expect(cleanups).toEqual(["kept_dirty"]);
        expect(await originalFile(excludedPath)).toBe("Draft.\n");
        await B.screenshot({ path: info.outputPath("data-applied.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              pullId,
              branch,
              headSha,
              author: a.id,
              reviewer: b.id,
              partial,
              approvalInput,
              applyInput,
              applyReceipt,
              final,
              gitPaths: await mergedFiles(),
              providerReviews: providerReviews.length,
              workSystemGitMerges: 0,
            },
            null,
            2,
          ),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { liveEvents: true },
  );
});
