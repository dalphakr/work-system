import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  test as baseTest,
  expect,
  type Page,
  type TestInfo,
} from "@playwright/test";
import {
  issueCommands,
  managementCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { test as homeTest } from "./home-project-fixture";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SPEC03_SHOT_DIR;
  const path = dir ? join(dir, name) : info.outputPath(name);
  if (dir) await mkdir(dir, { recursive: true });
  await page.screenshot({ path, animations: "disabled" });
}

homeTest(
  "Spec 03 Issues: empty state, calendar due date, My issues Assign to, Private Issue & Light layouts",
  async ({ page, workspaceURL, project }, info) => {
    homeTest.setTimeout(120_000);
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(workspaceURL);

    const home = page.getByRole("navigation", { name: "Home", exact: true });
    const group = home
      .locator('[data-slot="sidebar-items"]')
      .filter({ has: page.getByText("Project flow", { exact: true }) });
    await group.getByRole("button", { name: "Issues", exact: true }).click();
    await expect(
      page.getByText("No issues yet", { exact: true }),
    ).toBeVisible();
    await shot(page, info, "01-project-issues-empty-1424-light.png");

    async function createIssue(data: Record<string, unknown>) {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/${issueCommands.create.name}`,
        { data },
      );
      expect(response.status(), issueCommands.create.name).toBe(200);
      return issueCommands.create.output.parse(await response.json());
    }

    const longTitle =
      "Investigate multi-repository branch switch and merge cleanup behavior across very long issue titles that should truncate cleanly in narrow viewports";
    const created = await createIssue({
      channelId: project.channelId,
      body: "Reproduce and fix branch switch edge cases.",
      title: longTitle,
      priority: "high",
    });
    const priv = await createIssue({
      channelId: project.channelId,
      visibility: "private",
      body: "Private scratch issue without any pull request.",
      title: "Private scratch issue",
    });

    // Project issues list at 1424 Light
    await page.reload();
    await group.getByRole("button", { name: "Issues", exact: true }).click();
    const issueRow = page.getByText(longTitle, { exact: true }).first();
    await expect(issueRow).toBeVisible();
    await shot(page, info, "02-project-issues-1424-light.png");

    // IS-09: Right-click row -> Set due date opens Calendar popover, selects date, then clears it
    await issueRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Set due date" }).click();
    const calendar = page.locator('[data-slot="calendar"]');
    await expect(calendar).toBeVisible();
    await shot(page, info, "03-issue-due-calendar-1424-light.png");
    await calendar
      .locator("button:not([disabled])")
      .filter({ hasText: /^15$/ })
      .first()
      .click();
    await expect(calendar).toBeHidden();
    const dueBadge = page.getByRole("button", { name: /15/ }).first();
    await expect(dueBadge).toBeVisible();
    await dueBadge.click();
    await page
      .getByRole("button", { name: "Clear due date", exact: true })
      .click();
    await expect(page.locator('[data-slot="calendar"]')).toBeHidden();

    // Open Issue detail -> Floating tab screenshot (Light)
    await issueRow.click();
    await expect(
      page.getByText("Reproduce and fix branch switch edge cases.").first(),
    ).toBeVisible();
    const activeTab = page.locator(".ws-top [data-slot=tab]").last();
    await activeTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await expect(floating).toBeVisible();
    await shot(page, info, "04-issue-floating-light.png");
    await floating.getByRole("button", { name: "Close", exact: true }).click();

    // Open Private Issue and verify IS-15.2 / IS-17
    await page.goto(`${workspaceURL}/#/thread/${priv.threadId}`);
    await expect(
      page.getByText("Private scratch issue without any pull request.").first(),
    ).toBeVisible();
    await shot(page, info, "05-private-issue-1424-light.png");

    // Verify My issues right-click Assign to… (IS-19)
    await home.getByRole("button", { name: "My issues", exact: true }).click();
    const myIssuesRow = page.getByText(longTitle, { exact: true }).first();
    await expect(myIssuesRow).toBeVisible();
    await myIssuesRow.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: /Assign to/i }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // 710 and 480 widths on Issue detail (Light)
    await page.goto(`${workspaceURL}/#/thread/${created.threadId}`);
    await expect(
      page.getByText("Reproduce and fix branch switch edge cases.").first(),
    ).toBeVisible();
    await page.setViewportSize({ width: 710, height: 900 });
    await shot(page, info, "06-issue-detail-710-light.png");
    await page.setViewportSize({ width: 480, height: 900 });
    await shot(page, info, "07-issue-detail-480-light.png");

    // Drawer on 1424 width (open issue thread in drawer from #general channel)
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`${workspaceURL}/#/channel/${project.channelId}`);
    const threadLink = page
      .getByRole("link", { name: "Open thread details", exact: true })
      .first();
    await expect(threadLink).toBeVisible();
    await threadLink.click({ button: "right" });
    await chooseOpenPlacement(page, "Drawer");
    await expect(page.locator('[data-slot="drawer-tab"]')).toBeVisible();
    await shot(page, info, "08-issue-drawer-light.png");

    // #2161 item 6: Workspace channel disables Issue tab with tooltip reason
    await home
      .getByRole("button", { name: "general", exact: true })
      .first()
      .click();
    const wsEditor = page.locator('[contenteditable="true"]').first();
    await expect(wsEditor).toBeVisible();
    await wsEditor.click();
    const issueTab = page.getByRole("tab", { name: "Issue", exact: true });
    await expect(issueTab).toBeVisible();
    await expect(issueTab).toBeDisabled();
    await expect(issueTab).toHaveAttribute(
      "aria-description",
      "Issues can only be created in project channels",
    );

    // #2161 item 7: Archived project issue-row-menu uses canEdit={false}
    const archiveRes = await page.request.post(
      `${workspaceURL}/api/commands/${managementCommands.archive.name}`,
      { data: { projectId: project.id, archived: true } },
    );
    expect(archiveRes.status(), managementCommands.archive.name).toBe(200);
    await page.goto(`${workspaceURL}/#/project-issues/${project.id}`);
    const archivedRow = page.getByText(longTitle, { exact: true }).first();
    await expect(archivedRow).toBeVisible();
    await archivedRow.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Copy issue ID", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /Change status/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("menuitem", { name: /Set due date/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("menuitem", { name: "Rename issue", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  },
);

