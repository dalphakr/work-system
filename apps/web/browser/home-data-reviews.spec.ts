import { expect, test } from "@playwright/test";
import { postId } from "../../local/src/post-id";
import { previewDarkTokens } from "./dark-preview";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("LI-08–10 requests, removes, fulfils and re-requests a data-only review without disclosing protected data", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      author,
      origin,
      branch,
      projectId,
      invoke,
      setDatabasePrivate,
      setRequireReview,
    }) => {
      await setRequireReview(true);
      await author.insert("web_input", {
        label: "private-list-value",
        note: null,
      });
      const { requestId: pullId, dataVersion } = await author.uploadNewPull(
        "Data-only review test",
      );
      await setDatabasePrivate(true);
      await expect(
        invoke(b, "projects.issue.completion", { threadId: branch }),
      ).rejects.toThrow(
        "Only members of the database can merge its data changes",
      );
      const list = (who: typeof a, section: "toReview" | "created") =>
        invoke(who, "projects.pull.list", {
          section,
          includeHomeReviews: true,
        });
      const created = () => list(a, "created");
      const reviewing = () => list(b, "toReview");
      expect(
        await invoke(a, "projects.pull.list", { section: "created" }),
      ).toEqual({ pulls: [] });
      expect((await created()).homeReviews.dataPulls).toMatchObject([
        { threadId: pullId, issueId: branch },
      ]);
      expect((await reviewing()).homeReviews.dataPulls).toEqual([]);
      const writer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      const reader = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await openSession(writer, origin, a.state.headers);
        const B = await openSession(reader, origin, b.state.headers);
        await Promise.all([
          A.goto(`${origin}/#/reviews`),
          B.goto(`${origin}/#/reviews`),
        ]);
        const authorHome = A.locator('[data-slot="reviews-screen"]');
        const reviewerHome = B.locator('[data-slot="reviews-screen"]');
        await authorHome.getByRole("tab", { name: /Created/ }).click();
        const authorRow = authorHome.locator('[data-slot="pull-request-row"]');
        await expect(authorRow).toHaveCount(1);
        await expect(
          reviewerHome.getByText("No reviews requested", { exact: true }),
        ).toBeVisible();
        const pending = () =>
          invoke(a, "pullRequest.getDataReviewRoster", {
            pullRequestId: pullId,
          });
        const reviewRequests = async () =>
          (await invoke(b, "notification.list", { filter: "all" })).filter(
            (notice: { type: string }) => notice.type === "review_requested",
          );
        const picker = A.getByPlaceholder("Search members");
        const selectReader = () =>
          A.getByRole("option", { name: /Reader/ }).click();
        const openReviewers = async () => {
          await expect(async () => {
            if (!(await picker.isVisible()))
              await A.getByRole("button", {
                name: "Reviewers",
                exact: true,
              }).click();
            await expect(picker).toBeVisible({ timeout: 800 });
          }).toPass({ timeout: 10000 });
        };
        await authorRow.getByRole("link").first().click();
        await A.getByRole("button", {
          name: "Request a review",
          exact: true,
        }).click();
        await expect(picker).toBeVisible();
        await expect(A.getByRole("option", { name: /Author/ })).toHaveCount(0);
        await selectReader();
        const requestedGroup = reviewerHome.getByText("Review requested", {
          exact: true,
        });
        const reviewedGroup = reviewerHome.getByText("Reviewed", {
          exact: true,
        });
        const requestCount = reviewerHome.getByRole("tab", {
          name: /To review/,
        });
        await expect(requestedGroup).toBeVisible();
        await expect(requestCount).toHaveText(/To review\s*1/);
        const [first] = (await pending()).pending;
        expect(first.memberId).toBe(b.id);
        const requestInput = { pullRequestId: pullId, ...first };
        await invoke(a, "pullRequest.requestDataReview", requestInput);
        expect(await reviewRequests()).toHaveLength(1);
        expect((await pending()).activities).toHaveLength(1);
        await openReviewers();
        await selectReader();
        await expect(requestedGroup).toHaveCount(0);
        await expect(
          reviewerHome.getByText("No reviews requested", { exact: true }),
        ).toBeVisible();
        expect((await pending()).pending).toEqual([]);
        await expect(
          A.getByText("Removed the review request for Reader", { exact: true }),
        ).toBeVisible();

        await A.getByRole("button", {
          name: "Request a review",
          exact: true,
        }).click();
        await selectReader();
        await expect(requestedGroup).toBeVisible();
        expect(await reviewRequests()).toHaveLength(2);
        const review = {
          id: postId(),
          parentThreadId: pullId,
          body: "A public review without database access",
          visibility: "public",
          review: { data_version: dataVersion, verdict: "approve" },
        };
        // A live conflict check can briefly occupy the shared SQL slots. Resend
        // only the same review ID after the explicit pre-execution busy response.
        const submitReview = async (input: typeof review) => {
          for (const delay of [0, 100, 300]) {
            if (delay)
              await new Promise((resolve) => setTimeout(resolve, delay));
            try {
              return await invoke(b, "thread.create", input);
            } catch (err) {
              if (
                !(
                  err instanceof Error &&
                  "code" in err &&
                  err.code === "conflict" &&
                  err.message === "Database is busy. Try again."
                )
              )
                throw err;
            }
          }
          return invoke(b, "thread.create", input);
        };
        await submitReview(review);
        await expect(requestedGroup).toHaveCount(0);
        await expect(reviewedGroup).toBeVisible();
        await expect(requestCount).toHaveText(/To review\s*0/);
        expect((await pending()).pending).toEqual([]);
        expect((await pending()).validApproverIds).toEqual([]);
        await expect(
          A.getByText("Approved · Data version 1", { exact: true }),
        ).toBeVisible();
        await expect(
          A.getByRole("img", { name: "Reader: Approved" }),
        ).toHaveCount(0);
        expect(
          (
            await invoke(a, "pullRequest.getDataChanges", {
              pullRequestId: pullId,
              includeReviewState: true,
            })
          ).reviewState.approval,
        ).toBe("none");

        await openReviewers();
        await A.getByRole("button", {
          name: "Request again from Reader",
        }).click();
        await expect(requestedGroup).toBeVisible();
        await expect(reviewedGroup).toHaveCount(0);
        const [last] = (await pending()).pending;
        expect(last.requestId).not.toBe(first.requestId);
        expect(await reviewRequests()).toHaveLength(3);
        await invoke(a, "pullRequest.requestDataReview", {
          ...requestInput,
          remove: true,
        });
        await submitReview(review);
        expect((await pending()).pending).toEqual([last]);
        expect(await reviewRequests()).toHaveLength(3);
        await submitReview({
          ...review,
          id: postId(),
          body: "Reviewed again",
        });
        await expect(requestedGroup).toHaveCount(0);
        await expect(reviewedGroup).toBeVisible();
        const reviewed = await reviewing();
        expect(reviewed.homeReviews.dataPulls).toMatchObject([
          { threadId: pullId },
        ]);
        expect(JSON.stringify(reviewed)).not.toMatch(
          /private-list-value|web_input/,
        );
        await expect(
          reviewerHome.getByText("Reviewed", { exact: true }),
        ).toBeVisible();
        const row = reviewerHome.locator('[data-slot="pull-request-row"]');
        await expect(row).toHaveCount(1);
        for (const width of [1424, 1014, 784]) {
          await B.setViewportSize({ width, height: 900 });
          for (const mode of ["light", "dark"]) {
            await previewDarkTokens(B, mode === "dark");
            await B.screenshot({
              path: info.outputPath(`reviewed-${width}-${mode}.png`),
            });
          }
        }
        await B.setViewportSize({ width: 1424, height: 900 });
        await row.getByRole("link").first().click({ button: "right" });
        await expect(
          B.getByRole("menuitem", { name: "Open issue" }),
        ).toBeVisible();
        await expect(
          B.getByRole("menuitem", { name: "Open in GitHub" }),
        ).toHaveCount(0);
        await B.keyboard.press("Escape");
        await row.getByRole("link").first().click();
        await expect(
          B.getByText("No file changes", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByText("private-list-value", { exact: true }),
        ).toHaveCount(0);
        await invoke(a, "projects.archive", { projectId, archived: true });
        expect((await created()).homeReviews.dataPulls).toEqual([]);
        expect((await reviewing()).homeReviews.dataPulls).toEqual([]);
        await expect(
          invoke(a, "pullRequest.requestDataReview", {
            ...requestInput,
            requestId: postId(),
          }),
        ).rejects.toMatchObject({ code: "project_archived" });
      } finally {
        await Promise.all([writer.close(), reader.close()]);
        await setDatabasePrivate(false);
      }
    },
    { liveEvents: true },
  );
});
