import { expect, type Page, test } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pullCommands } from "@work-system/protocol/projects";
import { openSession } from "./device-data-session";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === "POST" && res.url().endsWith(`/${command}`),
  );
}

test("PR state changes and review channel membership show progress and recover after failure", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, b, origin, branch, channelId, author, invoke }) => {
      const writer = await browser.newContext({
        colorScheme: "light",
        viewport: { width: 1424, height: 900 },
      });
      const reviewer = await browser.newContext({
        colorScheme: "light",
        viewport: { width: 1424, height: 900 },
      });
      const failState = gate();
      const allowState = gate();
      const failJoin = gate();
      const allowJoin = gate();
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
        await A.getByRole("tab", { name: "Draft", exact: true }).click();
        const title = "Review the request once it is ready";
        await composer.fill(title);
        const creating = response(A, pullCommands.create.name);
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const created = await creating;
        expect(created.ok()).toBeTruthy();
        const { threadId: pullId } = await created.json();
        const address = `${origin}/#/pull-request/${pullId}`;
        const getPull = () => invoke(a, pullCommands.get.name, { pullId });
        expect((await getPull()).state).toBe("draft");
        await A.goto(address);

        let stateRequests = 0;
        await A.route(
          `**/api/commands/${pullCommands.change.name}`,
          async (route) => {
            expect(route.request().postDataJSON()).toEqual({
              pullId,
              action: "ready",
            });
            if (++stateRequests === 1) {
              await failState.wait;
              await route.fulfill(failRead);
            } else {
              await allowState.wait;
              await route.continue();
            }
          },
        );
        const stateProgress = A.getByRole("status").filter({
          hasText: "Changing pull request state…",
        });
        const stateError = A.getByRole("alert").filter({
          hasText: "Couldn't change the pull request state.",
        });
        const ready = A.getByRole("button", {
          name: "Ready for review",
          exact: true,
        });
        const body = A.locator('[data-slot="pr-post"]').getByText(title, {
          exact: true,
        });
        await A.getByRole("button", { name: "Pull request menu" }).click();
        await clickClock(
          A.getByRole("menuitem", { name: "Ready for review", exact: true }),
        );
        const stateFirst = await expectVisibleAt(stateProgress);
        await expect(ready).toBeDisabled();
        await expect(body).toBeVisible();
        expect((await getPull()).state).toBe("draft");

        failState.release();
        const stateFailed = await expectVisibleAt(stateError);
        await clickClock(ready);
        const stateRetry = await expectVisibleAt(stateProgress);
        await captureWidths(A, info, "pull-state-changing");
        allowState.release();
        await expect(stateError).toHaveCount(0);
        await expect(stateProgress).toHaveCount(0);
        await expect(ready).toHaveCount(0);
        const stateComplete = await expectVisibleAt(body);
        expect((await getPull()).state).toBe("open");
        expect(stateRequests).toBe(2);

        await invoke(b, conversationCommands.leaveChannel.name, { channelId });
        await B.goto(address);
        let joinRequests = 0;
        await B.route(
          `**/api/commands/${conversationCommands.joinChannel.name}`,
          async (route) => {
            expect(route.request().postDataJSON()).toEqual({ channelId });
            if (++joinRequests === 1) {
              await failJoin.wait;
              await route.fulfill(failRead);
            } else {
              await allowJoin.wait;
              await route.continue();
            }
          },
        );
        const join = B.getByRole("button", {
          name: "Join channel",
          exact: true,
        });
        const joining = B.getByRole("button", {
          name: "Joining channel…",
          exact: true,
        });
        const review = B.getByRole("textbox", { name: "Review", exact: true });
        const joiningError = B.getByRole("alert").filter({
          hasText: "Couldn't join the channel.",
        });
        const getChannel = () =>
          invoke(b, conversationCommands.getChannel.name, { channelId });
        await clickClock(join);
        const joinFirst = await expectVisibleAt(joining);
        await expect(joining).toBeDisabled();
        await expect(review).toHaveCount(0);
        expect((await getChannel()).joined).toBe(false);

        failJoin.release();
        const joinFailed = await expectVisibleAt(joiningError);
        await clickClock(join);
        const joinRetry = await expectVisibleAt(joining);
        await captureWidths(B, info, "review-channel-joining");
        allowJoin.release();
        const joinComplete = await expectVisibleAt(review);
        expect((await getChannel()).joined).toBe(true);
        expect(joinRequests).toBe(2);
        console.log(
          JSON.stringify({
            flow: "pull-state-and-review-channel",
            stateFirst,
            stateFailed,
            stateRetry,
            stateComplete,
            joinFirst,
            joinFailed,
            joinRetry,
            joinComplete,
          }),
        );
      } finally {
        failState.release();
        allowState.release();
        failJoin.release();
        allowJoin.release();
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { seedDeviceRows: false },
  );
});