baseTest(
  "Spec 03 PR thread: reactions, Share/Edit menu, review composer placeholders, Diff & Light layouts",
  async ({ browser }, info) => {
    baseTest.setTimeout(150_000);
    await withMixedFixture(
      async ({
        a,
        b,
        invoke,
        origin,
        author,
        branch,
        worktree,
        selectedPath,
        excludedPath,
      }) => {
        const issueBranch = "flow-001";
        await git(worktree, "restore", "--", excludedPath);
        // Add 21 extra files so total changed files = 22 (> 20) to verify PT-04 Show all {n} files.
        const extraFiles: string[] = [];
        for (let i = 1; i <= 21; i += 1) {
          const name = `batch-${String(i).padStart(2, "0")}.txt`;
          await writeFile(join(worktree, name), `Spec 03 file ${i}\n`);
          extraFiles.push(name);
        }
        await git(worktree, "add", "--", selectedPath, ...extraFiles);
        await git(
          worktree,
          "commit",
          "-m",
          "Update release notes for spec 03 review",
        );
        await git(worktree, "push", "origin", issueBranch);
        const pullId = randomUUID();
        await invoke(a, pullCommands.create.name, {
          id: pullId,
          issueId: branch,
          body: "Review PR post actions, review composer copy, and diff links.",
          draft: false,
        });

        const reviewerCtx = await browser.newContext({
          viewport: { width: 1424, height: 900 },
        });
        const authorCtx = await browser.newContext({
          viewport: { width: 1424, height: 900 },
        });
        try {
          const A = await openSession(
            authorCtx,
            origin,
            a.state.headers,
            author.discovery,
          );
          const B = await openSession(reviewerCtx, origin, b.state.headers);

          // Author opens PR thread: check PRPost reactions & ... menu Share/Edit (PT-01 / PR-12)
          await A.goto(`${origin}/#/pull-request/${pullId}`);
          const prPost = A.locator('[data-slot="pr-post"]').first();
          await expect(
            prPost.getByText(
              "Review PR post actions, review composer copy, and diff links.",
            ),
          ).toBeVisible();
          await expect(
            prPost.getByRole("button", { name: "Add reaction" }),
          ).toBeVisible();

          // PT-04: Changed files collapses past 20 rows with "Show all {n} files"
          const changedList = prPost.locator(
            '[data-slot="changed-files"] [data-slot="changed-file"]',
          );
          await expect(changedList).toHaveCount(20);
          const showAllBtn = prPost.getByRole("button", {
            name: "Show all 22 files",
            exact: true,
          });
          await expect(showAllBtn).toBeVisible();
          await showAllBtn.click();
          await expect(changedList).toHaveCount(22);
          await expect(showAllBtn).toHaveCount(0);

          await A.getByRole("button", {
            name: "Pull request menu",
            exact: true,
          })
            .first()
            .click();
          await expect(
            A.getByRole("menuitem", { name: "Share", exact: true }),
          ).toBeVisible();
          await expect(
            A.getByRole("menuitem", { name: "Edit", exact: true }),
          ).toBeVisible();
          await A.keyboard.press("Escape");

          // Open Diff tab and verify file diff renders (PT-07)
          await A.getByRole("tab", { name: /Diff/i }).click();
          await expect(
            A.locator('[data-slot="diff-file"]').first(),
          ).toBeVisible();
          await shot(A, info, "09-pr-detail-1424-light.png");

          // The narrow sidebar leaves the full Tab Area available.
          await A.setViewportSize({ width: 710, height: 900 });
          await shot(A, info, "10-pr-detail-710-light.png");
          await A.setViewportSize({ width: 480, height: 900 });
          await shot(A, info, "11-pr-detail-480-light.png");

          // Reviewer opens PR thread: check review composer placeholders (Spec 1164)
          await B.goto(`${origin}/#/pull-request/${pullId}`);
          const composer = B.getByRole("textbox", { name: "Review" });
          await expect(composer).toBeVisible();
          await composer.click();
          await B.getByRole("tab", { name: "Approve", exact: true }).click();
          await expect(
            B.locator('[data-placeholder="Add an optional comment"]'),
          ).toBeVisible();
          await B.getByRole("tab", {
            name: "Request changes",
            exact: true,
          }).click();
          await expect(
            B.locator(
              '[data-placeholder="Describe the changes you\'re requesting"]',
            ),
          ).toBeVisible();
          await expect(
            B.getByRole("button", { name: "Submit review", exact: true }),
          ).toBeVisible();
          await shot(B, info, "12-pr-review-composer-1424-light.png");
        } finally {
          await authorCtx.close();
          await reviewerCtx.close();
        }
      },
    );
  },
);
