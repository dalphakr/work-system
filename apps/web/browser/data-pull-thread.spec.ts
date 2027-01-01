import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { captureSchemaWidths } from "./schema-rename-screenshots";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("review an Issue's standalone data PR, upload a new version and confirm completion on the same thread", async ({
  browser,
}, info) => {
  const originalFetch = globalThis.fetch;
  const github: string[] = [];
  globalThis.fetch = (resource, options) => {
    const url = new URL(resource instanceof Request ? resource.url : resource);
    if (url.hostname === "github.com" || url.hostname.endsWith(".github.com")) {
      github.push(url.pathname);
      throw Error("Unexpected GitHub request for standalone data");
    }
    return originalFetch(resource, options);
  };
  try {
    await withInsertFixture(
      async ({
        a,
        b,
        author,
        reader,
        origin,
        branch,
        rdb,
        db,
        projectId,
        invoke,
        setRequireReview,
      }) => {
        await setRequireReview(true);
        await author.insert("web_input", {
          label: "Before review",
          note: null,
        });
        const { requestId: id } = await author.uploadNewPull(
          "Standalone cascade review",
        );
        const addr = origin + "/#/pull-request/" + id;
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
          const shot = (file: string) => info.outputPath(file);
          const preview = () =>
            invoke(b, "projects.issue.completion", { threadId: branch });
          const update = (status: string, fields = {}) =>
            invoke(b, "projects.issue.update", {
              threadId: branch,
              status,
              ...fields,
            });
          await invoke(a, "projects.pull.change", {
            pullId: id,
            action: "draft",
          });
          await expect(preview()).rejects.toThrow(
            "Pull request is still a draft",
          );
          await update("need_review");
          await expect(preview()).rejects.toThrow("Review required");
          await update("closed");
          expect(
            (
              await invoke(a, "pullRequest.getDataChanges", {
                pullRequestId: id,
                includeReviewState: true,
              })
            ).reviewState.state,
          ).toBe("closed");
          expect(
            (await invoke(b, "projects.issue.get", { threadId: branch }))
              .hasStandaloneDataPull,
          ).toBe(true);
          await update("in_progress");
          await invoke(a, "projects.pull.change", {
            pullId: id,
            action: "reopen",
          });
          const search = await invoke(b, "search.threads", {
            query: "Standalone cascade",
            type: "pr",
          });
          expect(
            search.results.some((post: { id: string }) => post.id === id),
          ).toBeTruthy();
          await A.goto(addr);
          const post = '[data-slot="pr-post"]';
          await expect(A.locator(post)).toContainText(
            "Standalone cascade review",
          );
          await A.getByRole("button", {
            name: "Request a review",
            exact: true,
          }).click();
          await A.getByRole("option", { name: /Reader/ }).click();
          await B.goto(origin + "/#/search");
          const searchBox = B.getByPlaceholder(
            "Search threads, channels, people, and projects",
          );
          await searchBox.fill("Standalone cascade");
          await searchBox.press("Enter");
          await B.locator('[data-slot="search-thread-result"]')
            .filter({ hasText: "Standalone cascade review" })
            .locator('[data-slot="search-result-open"]')
            .click();
          await expect(B.locator(post)).toContainText(
            "Standalone cascade review",
          );
          await B.goto("about:blank");
          await B.goto(origin + "/#/home");
          await B.getByRole("complementary")
            .getByRole("button", { name: /Notifications/ })
            .click();
          await B.locator('[data-slot="notifications-menu-item"]')
            .filter({ hasText: "requested your review" })
            .first()
            .click();
          await expect(B.locator(post)).toContainText(
            "Standalone cascade review",
          );
          await B.goto("about:blank");
          await B.goto(origin + "/#/reviews");
          await B.locator('[data-slot="pull-request-row"]')
            .first()
            .getByRole("link")
            .first()
            .click();
          await expect(B.locator(post)).toContainText(
            "Standalone cascade review",
          );
          await B.getByRole("tab", { name: /Summary/ }).click();
          const group = B.locator('[data-slot="summary-group"]').first();
          await expect(group).toBeVisible();
          await expect(group).toContainText("01 / 01");
          expect(
            await group.evaluate((item) => {
              const list = item.closest('[data-slot="reply-list"]');
              if (!list) throw Error("Missing pull request body");
              return (
                item.getBoundingClientRect().left -
                list.getBoundingClientRect().left
              );
            }),
          ).toBe(16);
          await B.getByRole("button", {
            name: "web_input",
            exact: true,
          }).click();
          await expect(B.locator('[data-slot="data-diff"]')).toContainText(
            "Before review",
          );
          await captureSchemaWidths(B, shot, "data-pr-diff");
          const review = async (
            action: "Request changes" | "Approve",
            body: string,
          ) => {
            const input = B.getByRole("textbox", {
              name: "Review",
              exact: true,
            });
            await input.click();
            await B.getByRole("tab", { name: action, exact: true }).click();
            await input.fill(body);
            const result = B.waitForResponse(
              (r) =>
                r.request().method() === "POST" &&
                r.url().endsWith("/thread.create"),
            );
            await B.getByRole("button", {
              name: "Submit review",
              exact: true,
            }).click();
            const response = await result;
            expect(response.ok(), await response.text()).toBe(true);
          };
          await review("Request changes", "Please include the second row.");
          await expect(
            B.getByText("Please include the second row.", { exact: true }),
          ).toBeVisible();
          await expect(preview()).rejects.toThrow("Review required");
          await author.insert("web_input", {
            label: "After review",
            note: null,
          });
          expect((await author.uploadVersion(id, 1)).dataVersion).toBe(2);
          await B.reload();
          await review("Approve", "Both rows are ready.");
          const { pulls } = await preview();
          expect(pulls).toMatchObject([
            { pullId: id, dataOnly: true, expectedDataVersion: 2 },
          ]);
          expect(pulls[0].headSha).toBeUndefined();
          const confirm = { pullId: id, expectedDataVersion: 2 };
          await expect(
            update("completed", {
              confirmMerges: [{ ...confirm, expectedDataVersion: 1 }],
              requestId: randomUUID(),
            }),
          ).rejects.toThrow(/changed/i);
          await B.goto(origin + "/#/project-issues/" + projectId);
          const statusMenu = B.getByRole("menuitem", { name: /Change status/ });
          const checkStatusOnly = async () => {
            await expect(statusMenu).toBeVisible();
            for (const name of [
              /Set priority/,
              /Set due date/,
              /Assign to/,
              /^Rename/,
              /Regenerate title/,
              /Set as current issue/,
              /^Remove issue/,
            ]) {
              await expect(B.getByRole("menuitem", { name })).toHaveCount(0);
            }
          };
          const row = B.locator('[data-slot="issue-row"]').filter({
            hasText: "FLOW-001",
          });
          await row.click({ button: "right" });
          await checkStatusOnly();
          await B.screenshot({ path: shot("issue-row-status-only.png") });
          await B.keyboard.press("Escape");
          await B.goto("about:blank");
          await B.goto(origin + "/#/issue/" + branch);
          await B.getByRole("button", { name: "Thread actions", exact: true })
            .first()
            .click();
          await checkStatusOnly();
          await B.screenshot({ path: shot("issue-thread-status-only.png") });
          await statusMenu.hover();
          await B.getByRole("menuitem", { name: /^Completed/ }).click();
          const dialog = B.getByRole("alertdialog");
          await expect(dialog).toContainText(
            "This applies the data changes of the linked pull request to",
          );
          await captureSchemaWidths(B, shot, "complete-data-issue");
          const finished = B.waitForResponse(
            (r) =>
              r.url().endsWith("/projects.issue.update") &&
              r.request().method() === "POST",
          );
          await dialog
            .getByRole("button", { name: "Merge", exact: true })
            .click();
          const ack = await finished;
          expect(ack.ok(), await ack.text()).toBe(true);
          const request = ack.request().postDataJSON();
          expect(request.confirmMerges).toEqual([confirm]);
          const completed = await invoke(b, "projects.issue.update", request);
          expect(completed.status).toBe("completed");
          expect(
            await db.$client`select version from work_system_internal.data_pull_history where pull_id=${id}`,
          ).toMatchObject([{ version: 2 }]);
          const rows = await invoke(b, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          });
          expect(
            rows.rows.map(
              (row: { values: { label: string } }) => row.values.label,
            ),
          ).toEqual(["Existing", "Before review", "After review"]);
          await B.goto(addr);
          await expect(B.locator(post)).toContainText("Merged");
          await expect(
            B.getByText("Merged by changing the issue status", { exact: true }),
          ).toBeVisible();
          const tab = B.locator(".ws-top .ws-tab")
            .filter({ hasText: /Standalone cascade review|Pull request/i })
            .last()
            .getByRole("button")
            .first();
          await tab.click({ button: "right" });
          await B.getByRole("menuitem", {
            name: "Move to floating tab",
          }).click();
          const floating = B.locator(
            '[data-slot="floating-tab-dialog"]:visible',
          );
          await expect(floating.locator(post)).toContainText("Merged");
          await captureSchemaWidths(B, shot, "data-pr-floating");
          const toolTab = B.getByRole("toolbar", { name: "Floating tabs" })
            .locator(".ws-tab")
            .last()
            .getByRole("button")
            .first();
          await toolTab.click();
          await expect(floating).toBeHidden();
          const src = await toolTab.boundingBox(),
            pane = await B.locator(".ws-pane:visible").first().boundingBox();
          if (!src || !pane) throw Error("Missing floating tab or main pane");
          await B.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
          await B.mouse.down();
          await B.mouse.move(
            pane.x + pane.width * 0.995,
            pane.y + pane.height / 2,
            { steps: 18 },
          );
          await B.mouse.up();
          const drawer = B.locator('[data-slot="drawer-tab"]:visible');
          await expect(drawer.locator(post)).toContainText("Merged");
          await captureSchemaWidths(B, shot, "data-pr-drawer");
          expect(github).toEqual([]);
        } finally {
          await reviewer.close();
          await writer.close();
        }
      },
      { gitAccess: false, readerIsMember: true, liveEvents: true },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
