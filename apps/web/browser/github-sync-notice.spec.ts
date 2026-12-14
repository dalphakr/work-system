import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  gate,
} from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === "POST" && res.url().endsWith(`/${command}`),
  );
}

test("03 SY-03 keeps a stale pull readable and retries GitHub from the notice", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({ a, b, db, origin, branch, author, setPullReadUnavailable }) => {
      const writer = await browser.newContext();
      const reader = await browser.newContext({
        colorScheme: "light",
        viewport: { width: 1424, height: 900 },
      });
      const fail = gate();
      const allow = gate();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(reader, origin, b.state.headers);
        await A.goto(`${origin}/#/thread/${branch}`);
        const composer = A.getByRole("textbox", {
          name: "Reply...",
          exact: true,
        });
        await composer.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await A.getByRole("tab", { name: "Ready for review" }).click();
        const description = "Keep this PR readable while GitHub is offline";
        await composer.fill(description);
        const submitting = response(A, "projects.pull.create");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const created = await submitting;
        expect(created.ok()).toBeTruthy();
        const { threadId: pullId } = await created.json();

        const body = B.locator('[data-slot="pr-post"]').getByText(description, {
          exact: true,
        });
        const notice = B.getByRole("alert").filter({
          hasText: "Couldn't sync with GitHub.",
        });
        const storedState = () =>
          db.$client`select state, last_synced_at from work_system_internal.project_pull_requests where thread_id=${pullId}`;
        const [before] = await storedState();
        setPullReadUnavailable(true);
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        await expect(body).toBeVisible();
        await expect(notice).toHaveCount(0);

        await db.$client`update work_system_internal.project_pull_requests set last_synced_at=now() - interval '16 minutes' where thread_id=${pullId}`;
        await B.reload();
        await expect(notice).toBeVisible();
        await expect(body).toBeVisible();

        let refreshes = 0;
        await B.route(
          "**/api/commands/projects.pull.refresh",
          async (route) => {
            await (++refreshes === 1 ? fail.wait : allow.wait);
            await route.continue();
          },
        );
        const retry = notice.getByRole("button", { name: "Try again" });
        const progress = B.getByText("Refreshing from GitHub…", {
          exact: true,
        });
        const failing = response(B, "projects.pull.refresh");
        await clickClock(retry);
        const first = await expectVisibleAt(progress);
        await expect(body).toBeVisible();
        fail.release();
        expect((await failing).ok()).toBeFalsy();
        await expect(notice).toContainText("Couldn't reach GitHub");
        const failure = await expectVisibleAt(notice);
        const [failed] = await storedState();
        expect(failed.state).toBe(before.state);

        await captureWidths(B, info, "sync-failed");
        setPullReadUnavailable(false);
        const retrying = response(B, "projects.pull.refresh");
        await clickClock(retry);
        const retryFirst = await expectVisibleAt(progress);
        await expect(body).toBeVisible();
        await captureWidths(B, info, "sync-retrying");
        allow.release();
        expect((await retrying).ok()).toBeTruthy();
        await expect(notice).toHaveCount(0);
        await expect(progress).toHaveCount(0);
        const complete = await expectVisibleAt(body);
        const [recovered] = await storedState();
        expect(recovered.state).toBe(before.state);
        expect(new Date(recovered.last_synced_at).getTime()).toBeGreaterThan(
          new Date(failed.last_synced_at).getTime(),
        );
        expect(refreshes).toBe(2);
        console.log(
          JSON.stringify({
            flow: "pull-refresh-retry",
            first,
            failure,
            retryFirst,
            complete,
          }),
        );
      } finally {
        fail.release();
        allow.release();
        await writer.close();
        await reader.close();
      }
    },
    { seedDeviceRows: false },
  );
});
