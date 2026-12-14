import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  projectCommands,
  pullCommands,
  reviewDetails,
} from "@work-system/protocol/projects";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === "POST" && res.url().endsWith(`/${command}`),
  );
}

test("RV-05 checks channel participation before sending a mixed review and reconnects a lost ACK", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      origin,
      branch,
      channelId,
      projectId,
      author,
      reader,
      selectedPath,
      excludedPath,
      invoke,
      providerReviews,
      loseNextReviewReply,
    }) => {
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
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
        await A.goto(`${origin}/#/thread/${branch}`);
        const composer = A.getByRole("textbox", {
          name: "Reply...",
          exact: true,
        });
        await composer.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByRole("checkbox", {
            name: `Include ${selectedPath}`,
            exact: true,
          }),
        ).toBeChecked();
        await A.getByRole("checkbox", {
          name: `Include ${excludedPath}`,
          exact: true,
        }).click();
        await A.getByRole("checkbox", {
          name: "Include people",
          exact: true,
        }).click();
        await composer.fill("Review the release notes and the selected row");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const uploading = response(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await uploading;
        expect(uploaded.status()).toBe(200);
        const { pullId, headSha, dataUpload } = await uploaded.json();
        expect(dataUpload.dataVersion).toBe(1);

        await invoke(b, c.leaveChannel.name, { channelId });
        expect(
          await invoke(b, projectCommands.get.name, { projectId }),
        ).toMatchObject({
          role: "member",
          access: "granted",
        });
        expect(await invoke(b, c.getChannel.name, { channelId })).toMatchObject(
          {
            joined: false,
            canPost: false,
          },
        );
        await expect(
          invoke(b, pullCommands.review.name, {
            id: randomUUID(),
            pullId,
            headSha,
            expectedDataVersion: 1,
            verdict: "approve",
            body: "",
          }),
        ).rejects.toMatchObject({
          status: 403,
          message: "Join the channel first.",
        });
        expect(providerReviews.map(({ id }) => id)).toEqual([]);

        const reviewRequests: unknown[] = [];
        B.on("request", (req) => {
          if (req.url().endsWith(`/${pullCommands.review.name}`))
            reviewRequests.push(req.postDataJSON());
        });
        const address = `${origin}/#/pull-request/${pullId}`;
        await B.goto(address);
        const join = B.getByRole("button", {
          name: "Join channel",
          exact: true,
        });
        const notice = B.getByText("Join this channel to submit a review.");
        const send = B.getByRole("button", { name: "Send", exact: true });
        await expect(notice).toBeVisible();
        await expect(send).toHaveCount(0);
        await B.screenshot({ path: info.outputPath("before-joining.png") });
        async function joinChannel() {
          const joining = response(B, c.joinChannel.name);
          await join.click();
          const joined = await joining;
          expect(joined.status()).toBe(200);
          expect(joined.request().postDataJSON()).toEqual({ channelId });
          await expect(notice).toHaveCount(0);
        }
        await joinChannel();
        const review = B.getByRole("textbox", { name: "Review", exact: true });
        await review.fill("Approved on the current data version");

        // Another window for B leaves the channel while this draft stays open.
        await invoke(b, c.leaveChannel.name, { channelId });
        await expect(notice).toBeVisible();
        await expect(send).toHaveCount(0);
        expect(reviewRequests).toHaveLength(0);
        await joinChannel();
        await expect(review).toHaveText("Approved on the current data version");
        await review.click();
        await B.getByRole("tab", { name: "Approve", exact: true }).click();
        const submitReview = B.getByRole("button", {
          name: "Submit review",
          exact: true,
        });
        await expect(submitReview).toBeEnabled();
        loseNextReviewReply();
        const first = response(B, pullCommands.review.name);
        await submitReview.click();
        expect((await first).status()).toBe(502);
        expect(providerReviews).toHaveLength(1);
        const remoteId = providerReviews[0].id;
        const retry = response(B, pullCommands.review.name);
        await submitReview.click();
        const recovered = await retry;
        expect(recovered.status()).toBe(200);
        const { threadId } = pullCommands.review.output.parse(
          await recovered.json(),
        );
        expect(reviewRequests).toHaveLength(2);
        expect(reviewRequests[0]).toEqual(reviewRequests[1]);
        expect(reviewRequests[1]).toMatchObject({
          id: threadId,
          verdict: "approve",
          expectedDataVersion: 1,
        });
        expect(providerReviews.map(({ id }) => id)).toEqual([remoteId]);
        const timeline = await invoke(a, reviewDetails.timeline.name, {
          pullId,
        });
        expect(timeline.reviews).toMatchObject([{ threadId, authorId: b.id }]);
        await expect(
          B.getByText("Approved on the current data version", { exact: true }),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("submitted-review.png") });
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              channelId,
              pullId,
              headSha,
              dataVersion: 1,
              remoteReviewsBeforeJoin: 0,
              browserAttemptsBeforeJoin: 0,
              reviewer: b.id,
              remoteId,
              threadId,
              reviewRequests,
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
