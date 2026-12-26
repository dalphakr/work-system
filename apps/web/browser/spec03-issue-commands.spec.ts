import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { git } from "../../local/src/projects.ts";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";
import { chooseOpenPlacement } from "./open-placement-menu";

async function dismiss(page: Page) {
  await page.keyboard.press("Escape");
}

test("03 D-28: Issue list loads the next 50 and shortcuts follow the focused Issue or Diff", async ({
  browser,
}, info) => {
  test.setTimeout(90_000);
  await withMixedFixture(
    async ({
      db,
      a,
      b,
      origin,
      author,
      branch,
      projectId,
      invoke,
      worktree,
      selectedPath,
      excludedPath,
    }) => {
      const source = await invoke(a, "thread.get", { threadId: branch });
      const channelId = source.thread.channelId;
      const starter = await invoke(a, "thread.create", {
        channelId,
        body: "A discussion to turn into an Issue",
      });
      await db.$client.begin(async (tx) => {
        await tx`insert into work_system_internal.threads
          (id, channel_id, root_id, path, body, author_id, is_private, published_at)
          select 'paging-' || seq, ${channelId}, 'paging-' || seq,
            array[]::text[], 'Keyboard issue ' || seq, ${a.id}, false,
            now() - interval '1 day' + seq * interval '1 millisecond'
          from generate_series(2, 53) as seq`;
        await tx`insert into work_system_internal.project_issues
          (thread_id, project_id, number, title, status, assignee_id)
          select 'paging-' || seq, ${projectId}, seq, 'Keyboard issue ' || seq,
            'todo', ${a.id}
          from generate_series(2, 53) as seq`;
        await tx`update work_system_internal.projects set last_issue_number=53 where id=${projectId}`;
      });

      const writer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
        colorScheme: "light",
      });
      const reviewer = await browser.newContext({
        viewport: { width: 1424, height: 900 },
        colorScheme: "light",
      });
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(reviewer, origin, b.state.headers);
        const issuesUrl = `${origin}/#/project-issues/${projectId}`;
        await A.goto(issuesUrl);
        const rows = A.locator('[data-slot="issue-row"]');
        const rowTitle = (title: string) =>
          rows.filter({ hasText: title }).locator('[data-slot="issue-link"]');
        await expect(rows).toHaveCount(51);
        await expect(A.getByRole("tab", { name: /Open.*53/ })).toBeVisible();
        await expect(
          rowTitle("Keyboard issue 2").filter({
            hasText: /^Keyboard issue 2$/,
          }),
        ).toHaveCount(0);
        await invoke(b, "projects.issue.update", {
          threadId: "paging-2",
          dueDate: "2027-01-02",
        });
        await expect(
          rowTitle("Keyboard issue 2").filter({
            hasText: /^Keyboard issue 2$/,
          }),
        ).toBeVisible();
        await A.getByRole("button", { name: "Load more issues" }).click();
        await expect(rows).toHaveCount(53);
        const distinctIds = await rows
          .locator('[data-slot="issue-id"]')
          .allTextContents();
        expect(new Set(distinctIds).size).toBe(53);
        await A.screenshot({ path: info.outputPath("issue-pages-1424.png") });

        const title = rowTitle("Keyboard issue 53");
        await title.press("ArrowDown");
        await expect(rowTitle("Keyboard issue 52")).toBeFocused();
        await title.press("p");
        await expect(
          A.getByRole("menuitem", { name: "High", exact: true }),
        ).toBeVisible();
        await dismiss(A);
        await title.press("Shift+s");
        await expect(
          A.getByRole("menuitem", { name: "Backlog", exact: true }),
        ).toBeVisible();
        await dismiss(A);
        await title.press("Shift+a");
        const memberSearch = A.getByPlaceholder("Search members");
        await expect(memberSearch).toBeVisible();
        await memberSearch.press("c");
        await memberSearch.press("d");
        await expect(memberSearch).toHaveValue("cd");
        await expect(A.locator('[data-slot="calendar"]')).toHaveCount(0);
        await dismiss(A);
        await title.press("d");
        await expect(A.locator('[data-slot="calendar"]')).toBeVisible();
        await dismiss(A);
        await title.press("c");
        await expect(
          A.getByRole("dialog", { name: /Switch to/ }),
        ).toBeVisible();
        await A.getByRole("button", { name: "Cancel", exact: true }).click();

        const home = A.getByRole("navigation", { name: "Home" });
        await home
          .getByRole("button", { name: "My issues", exact: true })
          .click();
        await expect(title).toBeVisible();
        await title.press("Shift+a");
        await expect(memberSearch).toBeVisible();
        await dismiss(A);
        await home.getByRole("button", { name: "Issues", exact: true }).click();

        await title.click({ button: "right" });
        await chooseOpenPlacement(A, "Drawer");
        const drawer = A.locator('[data-slot="drawer-tab"]');
        await expect(drawer).toBeVisible();
        const issueItem = drawer
          .locator('[data-slot="issue-item"] [data-slot="issue-link"]')
          .first();
        await issueItem.press("d");
        await expect(A.locator('[data-slot="calendar"]')).toBeVisible();
        await A.screenshot({ path: info.outputPath("issue-drawer-due.png") });
        await dismiss(A);

        await home.getByRole("button", { name: /^General\b/ }).click();
        const threadRow = A.locator(`[data-thread-row-focus="${starter.id}"]`);
        await expect(threadRow).toBeVisible();
        await threadRow.press("i");
        await expect
          .poll(async () => {
            try {
              return (
                await invoke(a, "projects.issue.get", { threadId: starter.id })
              ).threadId;
            } catch {
              return undefined;
            }
          })
          .toBe(starter.id);
        await threadRow.press("a");
        await expect
          .poll(
            async () =>
              (await invoke(a, "thread.get", { threadId: starter.id })).thread
                .savedState,
          )
          .toBe("saved");
        await threadRow.press("s");
        await expect(A.getByRole("dialog", { name: /Share/ })).toBeVisible();
        await dismiss(A);

        await A.getByRole("navigation", { name: "Home" })
          .getByRole("button", { name: "Issues", exact: true })
          .click();
        await title.click({ button: "right" });
        await chooseOpenPlacement(A, "Floating tab");
        const floating = A.locator('[data-slot="floating-tab-dialog"]');
        await expect(floating).toBeVisible();
        await floating
          .locator('[data-slot="issue-item"] [data-slot="issue-link"]')
          .first()
          .press("p");
        await expect(
          A.getByRole("menuitem", { name: "High", exact: true }),
        ).toBeVisible();
        await A.screenshot({
          path: info.outputPath("issue-floating-priority.png"),
          animations: "disabled",
        });
        await dismiss(A);

        await git(
          worktree,
          "stash",
          "push",
          "-m",
          "Preserve the fixture files",
        );
        await A.goto(`${origin}/#/thread/${branch}`);
        await A.reload();
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByText("No changes to include", { exact: true }),
        ).toBeVisible();
        await expect(
          A.getByRole("button", { name: "Send", exact: true }),
        ).toBeDisabled();
        await A.screenshot({ path: info.outputPath("empty-pull-1424.png") });
        await git(worktree, "stash", "pop");

        await git(worktree, "add", "--", selectedPath, excludedPath);
        await git(
          worktree,
          "commit",
          "-m",
          "Keep earlier commits in the pull request",
        );
        await git(worktree, "push", "origin", "flow-001");
        const pullId = randomUUID();
        await invoke(a, "projects.pull.create", {
          id: pullId,
          issueId: branch,
          body: "Review two files from the earlier commit",
          draft: false,
        });
        await B.goto(`${origin}/#/pull-request/${pullId}`);
        await B.getByRole("tab", { name: /Diff/ }).click();
        const files = B.locator("[data-review-diff-file]");
        await expect(files).toHaveCount(2);
        await files
          .first()
          .getByRole("button", { name: /^(Collapse|Expand) / })
          .press("j");
        await expect(files.last()).toBeFocused();
        await B.keyboard.press("k");
        await expect(files.first()).toBeFocused();
        const line = B.locator("[data-review-diff-patch]")
          .first()
          .locator('[data-line][data-line-type="change-addition"]')
          .first();
        await line.click();
        await expect(line).toHaveAttribute("data-selected-line", "single");
        await expect(
          B.locator("[data-review-diff-patch]").first(),
        ).toBeFocused();
        const inline = B.getByRole("textbox", { name: /^Inline comment on / });
        await expect(inline).toHaveCount(0);
        await B.keyboard.press("c");
        await expect(inline).toBeFocused();
        await B.keyboard.type("jkc");
        await expect(inline).toHaveValue("jkc");
        await B.keyboard.press("Control+Enter");
        await expect(
          files.first().getByText("jkc", { exact: true }),
        ).toBeVisible();
        await expect(
          B.getByRole("region", { name: "Inline comments" }).getByText("jkc", {
            exact: true,
          }),
        ).toBeVisible();
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 900 });
          if (width < 1024)
            await expect(
              B.getByRole("button", { name: "Expand sidebar" }),
            ).toBeVisible();
          await expect(files.first()).toBeVisible();
          const sections = B.getByRole("tablist", {
            name: "Pull request sections",
          });
          for (const name of [
            "Comments & Activities",
            "Summary",
            "Diff",
            "Shares",
            "Files",
          ]) {
            const tab = sections.getByRole("tab", { name: new RegExp(name) });
            await expect(tab).toBeEnabled();
            await expect(tab).toBeInViewport({ ratio: 1 });
            const hasSpace = await tab.evaluate(
              (node) => node.scrollWidth <= node.clientWidth,
            );
            expect(hasSpace, `${name} at ${width}px`).toBe(true);
          }
          await expect(
            sections.getByRole("tab", { selected: true }),
          ).toContainText("Diff");
          await B.screenshot({ path: info.outputPath(`diff-${width}.png`) });
        }

        await invoke(a, "projects.archive", { projectId, archived: true });
        await B.goto(issuesUrl);
        const readOnlyIssue = B.getByRole("button", {
          name: "Keyboard issue 53",
          exact: true,
        });
        await expect(readOnlyIssue).toBeVisible();
        for (const key of ["p", "d", "Shift+s", "Shift+a"])
          await readOnlyIssue.press(key);
        await expect(readOnlyIssue).toBeFocused();
        await expect(
          B.getByRole("menuitem", { name: /High|Backlog/ }),
        ).toHaveCount(0);
        await expect(B.getByPlaceholder("Search members")).toHaveCount(0);
        await expect(B.locator('[data-slot="calendar"]')).toHaveCount(0);
      } finally {
        await writer.close();
        await reviewer.close();
      }
    },
    { liveEvents: true, seedDeviceRows: false },
  );
});
