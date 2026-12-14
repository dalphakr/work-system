import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";
import { chooseOpenPlacement } from "./open-placement-menu";

const shotsDir = process.env.WORK_SYSTEM_SPEC05_FOLLOWUP_SHOTS;

async function capturePage(page: Page, name: string) {
  if (!shotsDir) return;
  await mkdir(shotsDir, { recursive: true });
  await page.screenshot({
    path: join(shotsDir, name),
    animations: "disabled",
  });
}

test("Spec 05 follow-ups (1-6): NS-02 DM level, UR-01/UR-04 same-ms cursor, UR-11 file reads, pr_activity scroll, SR-07 row_anchor & location links, and F/A/C shortcuts", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  test.setTimeout(180_000);
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
    colorScheme: "light",
  });
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const ownerSession = await invoke(owner.request, account.getSession, {});
    const peerSession = await invoke(peer.request, account.getSession, {});
    const workspaceId = ownerSession.workspace.id;

    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    const capture = (page: Page, name: string) => capturePage(page, name);

    // ------------------------------------------------------------------
    // 1) NS-02: DM create / mute / unmute stores notification_level = "all"
    // ------------------------------------------------------------------
    await test.step("NS-02: DM default & unmute notification_level is 'all' across two browser sessions", async () => {
      const dm = await invoke(owner.request, c.openDirect, {
        memberId: peerSession.member.id,
      });
      expect(dm.notificationLevel).toBe("all");
      await invoke(owner.request, c.createThread, {
        channelId: dm.id,
        body: "Hello peer over DM",
      });

      await peerPage.goto(`/#/channel/${dm.id}`);
      await expect(peerPage.getByText("Hello peer over DM")).toBeVisible();
      const dmNotifBtn = peerPage
        .getByRole("main")
        .getByRole("button", { name: "Notifications" });
      await expect(dmNotifBtn).toBeVisible();
      await dmNotifBtn.click();
      await peerPage
        .getByRole("menuitem", { name: "Mute", exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getChannel, { channelId: dm.id }))
              .notificationLevel,
        )
        .toBe("muted");
      await dmNotifBtn.click();
      await peerPage
        .getByRole("menuitem", { name: "Unmute", exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getChannel, { channelId: dm.id }))
              .notificationLevel,
        )
        .toBe("all");
      const [dmRow] = await db`
        select notification_level from work_system_internal.channel_members
        where channel_id = ${dm.id} and user_id = ${peerSession.member.id}
      `;
      expect(dmRow?.notification_level).toBe("all");
    });

    // ------------------------------------------------------------------
    // 2) UR-01 & UR-04: same-millisecond posts & Mark as unread boundary
    // ------------------------------------------------------------------
    const updates = await invoke(owner.request, c.createChannel, {
      name: "Updates",
    });
    await invoke(peer.request, c.joinChannel, { channelId: updates.id });
    const postA = await invoke(owner.request, c.createThread, {
      id: "00000000-0000-4000-8000-000000000101",
      channelId: updates.id,
      body: "Same millisecond post Alpha",
    });
    const postB = await invoke(owner.request, c.createThread, {
      id: "00000000-0000-4000-8000-000000000102",
      channelId: updates.id,
      body: "Same millisecond post Beta",
    });
    const sameMs = new Date(Date.now() + 2000).toISOString();
    await db`
      update work_system_internal.threads
      set created_at = ${sameMs}::timestamptz, published_at = ${sameMs}::timestamptz
      where id in (${postA.id}, ${postB.id})
    `;

    await test.step("UR-01 & UR-04: same-ms New divider and Mark as unread in two browser sessions", async () => {
      await invoke(peer.request, c.markRead, {
        channelId: updates.id,
        threadId: postA.id,
      });
      const beforeOpen = await invoke(peer.request, c.getChannel, {
        channelId: updates.id,
      });
      expect(beforeOpen.unreadCount).toBe(1);
      expect(beforeOpen.lastReadId).toBe(postA.id);

      await ownerPage.goto(`/#/channel/${updates.id}`);
      await expect(
        ownerPage.getByText("Same millisecond post Beta"),
      ).toBeVisible();

      await peerPage.goto(`/#/channel/${updates.id}`);
      await expect(
        peerPage.getByText("Same millisecond post Beta"),
      ).toBeVisible();
      // New divider sits above postB while postA is already read.
      await expect(peerPage.getByText("New", { exact: true })).toBeVisible();
      await expect
        .poll(
          async () =>
            (
              await invoke(peer.request, c.getChannel, {
                channelId: updates.id,
              })
            ).unreadCount,
        )
        .toBe(0);

      // Right-click postB -> Mark as unread: only postB becomes unread and auto-read pauses.
      const rowB = peerPage
        .locator(`[data-thread-row-focus="${postB.id}"]`)
        .first();
      await rowB.click({ button: "right" });
      await peerPage.getByRole("menuitem", { name: /^Mark as unread/ }).click();
      await expect
        .poll(
          async () => {
            const view = await invoke(peer.request, c.getChannel, {
              channelId: updates.id,
            });
            return {
              unreadCount: view.unreadCount,
              lastReadId: view.lastReadId,
              lastReadExclusive: view.lastReadExclusive,
            };
          },
          { timeout: 5000 },
        )
        .toEqual({
          unreadCount: 1,
          lastReadId: postB.id,
          lastReadExclusive: true,
        });
    });

    // ------------------------------------------------------------------
    // 3) UR-11 & 8.14 + 5) SR-07 file location link + table row_anchor / row_deleted
    // ------------------------------------------------------------------
    const projectId = randomUUID();
    await db`
      insert into work_system_internal.projects
        (id, workspace_id, name, identifier, repository, repository_id, default_branch, visibility)
      values
        (${projectId}, ${workspaceId}, 'Public Docs', 'PUB', 'org/pub-docs', 'repo-pub-docs', 'main', 'public')
    `;
    await db`
      insert into work_system_internal.project_members (project_id, user_id, role)
      values (${projectId}, ${ownerSession.member.id}, 'owner')
    `;
    await db`
      insert into work_system_internal.project_repository_grants (project_id, member_id, login, state)
      values (${projectId}, ${ownerSession.member.id}, 'owner', 'granted')
    `;

    const file = { projectId, path: "guides/deleted-spec.md" };
    const ensuredFile = await invoke(
      owner.request,
      fileCommentCommands.ensure,
      file,
    );
    const fileComment = await invoke(owner.request, c.createThread, {
      channelId: ensuredFile.channelId,
      file,
      body: `FileLocationNeedle for [@${peerSession.member.name}](member://${peerSession.member.id})`,
    });

    await db`create table public.followup_orders (id integer primary key, note text)`;
    await db`insert into public.followup_orders (id, note) values (42, 'Priority shipment')`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspaceId,
    });
    await installRowReadGuard(db);
    const rowAnchor = {
      columns: [{ name: "id", type: "int4" }],
      values: ["42"],
    };
    await invoke(owner.request, c.createThread, {
      data_channel: {
        rdb: workspaceId,
        schema: "public",
        table: "followup_orders",
      },
      row_anchor: rowAnchor,
      body: `RowAnchorSearchNeedle for [@${peerSession.member.name}](member://${peerSession.member.id})`,
    });

    await test.step("UR-11 & SR-07 (8.14): non-member opens file comment location from Search and reads without channel_members row", async () => {
      await peerPage.goto("/#/search");
      const searchBox = peerPage.getByPlaceholder(
        "Search threads, channels, people, and projects",
      );
      await searchBox.fill("FileLocationNeedle");
      await searchBox.press("Enter");
      const locBtn = peerPage.getByRole("button", {
        name: "Public Docs > guides/deleted-spec.md",
        exact: true,
      });
      await expect(locBtn).toBeVisible();
      await locBtn.click();

      // Opens fileComments screen and marks the comment read for the non-member reader.
      await expect(peerPage.getByText("FileLocationNeedle")).toBeVisible();
      await expect(
        peerPage
          .locator(`[data-conversation-channel="${ensuredFile.channelId}"]`)
          .getByText("New", { exact: true }),
      ).toBeVisible();
      await expect
        .poll(async () => {
          const notes = await invoke(peer.request, c.notifications, {
            filter: "unread",
          });
          return notes.some((n) => n.thread.id === fileComment.id);
        })
        .toBe(false);
      const memberRows = await db`
        select * from work_system_internal.channel_members
        where channel_id = ${ensuredFile.channelId}
      `;
      expect(memberRows.length).toBe(0);
      const readRows = await db`
        select last_read_id from work_system_internal.channel_reads
        where channel_id = ${ensuredFile.channelId} and user_id = ${peerSession.member.id}
      `;
      expect(readRows.length).toBe(1);
      expect(readRows[0]?.last_read_id).toBe(fileComment.id);
    });

    await test.step("SR-07 (8.17): Search shows row_anchor, opens data comments & table row, and shows Row deleted after deletion", async () => {
      await peerPage.goto("/#/search");
      const searchBox = peerPage.getByPlaceholder(
        "Search threads, channels, people, and projects",
      );
      await searchBox.fill("RowAnchorSearchNeedle");
      await searchBox.press("Enter");
      const rowAnchorBtn = peerPage.getByRole("button", {
        name: /followup_orders · 42/,
      });
      await expect(rowAnchorBtn).toBeVisible();
      await capture(peerPage, "01-search-row-anchor-1424-light.png");

      // Location button opens table comments pane.
      const tableLocBtn = peerPage
        .locator('button:not([data-slot="search-result-open"])')
        .filter({ hasText: /public > followup_orders/ });
      await expect(tableLocBtn).toBeVisible();
      await tableLocBtn.click();
      await expect(
        peerPage
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: "RowAnchorSearchNeedle" })
          .first(),
      ).toBeVisible();

      // Back to Search, click followup_orders · 42 anchor -> opens table view with row 42.
      await peerPage.goto("/#/search");
      await searchBox.fill("RowAnchorSearchNeedle");
      await searchBox.press("Enter");
      await peerPage
        .getByRole("button", { name: /followup_orders · 42/ })
        .click();
      await expect(
        peerPage.getByText("Priority shipment").first(),
      ).toBeVisible();

      // Delete row 42 and verify Search shows Row deleted.
      await db`delete from public.followup_orders where id = 42`;
      await peerPage.goto("/#/search");
      await searchBox.fill("RowAnchorSearchNeedle");
      await searchBox.press("Enter");
      await expect(
        peerPage.getByText("Row deleted", { exact: true }).first(),
      ).toBeVisible();
      await capture(peerPage, "02-search-row-deleted-1424-light.png");
    });

    // ------------------------------------------------------------------
    // 4) pr_activity notification click scrolls & highlights PR activity row
    // ------------------------------------------------------------------
    await test.step("pr_activity notification opens PR Comments & Activities tab and scrolls/highlights target activity row", async () => {
      await db`
        insert into work_system_internal.project_members (project_id, user_id, role)
        values (${projectId}, ${peerSession.member.id}, 'member')
        on conflict do nothing
      `;
      await db`
        insert into work_system_internal.project_repository_grants (project_id, member_id, login, state)
        values (${projectId}, ${peerSession.member.id}, 'peer', 'granted')
        on conflict do nothing
      `;
      const projChan = await invoke(owner.request, c.createChannel, {
        name: "engineering",
        projectId,
      });
      await invoke(peer.request, c.joinChannel, { channelId: projChan.id });
      const issueThreadId = randomUUID();
      const prThreadId = randomUUID();
      const nowIso = new Date().toISOString();
      await db`
        insert into work_system_internal.threads
          (id, channel_id, root_id, path, author_id, type, body, is_private, created_at, published_at)
        values
          (${issueThreadId}, ${projChan.id}, ${issueThreadId}, ARRAY[]::text[], ${ownerSession.member.id}, 'thread', 'Issue for PR activity scroll', false, ${nowIso}::timestamptz, ${nowIso}::timestamptz),
          (${prThreadId}, ${projChan.id}, ${issueThreadId}, ARRAY[${issueThreadId}]::text[], ${ownerSession.member.id}, 'pr', 'PR body for activity scroll', false, ${nowIso}::timestamptz, ${nowIso}::timestamptz)
      `;
      await db`
        insert into work_system_internal.project_issues
          (thread_id, project_id, number, title, status, priority, assignee_id)
        values
          (${issueThreadId}, ${projectId}, 1, 'Scroll target issue', 'need_review', 'medium', ${ownerSession.member.id})
      `;
      await db`
        insert into work_system_internal.project_pull_requests
          (thread_id, issue_id, project_id, number, author_id, node_id, title, url, state, head_sha, head_branch, base_branch, mergeability, additions, deletions, changed_files)
        values
          (${prThreadId}, ${issueThreadId}, ${projectId}, 12, ${ownerSession.member.id}, 'PR_node_12', 'Scroll target PR', 'https://github.com/org/pub-docs/pull/12', 'open', 'aaaa1111bbbb2222cccc3333dddd4444eeee5555', 'feat/scroll', 'main', 'mergeable', 5, 1, 1)
      `;
      // Seed several activities so target activity is distinct in the timeline.
      const baseTime = Date.now() - 60_000;
      for (let i = 0; i < 6; i++) {
        await db`
          insert into work_system_internal.project_pull_activities
            (id, pull_id, kind, actor_id, details, head_sha, created_at)
          values
            (${`act-earlier-${i}`}, ${prThreadId}, 'commit', ${ownerSession.member.id}, ${JSON.stringify({ commitMessage: `chore: earlier commit ${i}` })}::jsonb, ${`0000000${i}`}, ${new Date(baseTime + i * 1000).toISOString()}::timestamptz)
        `;
      }
      const targetActivityId = "act-scroll-target";
      await db`
        insert into work_system_internal.project_pull_activities
          (id, pull_id, kind, actor_id, details, head_sha, created_at)
        values
          (${targetActivityId}, ${prThreadId}, 'ready', ${ownerSession.member.id}, '{}'::jsonb, 'aaaa1111bbbb2222cccc3333dddd4444eeee5555', ${new Date(baseTime + 10_000).toISOString()}::timestamptz)
      `;
      await db`
        insert into work_system_internal.conversation_notifications
          (id, user_id, actor_id, thread_id, type, event_data, detail, read)
        values
          (${randomUUID()}, ${peerSession.member.id}, ${ownerSession.member.id}, ${prThreadId}, 'pr_activity', ${JSON.stringify({ type: "pr_activity", activity: "ready_for_review", activityId: targetActivityId })}::jsonb, '', false)
      `;

      await peerPage.goto(`/#/channel/${updates.id}`);
      const notifBtn = peerPage
        .getByRole("complementary")
        .getByRole("button", { name: /Notifications/ });
      await notifBtn.click();
      const prNotice = peerPage
        .locator('[data-slot="notifications-menu-item"]')
        .filter({ hasText: /ready for review|Scroll target PR/i })
        .first();
      await expect(prNotice).toBeVisible();
      let releaseChannel = () => {};
      const channelGate = new Promise<void>((resolve) => {
        releaseChannel = resolve;
      });
      const channelRequest = "**/api/commands/channel.get";
      await peerPage.route(channelRequest, async (route) => {
        if (route.request().postDataJSON()?.channelId === projChan.id)
          await channelGate;
        await route.continue();
      });
      const activityRow = peerPage.locator(
        `[data-activity-id="${targetActivityId}"]`,
      );
      const composer = peerPage
        .locator('[data-slot="thread-screen"]')
        .filter({ has: activityRow })
        .locator(".ProseMirror");
      try {
        await prNotice.click();
        await expect(activityRow).toBeAttached();
        await expect(composer).toHaveCount(0);
      } finally {
        releaseChannel();
      }
      await expect(composer).toBeVisible();
      await peerPage.unroute(channelRequest);
      await expect(activityRow).toBeInViewport({ ratio: 0.75 });
      await expect(activityRow).toHaveAttribute(
        "data-notification-highlight",
        "true",
      );
      await capture(peerPage, "03-pr-activity-highlight-1424-light.png");
      const summaryTab = peerPage.getByRole("tab", { name: /^Summary/ });
      await summaryTab.click();
      await expect(summaryTab).toHaveAttribute("aria-selected", "true");
      // Close notifications sidebar before next step.
      await notifBtn.click();
    });

    // ------------------------------------------------------------------
    // 6) Single-key F / A / C + Row focus + Input focus guard + Responsive / Floating / Drawer captures
    // ------------------------------------------------------------------
    await test.step("05 single-key F, A, C shortcuts work on focused rows and never fire inside editors/inputs", async () => {
      await peerPage.goto(`/#/channel/${updates.id}`);
      const updatesPane = peerPage
        .locator(`[data-conversation-channel="${updates.id}"]`)
        .first();
      const rowA = updatesPane
        .locator(`[data-thread-row-focus="${postA.id}"]`)
        .first();
      const rowB = updatesPane
        .locator(`[data-thread-row-focus="${postB.id}"]`)
        .first();
      await expect(rowA).toBeVisible();

      // Focus rowA and navigate to rowB with ArrowDown, back with ArrowUp.
      await rowA.focus();
      await peerPage.keyboard.press("ArrowDown");
      await expect(rowB).toBeFocused();
      await peerPage.keyboard.press("ArrowUp");
      await expect(rowA).toBeFocused();

      // Press A -> Save for later!
      await peerPage.keyboard.press("a");
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getThread, { threadId: postA.id }))
              .thread.savedState,
        )
        .toBe("saved");

      // Press F -> Follow thread!
      const beforeFollow = (
        await invoke(peer.request, c.getThread, { threadId: postA.id })
      ).thread.isFollowing;
      await peerPage.keyboard.press("f");
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getThread, { threadId: postA.id }))
              .thread.isFollowing,
        )
        .toBe(!beforeFollow);

      // Focus composer editor and type "fac" -> must type text and NOT toggle saved/followed!
      const composer = updatesPane.locator(".ProseMirror").first();
      await composer.click();
      await peerPage.keyboard.type("fac");
      await expect(composer).toContainText("fac");
      const afterTyping = (
        await invoke(peer.request, c.getThread, { threadId: postA.id })
      ).thread;
      expect(afterTyping.savedState).toBe("saved");
      expect(afterTyping.isFollowing).toBe(!beforeFollow);

      // Open Later, focus saved row, press C -> Mark as completed!
      await peerPage.goto("/#/later");
      const laterScreen = peerPage
        .locator('[data-slot="feed-screen"][data-kind="later"]')
        .first();
      const laterRow = laterScreen
        .locator(`[data-thread-row-focus="${postA.id}"]`)
        .first();
      await expect(laterRow).toBeVisible();
      await laterRow.focus();
      await capture(peerPage, "04-later-focused-1424-light.png");

      await peerPage.keyboard.press("c");
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getThread, { threadId: postA.id }))
              .thread.savedState,
        )
        .toBe("completed");
      await laterScreen.getByRole("tab", { name: "Completed" }).click();
      const completedRow = laterScreen
        .locator(`[data-thread-row-focus="${postA.id}"]`)
        .first();
      await expect(completedRow).toBeVisible();
      await completedRow.focus();
      await peerPage.keyboard.press("c");
      await expect
        .poll(
          async () =>
            (await invoke(peer.request, c.getThread, { threadId: postA.id }))
              .thread.savedState,
        )
        .toBe("saved");

      // Responsive light-mode captures: 710, 480, Floating tab, Drawer!
      await peerPage.setViewportSize({ width: 710, height: 900 });
      await peerPage.goto("/#/search");
      const searchBox = peerPage.getByPlaceholder(
        "Search threads, channels, people, and projects",
      );
      await searchBox.fill("RowAnchorSearchNeedle");
      await searchBox.press("Enter");
      await expect(
        peerPage.getByText("Row deleted", { exact: true }).first(),
      ).toBeVisible();
      await capture(peerPage, "05-search-row-deleted-710-light.png");

      await peerPage.setViewportSize({ width: 480, height: 900 });
      const deletedRowBadge = peerPage
        .getByText("Row deleted", { exact: true })
        .first();
      await deletedRowBadge.scrollIntoViewIfNeeded();
      await expect(deletedRowBadge).toBeInViewport();
      await capture(peerPage, "06-search-row-deleted-480-light.png");

      // Floating tab & Drawer captures at 1424 and 710.
      await peerPage.setViewportSize({ width: 1424, height: 900 });
      await peerPage.goto(`/#/channel/${updates.id}`);
      const rowAOpen = peerPage
        .locator(`[data-conversation-channel="${updates.id}"]`)
        .first()
        .locator(`[data-thread-row-focus="${postA.id}"]`)
        .first();
      await rowAOpen.click({ button: "right" });
      await chooseOpenPlacement(peerPage, "Floating tab");
      const floatingDialog = peerPage.locator(
        '[data-slot="floating-tab-dialog"]',
      );
      await expect(floatingDialog).toBeVisible();
      await capture(peerPage, "07-thread-floating-1424-light.png");
      await floatingDialog.getByRole("button", { name: "Close" }).click();

      await peerPage.setViewportSize({ width: 710, height: 900 });
      await rowAOpen.click({ button: "right" });
      await chooseOpenPlacement(peerPage, "Drawer");
      await expect(
        peerPage.locator('[data-slot="drawer-tab"]').first(),
      ).toBeVisible();
      await capture(peerPage, "08-thread-drawer-710-light.png");
    });
  } finally {
    await db.end({ timeout: 5 });
    await owner.close();
    await peer.close();
  }
});
