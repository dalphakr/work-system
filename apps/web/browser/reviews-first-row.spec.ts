import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  issueCommands,
  managementCommands,
  pullCommands,
  reviewDetails,
} from "@work-system/protocol/projects";
import { git } from "../../local/src/projects";
import { openSession } from "./device-data-session";
import { failRead, gate } from "./loading-feedback";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("Reviews opens a classified row without waiting for GitHub setup status", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      a,
      b,
      db,
      origin,
      branch,
      projectId,
      invoke,
      worktree,
      selectedPath,
    }) => {
      const id = randomUUID();
      await git(worktree, "add", "--", selectedPath);
      await git(worktree, "commit", "-m", "Update the selected file");
      await git(worktree, "push", "origin", "flow-001");
      const created = await invoke(a, pullCommands.create.name, {
        id,
        issueId: branch,
        body: "Read this pull request from Reviews",
        draft: false,
      });
      await invoke(a, pullCommands.reviewers.name, {
        pullId: id,
        memberId: b.id,
      });
      await invoke(a, managementCommands.update.name, {
        projectId,
        visibility: "private",
      });
      const input = { section: "toReview", includeHomeReviews: true };
      const initial = await invoke(b, pullCommands.list.name, input);
      expect(initial.pulls).toEqual([
        expect.objectContaining({
          threadId: id,
          viewerGitHubReviewRequested: true,
        }),
      ]);

      for (const legacy of [false, true]) {
        const context = await browser.newContext({
          viewport: { width: 1424, height: 900 },
          colorScheme: "light",
        });
        const statusStarted = gate();
        const releaseStatus = gate();
        let statusRequests = 0;
        try {
          const page = await openSession(context, origin, b.state.headers);
          if (legacy) {
            await page.route(
              `**/api/commands/${pullCommands.list.name}`,
              async (route) => {
                if (route.request().postDataJSON()?.section !== "toReview")
                  return route.fallback();
                const response = await route.fetch();
                const result = pullCommands.list.output.parse(
                  await response.json(),
                );
                for (const pull of result.pulls)
                  delete pull.viewerGitHubReviewRequested;
                await route.fulfill({ response, json: result });
              },
            );
          }
          await page.route(
            `**/api/commands/${githubCommands.status.name}`,
            async (route) => {
              if (++statusRequests !== 1) return route.continue();
              statusStarted.release();
              await releaseStatus.wait;
              await route.fulfill(failRead);
            },
          );
          const otherReads = legacy
            ? [
                [pullCommands.list.name, "toReview"],
                [pullCommands.list.name, "created"],
                [accountCommands.listMembers.name],
                [issueCommands.get.name],
                [reviewDetails.timeline.name],
              ].map(([name, section]) =>
                page.waitForResponse(
                  (res) =>
                    res.ok() &&
                    res.url().endsWith(`/${name}`) &&
                    (section === undefined ||
                      res.request().postDataJSON()?.section === section),
                ),
              )
            : [];
          const start = Date.now();
          await page.goto(`${origin}/#/reviews`, { waitUntil: "commit" });
          const screen = page.locator('[data-slot="reviews-screen"]');
          const row = screen
            .getByRole("region", { name: "Review requested" })
            .locator('[data-slot="issue-link"]');
          if (legacy) {
            await Promise.all([statusStarted.wait, ...otherReads]);
            await expect(
              screen.locator('[data-slot="list-groups"]'),
            ).toBeVisible();
            await expect(row).toHaveCount(0);
            releaseStatus.release();
            await expect(
              screen.getByText("Couldn't load pull requests"),
            ).toBeVisible();
            await screen.getByRole("button", { name: "Try again" }).click();
          }
          await expect(row).toHaveAttribute("href", new RegExp(id));
          await expect(
            screen.getByRole("tab", { name: /To review/ }),
          ).toContainText("1");
          expect(statusRequests).toBe(legacy ? 2 : 0);
          await info.attach(
            legacy ? "legacy-retried.json" : "classified-first-row.json",
            {
              body: JSON.stringify({
                firstSelectableRowMs: Date.now() - start,
                statusRequests,
              }),
              contentType: "application/json",
            },
          );
          if (!legacy) {
            await row.click();
            await expect(page.locator('[data-slot="pr-post"]')).toContainText(
              "Read this pull request from Reviews",
            );
          }
        } finally {
          releaseStatus.release();
          await context.close();
        }
      }

      for (const gesture of [
        "click",
        "command",
        "middle",
        "menu",
        "enter",
      ] as const) {
        const context = await browser.newContext({
          viewport: { width: 1424, height: 900 },
        });
        try {
          const upstream = "https://workspace-upstream.invalid";
          await context.addInitScript((origin) => {
            Object.defineProperty(window, "workSystemWorkspaces", {
              value: { origin },
            });
            // Model the desktop bridge at its document-bubble boundary.
            // Observe a handed-off link without starting an external browser.
            const observe = (event: MouseEvent) => {
              if (event.defaultPrevented) return;
              const anchor =
                event.target instanceof Element
                  ? event.target.closest("a[href]")
                  : null;
              if (
                !(anchor instanceof HTMLAnchorElement) ||
                new URL(anchor.href).origin !== origin
              )
                return;
              event.preventDefault();
              const state = document.documentElement.dataset;
              state.externalReviewLinks = String(
                Number(state.externalReviewLinks ?? 0) + 1,
              );
            };
            document.addEventListener("click", observe);
            document.addEventListener("auxclick", observe);
          }, upstream);
          const page = await openSession(context, origin, b.state.headers);
          await page.goto(`${origin}/#/reviews`);
          const screen = page.locator('[data-slot="reviews-screen"]');
          const row = screen.locator('[data-slot="pull-request-row"]');
          const title = row.locator('[data-slot="issue-link"]');
          await expect(title).toHaveAttribute(
            "href",
            new RegExp(`^${upstream}/.*${id}`),
          );
          const tabs = page.locator(".ws-top [data-tab-item]");
          const initialTabs = await tabs.count();
          const pull = page.locator('.ws-pane:visible [data-slot="pr-post"]');

          if (gesture === "command") {
            // The timestamp opens the same PR as the stretched title link.
            await row
              .locator("a")
              .last()
              .click({ modifiers: ["Meta"] });
          } else if (gesture === "middle") {
            await title.click({ button: "middle" });
          } else if (gesture === "menu") {
            await title.click({ button: "right" });
            await expect(pull).toHaveCount(0);
            await page
              .getByRole("menuitem", { name: /^Open(?:\s*↵)?$/ })
              .click();
          } else if (gesture === "enter") {
            await title.press("Enter");
          } else {
            await title.click();
          }

          expect(
            await page
              .locator("html")
              .getAttribute("data-external-review-links"),
          ).toBeNull();
          expect(context.pages()).toEqual([page]);
          if (gesture === "command" || gesture === "middle") {
            await expect(tabs).toHaveCount(initialTabs + 1);
            await expect(screen).toBeVisible();
            await expect(pull).toHaveCount(0);
            await tabs.last().locator("button").first().click();
          } else {
            await expect(page.locator(".ws-pane:visible")).toHaveCount(2);
          }
          await expect(pull).toHaveCount(1);
          await expect(pull).toContainText(
            "Read this pull request from Reviews",
          );
        } finally {
          await context.close();
        }
      }

      const [{ login }] =
        await db.$client`select login from work_system_internal.project_github_accounts where member_id = ${b.id}`;
      await db.$client`update work_system_internal.project_github_accounts set login = 'older-reviewer-login' where member_id = ${b.id}`;
      expect((await invoke(b, pullCommands.list.name, input)).pulls).toEqual([
        expect.objectContaining({
          threadId: id,
          viewerGitHubReviewRequested: true,
        }),
      ]);
      await db.$client`update work_system_internal.project_github_accounts set login = ${login} where member_id = ${b.id}`;
      await invoke(b, pullCommands.review.name, {
        id: randomUUID(),
        pullId: id,
        headSha: created.headSha,
        verdict: "approve",
        body: "I reviewed these changes.",
      });
      expect((await invoke(b, pullCommands.list.name, input)).pulls).toEqual([
        expect.objectContaining({
          threadId: id,
          viewerGitHubReviewRequested: false,
        }),
      ]);
      await invoke(a, managementCommands.changeMember.name, {
        projectId,
        userId: b.id,
        role: null,
      });
      expect((await invoke(b, pullCommands.list.name, input)).pulls).toEqual(
        [],
      );
    },
    { seedDeviceRows: false },
  );
});
