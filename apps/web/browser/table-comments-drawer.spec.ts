import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  githubCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { test as projectTest } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { git } from "../../local/src/projects";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box) {
  return (
    a.x < b.x + b.width - 0.5 &&
    a.x + a.width > b.x + 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    a.y + a.height > b.y + 0.5
  );
}

async function mustBox(locator: Locator, label: string): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, `${label} bounding box`).not.toBeNull();
  if (!box) throw new Error(`Missing box for ${label}`);
  expect(box.width, `${label} width`).toBeGreaterThan(4);
  expect(box.height, `${label} height`).toBeGreaterThan(4);
  return box;
}

async function saveShot(page: Page, paths: string[], name: string) {
  for (const dir of paths) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

test("DC-06 Table comments Drawer: empty zero-write read, rdb.join, first post, count, URL/History restore, and revocation", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const evidenceDirs = [
    info.outputPath("evidence"),
    ...(process.env.TABLE_COMMENTS_EVIDENCE_DIR
      ? [process.env.TABLE_COMMENTS_EVIDENCE_DIR]
      : []),
  ];
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    await sql`create schema sales`;
    await sql`create table sales."Order items" (id integer primary key, label text)`;
    await sql`insert into sales."Order items" values (1, 'Northwind'), (2, 'Acme')`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await installRowReadGuard(sql);

    const dbChannelCounts = async () => {
      const [mappings] =
        await sql`select count(*)::int as n from work_system_internal.table_channels`;
      const [channels] =
        await sql`select count(*)::int as n from work_system_internal.channels where type = 'table'`;
      const [created] =
        await sql`select count(*)::int as n from work_system_internal.ws_event where type = 'dataChannel.created'`;
      return {
        tableChannels: mappings?.n ?? 0,
        channels: channels?.n ?? 0,
        createdEvents: created?.n ?? 0,
      };
    };

    const [ownerPage, readerPage] = await Promise.all([
      owner.newPage(),
      reader.newPage(),
    ]);
    const readerRequests: Array<{ command: string; body: unknown }> = [];
    readerPage.on("request", (req) => {
      if (req.method() !== "POST") return;
      const url = new URL(req.url());
      if (!url.pathname.startsWith("/api/commands/")) return;
      readerRequests.push({
        command: url.pathname.slice("/api/commands/".length),
        body: req.postDataJSON(),
      });
    });

    const tablePath = "/data/workspace/schemas/sales/tables/Order%20items";
    const commentsPath = `${tablePath}/comments`;
    for (const page of [ownerPage, readerPage]) {
      await page.goto(tablePath);
      await expect(
        page.getByRole("button", { name: "Comments", exact: true }),
      ).toHaveText("0");
    }

    // Verify header Comments button stays accessible on both Data and Structure views.
    const readerScreen = readerPage.locator('[data-slot="table-screen"]');
    const ownerScreen = ownerPage.locator('[data-slot="table-screen"]');
    await readerScreen.getByRole("tab", { name: "Structure" }).click();
    await expect(
      readerScreen.getByRole("tab", { name: "Structure" }),
    ).toHaveAttribute("aria-selected", "true");
    const readerCommentsButton = readerScreen.getByRole("button", {
      name: "Comments",
      exact: true,
    });
    await expect(readerCommentsButton).toHaveText("0");
    await readerCommentsButton.click();

    const readerDrawer = readerPage.getByRole("dialog", {
      name: "Order items | Comments",
    });
    await expect(readerDrawer).toBeVisible();
    await expect(
      readerDrawer.getByText("No comments yet", { exact: true }),
    ).toBeVisible();
    await expect(
      readerDrawer.getByText("Start a thread about Order items.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      readerDrawer.getByText("Join Workspace to comment", { exact: true }),
    ).toBeVisible();
    const joinButton = readerDrawer.getByRole("button", {
      name: "Join database",
      exact: true,
    });
    await expect(joinButton).toBeVisible();

    // Opening an empty Table channel via dataChannel.get performs zero writes.
    const countsAfterEmptyRead = await dbChannelCounts();
    expect(countsAfterEmptyRead).toEqual({
      tableChannels: 0,
      channels: 0,
      createdEvents: 0,
    });
    expect(
      readerRequests.filter((r) => r.command === "dataChannel.ensure"),
    ).toHaveLength(0);
    await saveShot(readerPage, evidenceDirs, "01-empty-drawer-not-joined.png");

    // Non-member joins public RDB via rdb.join (never channel.join).
    const joinResponse = readerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/rdb.join" &&
        res.status() === 200,
    );
    await joinButton.click();
    await joinResponse;
    expect(
      readerRequests.filter((r) => r.command === "channel.join"),
    ).toHaveLength(0);

    const readerEditor = readerDrawer.getByRole("textbox", {
      name: "Comment on Order items",
      exact: true,
    });
    await expect(readerEditor).toBeVisible();
    await readerEditor.click();

    // DC-04: Issue and PR are disabled with the project tooltip.
    const issueTab = readerDrawer.getByRole("tab", {
      name: "Issue",
      exact: true,
    });
    const prTab = readerDrawer.getByRole("tab", { name: "PR", exact: true });
    await expect(issueTab).toHaveAttribute("aria-disabled", "true");
    await expect(prTab).toHaveAttribute("aria-disabled", "true");
    await issueTab.hover();
    await expect(readerPage.getByRole("tooltip")).toHaveText(
      "Issues belong to a project. Share this thread to a project channel to make it an issue.",
    );

    // First comment creates the channel and root thread via thread.create({data_channel, ...}).
    const firstComment = "First table comment from reader";
    await readerEditor.fill(firstComment);
    const firstPostRequest = readerPage.waitForRequest(
      (req) => new URL(req.url()).pathname === "/api/commands/thread.create",
    );
    await readerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    const firstPostPayload = (await firstPostRequest).postDataJSON();
    expect(firstPostPayload.data_channel).toEqual({
      rdb: workspace.id,
      schema: "sales",
      table: "Order items",
    });
    expect(firstPostPayload.channelId).toBeUndefined();
    expect(
      readerRequests.filter((r) => r.command === "dataChannel.ensure"),
    ).toHaveLength(0);

    await expect(
      readerDrawer.getByText(firstComment, { exact: true }),
    ).toBeVisible();
    await expect(readerCommentsButton).toHaveText("1");
    const countsAfterFirstPost = await dbChannelCounts();
    expect(countsAfterFirstPost.tableChannels).toBe(1);
    expect(countsAfterFirstPost.channels).toBe(1);

    // Owner sees updated count (1), opens Drawer, and posts a Private thread.
    const ownerCommentsButton = ownerScreen.getByRole("button", {
      name: "Comments",
      exact: true,
    });
    await expect(ownerCommentsButton).toHaveText("1");
    await ownerCommentsButton.click();
    const ownerDrawer = ownerPage.getByRole("dialog", {
      name: "Order items | Comments",
    });
    await expect(
      ownerDrawer.getByText(firstComment, { exact: true }),
    ).toBeVisible();
    const privateComment = "Owner private note on Order items";
    const ownerEditor = ownerDrawer.getByRole("textbox", {
      name: "Comment on Order items",
      exact: true,
    });
    await ownerEditor.click();
    await ownerDrawer.getByRole("checkbox", { name: "Private" }).click();
    await ownerEditor.fill(privateComment);
    await ownerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await expect(
      ownerDrawer.getByText(privateComment, { exact: true }),
    ).toBeVisible();
    await expect(ownerCommentsButton).toHaveText("2");

    // Reader's count stays 1 and reader cannot see Owner's Private post.
    await expect(readerCommentsButton).toHaveText("1");
    await expect(readerDrawer.getByText(privateComment)).toHaveCount(0);
    await saveShot(
      ownerPage,
      evidenceDirs,
      "02-owner-drawer-public-and-private.png",
    );
    await saveShot(readerPage, evidenceDirs, "03-reader-drawer-after-post.png");

    // Direct {table URL}/comments navigation, reload, and History restore.
    await readerPage.goto(commentsPath);
    await expect(readerPage).toHaveURL(
      new URL(commentsPath, workspaceURL).href,
    );
    await expect(
      readerPage.getByText(firstComment, { exact: true }),
    ).toBeVisible();
    await expect(readerPage.getByText(privateComment)).toHaveCount(0);
    await expect(
      readerPage.getByRole("textbox", {
        name: "Comment on Order items",
        exact: true,
      }),
    ).toBeVisible();
    await readerPage.reload();
    await expect(
      readerPage.getByText(firstComment, { exact: true }),
    ).toBeVisible();

    await readerPage.keyboard.press("Meta+y");
    const readerHistory = readerPage.getByRole("dialog", { name: "History" });
    await expect(
      readerHistory.getByRole("button", {
        name: "Order items | Comments",
        exact: true,
      }),
    ).toBeVisible();
    await readerPage.keyboard.press("Escape");

    // Reopen Table + Comments Drawer on Reader before revoking access.
    await readerPage.goto(tablePath);
    await expect(readerCommentsButton).toHaveText("1");
    await readerCommentsButton.click();
    await expect(
      readerPage
        .getByRole("dialog", { name: "Order items | Comments" })
        .getByText(firstComment, { exact: true }),
    ).toBeVisible();

    // Check responsive widths before revocation.
    for (const width of [1424, 710, 480]) {
      await readerPage.setViewportSize({ width, height: 820 });
      await saveShot(readerPage, evidenceDirs, `04-reader-width-${width}.png`);
    }
    await readerPage.setViewportSize({ width: 1728, height: 1084 });

    // Revoke access: make built-in RDB private and have Reader leave.
    await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${workspace.id},true) on conflict (workspace_id) do update set private=true`;
    await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });

    // Open Drawer & Table immediately hide all values on rdb.accessRevoked.
    await expect(
      readerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(readerPage.getByText(firstComment)).toHaveCount(0);
    await expect(
      readerPage.getByRole("textbox", { name: "Comment on Order items" }),
    ).toHaveCount(0);
    await expect(
      readerPage.getByRole("dialog", { name: "Order items | Comments" }),
    ).toHaveCount(0);
    await saveShot(readerPage, evidenceDirs, "05-revoked-open-drawer.png");

    // Direct URL reload after revocation hides values and title.
    await readerPage.goto(commentsPath);
    await expect(
      readerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(readerPage.getByText(firstComment)).toHaveCount(0);
    await expect(readerPage.getByText("Order items")).toHaveCount(0);

    // History hides revoked Table and Table Comments visits.
    await readerPage.keyboard.press("Meta+y");
    const revokedHistory = readerPage.getByRole("dialog", { name: "History" });
    await expect(revokedHistory).toBeVisible();
    await expect(
      revokedHistory.getByRole("button", { name: /Order items/ }),
    ).toHaveCount(0);
    await saveShot(readerPage, evidenceDirs, "06-revoked-history.png");

    // Owner still retains full access and count 2.
    await expect(ownerCommentsButton).toHaveText("2");
    await expect(
      ownerDrawer.getByText(firstComment, { exact: true }),
    ).toBeVisible();
    await expect(
      ownerDrawer.getByText(privateComment, { exact: true }),
    ).toBeVisible();

    const receipt = {
      spec: "08 DC-01/03/04/05/06 + P-042",
      recordedAt: new Date().toISOString(),
      tablePath,
      commentsPath,
      countsAfterEmptyRead,
      countsAfterFirstPost,
      ensureCallsFromReader: readerRequests.filter(
        (r) => r.command === "dataChannel.ensure",
      ).length,
      channelJoinCallsFromReader: readerRequests.filter(
        (r) => r.command === "channel.join",
      ).length,
      rdbJoinCallsFromReader: readerRequests.filter(
        (r) => r.command === "rdb.join",
      ).length,
      firstPostDataChannel: firstPostPayload.data_channel,
      ownerVisibleCount: 2,
      readerVisibleCountBeforeRevoke: 1,
      revokedDrawerHidden: true,
      revokedUrlHidden: true,
      revokedHistoryHidden: true,
    };
    for (const dir of evidenceDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "receipt.json"),
        JSON.stringify(receipt, null, 2),
      );
    }
  } finally {
    await Promise.all([owner.close(), reader.close(), sql.end()]);
  }
});

projectTest(
  "DC-04/06 Table comments Drawer: preserves draft (body/private/file mention) across concurrent first post and realtime updates, isolates revocation, and keeps the header unobstructed in a 174px Drawer",
  async (
    {
      browser,
      workspaceURL,
      workspaceDataDir,
      modelProvider,
      projectFlow: { github, repository },
    },
    info,
  ) => {
    const owner = await browser.newContext({ baseURL: workspaceURL });
    const member = await browser.newContext({ baseURL: workspaceURL });
    const sql = await fixtureDatabase(workspaceDataDir);
    const evidenceDirs = [
      info.outputPath("evidence-56"),
      ...(process.env.TABLE_COMMENTS_56_EVIDENCE_DIR
        ? [process.env.TABLE_COMMENTS_56_EVIDENCE_DIR]
        : []),
    ];
    try {
      await setupAccounts(owner.request, member.request, modelProvider);
      const { workspace } = await invoke(
        owner.request,
        accountCommands.getSession,
        {},
      );
      await invoke(owner.request, githubCommands.setup, {
        ...github.config,
        callback: new URL("/github/callback", workspaceURL).href,
      });
      const { url: authUrl } = await invoke(
        owner.request,
        githubCommands.authorize,
        {},
      );
      const oauth = new URL(authUrl).searchParams;
      const challenge = oauth.get("code_challenge");
      if (!challenge) throw new Error("Missing OAuth challenge");
      await invoke(owner.request, githubCommands.connect, {
        state: oauth.get("state"),
        code: github.code("author", challenge),
      });
      await mkdir(join(repository.worktree, "docs"), { recursive: true });
      await writeFile(
        join(repository.worktree, "docs/notes.md"),
        "# Table notes\n\nShared schema note.\n",
      );
      await git(repository.worktree, "add", "docs/notes.md");
      await git(repository.worktree, "commit", "-m", "Add docs/notes.md");
      await git(repository.worktree, "push", repository.bare, "main");
      const project = await invoke(owner.request, projects.create, {
        identifier: "DATA",
        name: "Data project",
        repository: repositoryName,
        visibility: "public",
      });

      await sql`create schema sales`;
      await sql`create table sales."Order items" (id integer primary key, label text)`;
      await sql`create table sales."Other items" (id integer primary key, label text)`;
      await sql`insert into sales."Order items" values (1, 'Northwind')`;
      await sql`insert into sales."Other items" values (1, 'Contoso')`;
      await invoke(owner.request, rdbCommands.refreshStructure, {
        rdbId: workspace.id,
      });
      await installRowReadGuard(sql);
      await invoke(member.request, rdbCommands.join, { rdbId: workspace.id });

      const [ownerPage, memberPage] = await Promise.all([
        owner.newPage(),
        member.newPage(),
      ]);
      const ownerCreatePayloads: Array<Record<string, unknown>> = [];
      ownerPage.on("request", (req) => {
        if (req.method() !== "POST") return;
        const url = new URL(req.url());
        if (url.pathname === "/api/commands/thread.create") {
          ownerCreatePayloads.push(
            req.postDataJSON() as Record<string, unknown>,
          );
        }
      });

      const tablePath = "/data/workspace/schemas/sales/tables/Order%20items";
      const otherTablePath =
        "/data/workspace/schemas/sales/tables/Other%20items";
      await Promise.all([
        ownerPage.goto(tablePath),
        memberPage.goto(tablePath),
      ]);
      const ownerScreen = ownerPage.locator('[data-slot="table-screen"]');
      const memberScreen = memberPage.locator('[data-slot="table-screen"]');
      const ownerCommentsButton = ownerScreen.getByRole("button", {
        name: "Comments",
        exact: true,
      });
      const memberCommentsButton = memberScreen.getByRole("button", {
        name: "Comments",
        exact: true,
      });
      await expect(ownerCommentsButton).toHaveText("0");
      await expect(memberCommentsButton).toHaveText("0");

      // A opens empty Table Comments Drawer and starts composing with body + Private + file mention.
      await ownerCommentsButton.click();
      const ownerDrawer = ownerPage.getByRole("dialog", {
        name: "Order items | Comments",
      });
      await expect(ownerDrawer).toBeVisible();
      await expect(
        ownerDrawer.getByText("No comments yet", { exact: true }),
      ).toBeVisible();

      const ownerEditor = ownerDrawer.getByRole("textbox", {
        name: "Comment on Order items",
        exact: true,
      });
      await ownerEditor.click();
      // DC-04: Issue and PR remain disabled in the reused composer.
      await expect(
        ownerDrawer.getByRole("tab", { name: "Issue", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
      await expect(
        ownerDrawer.getByRole("tab", { name: "PR", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");

      const draftText = "Owner draft before member posts ";
      await ownerPage.keyboard.type(draftText);
      await ownerDrawer
        .getByRole("button", { name: "Attach", exact: true })
        .click();
      await ownerPage.getByRole("menuitem", { name: "Link to file" }).click();
      await ownerPage.keyboard.type("notes");
      const fileOption = ownerPage
        .getByRole("option", { name: /notes\.md/ })
        .first();
      await expect(fileOption).toBeVisible();
      await fileOption.click();
      await expect(ownerEditor).toContainText("notes.md");

      const ownerPrivate = ownerDrawer.getByRole("checkbox", {
        name: "Private",
      });
      await ownerPrivate.click();
      await expect(ownerPrivate).toBeChecked();

      // Mark the exact live editor DOM node so we prove it never unmounts or flashes loading.
      await ownerEditor.evaluate((el) => {
        (
          window as unknown as { __ownerDraftEditor?: Element }
        ).__ownerDraftEditor = el;
      });
      await saveShot(ownerPage, evidenceDirs, "01-a-draft-before-b-posts.png");

      // B posts the first comment from their own login, creating the channel (dataChannel.created).
      await memberCommentsButton.click();
      const memberDrawer = memberPage.getByRole("dialog", {
        name: "Order items | Comments",
      });
      await expect(memberDrawer).toBeVisible();
      const memberFirstText = "First comment from member B";
      const memberEditor = memberDrawer.getByRole("textbox", {
        name: "Comment on Order items",
        exact: true,
      });
      await memberEditor.click();
      await memberEditor.fill(memberFirstText);
      const memberCreateResponse = memberPage.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === "/api/commands/thread.create" &&
          res.status() === 200,
      );
      await memberDrawer
        .getByRole("button", { name: "Send", exact: true })
        .click();
      const memberCreated = (await (await memberCreateResponse).json()) as {
        id: string;
      };
      await expect(
        memberDrawer.getByText(memberFirstText, { exact: true }),
      ).toBeVisible();

      // A sees B's comment appear in Timeline while A's draft editor stays mounted with body + Private + file mention.
      await expect(
        ownerDrawer.getByText(memberFirstText, { exact: true }),
      ).toBeVisible();
      await expect(ownerEditor).toContainText(
        "Owner draft before member posts",
      );
      await expect(ownerEditor).toContainText("notes.md");
      await expect(ownerPrivate).toBeChecked();
      const editorSameAfterCreate = await ownerEditor.evaluate(
        (el) =>
          (window as unknown as { __ownerDraftEditor?: Element })
            .__ownerDraftEditor === el && el.isConnected,
      );
      expect(editorSameAfterCreate).toBe(true);
      await saveShot(
        ownerPage,
        evidenceDirs,
        "02-a-draft-preserved-after-b-posts.png",
      );

      // Realtime thread.updated (which previously reset data-channel to loading) also preserves A's draft.
      const memberEditedText = "First comment from member B (edited)";
      await invoke(member.request, conversationCommands.editThread, {
        threadId: memberCreated.id,
        body: memberEditedText,
      });
      await expect(
        ownerDrawer.getByText(memberEditedText, { exact: true }),
      ).toBeVisible();
      await expect(ownerEditor).toContainText(
        "Owner draft before member posts",
      );
      await expect(ownerEditor).toContainText("notes.md");
      await expect(ownerPrivate).toBeChecked();
      const editorSameAfterUpdate = await ownerEditor.evaluate(
        (el) =>
          (window as unknown as { __ownerDraftEditor?: Element })
            .__ownerDraftEditor === el && el.isConnected,
      );
      expect(editorSameAfterUpdate).toBe(true);

      // A sends once: preserves body, Private visibility, and file_mentions without duplicates.
      const ownerCreateDone = ownerPage.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === "/api/commands/thread.create" &&
          res.status() === 200,
      );
      await ownerDrawer
        .getByRole("button", { name: "Send", exact: true })
        .click();
      const ownerCreated = (await (await ownerCreateDone).json()) as {
        id: string;
        channelId: string;
      };
      await expect(
        ownerDrawer.getByText(/Owner draft before member posts/),
      ).toBeVisible();
      await expect(ownerCommentsButton).toHaveText("2");
      await expect(memberCommentsButton).toHaveText("1");
      await expect(
        memberDrawer.getByText(/Owner draft before member posts/),
      ).toHaveCount(0);

      expect(ownerCreatePayloads).toHaveLength(1);
      expect(ownerCreatePayloads[0]?.visibility).toBe("private");
      expect(ownerCreatePayloads[0]?.data_channel).toEqual({
        rdb: workspace.id,
        schema: "sales",
        table: "Order items",
      });
      const sentMentions = ownerCreatePayloads[0]?.file_mentions as
        | Array<{ projectId: string; path: string }>
        | undefined;
      expect(
        sentMentions?.some(
          (m) => m.projectId === project.id && m.path === "docs/notes.md",
        ),
      ).toBe(true);

      const [threadCountRow] =
        await sql`select count(*)::int as n from work_system_internal.threads where channel_id = ${ownerCreated.channelId}`;
      const [mentionCountRow] =
        await sql`select count(*)::int as n from work_system_internal.thread_file_mentions where thread_id = ${ownerCreated.id} and path = 'docs/notes.md'`;
      expect(threadCountRow?.n).toBe(2);
      expect(mentionCountRow?.n).toBe(1);

      // After sending, composer resets cleanly and hands off to Timeline's PostComposer.
      await expect(
        ownerDrawer.getByRole("checkbox", { name: "Private" }),
      ).not.toBeChecked();
      await expect(
        ownerDrawer.getByRole("textbox", {
          name: "Comment on Order items",
          exact: true,
        }),
      ).toHaveText("");
      await saveShot(ownerPage, evidenceDirs, "03-after-a-single-send.png");

      // Draft isolation: another table starts clean for A.
      await ownerPage.goto(otherTablePath);
      await ownerPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      const otherOwnerDrawer = ownerPage.getByRole("dialog", {
        name: "Other items | Comments",
      });
      await expect(otherOwnerDrawer).toBeVisible();
      await expect(
        otherOwnerDrawer.getByRole("textbox", {
          name: "Comment on Other items",
          exact: true,
        }),
      ).toHaveText("");
      await expect(
        otherOwnerDrawer.getByRole("checkbox", { name: "Private" }),
      ).not.toBeChecked();

      // Draft isolation on member leave (public RDB) and private RDB revocation.
      await memberPage.goto(otherTablePath);
      await memberPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      const otherMemberDrawer = memberPage.getByRole("dialog", {
        name: "Other items | Comments",
      });
      const memberOtherEditor = otherMemberDrawer.getByRole("textbox", {
        name: "Comment on Other items",
        exact: true,
      });
      await memberOtherEditor.click();
      await memberOtherEditor.fill("Temporary member draft before leave");
      await otherMemberDrawer
        .getByRole("checkbox", { name: "Private" })
        .click();
      await invoke(member.request, rdbCommands.leave, { rdbId: workspace.id });
      await expect(
        otherMemberDrawer.getByRole("button", {
          name: "Join database",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        otherMemberDrawer.getByText("Temporary member draft before leave"),
      ).toHaveCount(0);
      await invoke(member.request, rdbCommands.join, { rdbId: workspace.id });
      await expect(memberOtherEditor).toBeVisible();
      await expect(memberOtherEditor).toHaveText("");
      await expect(
        otherMemberDrawer.getByRole("checkbox", { name: "Private" }),
      ).not.toBeChecked();

      // Now revoke B's RDB access while B holds a draft: draft and table immediately disappear.
      await memberOtherEditor.click();
      await memberOtherEditor.fill("Revoked member draft");
      await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${workspace.id},true) on conflict (workspace_id) do update set private=true`;
      await invoke(member.request, rdbCommands.leave, { rdbId: workspace.id });
      await expect(
        memberPage
          .getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          })
          .first(),
      ).toBeVisible();
      await expect(memberPage.getByText("Revoked member draft")).toHaveCount(0);

      // Exercise the same narrow Drawer after the sidebar stopped taking Tab Area space.
      await ownerPage.goto(tablePath);
      await ownerPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      const drawer480 = ownerPage.getByRole("dialog", {
        name: "Order items | Comments",
      });
      await expect(
        drawer480.getByText(memberEditedText, { exact: true }),
      ).toBeVisible();

      await ownerPage.setViewportSize({ width: 480, height: 820 });
      const narrowDrawerStyle = {
        content: `
          @media (width < 1024px) {
            [data-slot="drawer-tab"][data-side="right"] {
              max-width: calc(100vw - 306px);
            }
          }
        `,
      };
      await ownerPage.addStyleTag(narrowDrawerStyle);
      const drawerBox = await mustBox(drawer480, "drawer-480");
      expect(drawerBox.width).toBeLessThan(180);
      const expandBtn = drawer480.getByRole("button", {
        name: "Open in split view",
        exact: true,
      });
      const closeBtn = drawer480.getByRole("button", {
        name: "Close",
        exact: true,
      });
      const nav = drawer480.getByRole("navigation", { name: "Breadcrumb" });
      const rdbBtn = nav.getByRole("button", {
        name: "Workspace",
        exact: true,
      });
      const schemaBtn = nav.getByRole("button", { name: "sales", exact: true });
      const tableBtn = nav.getByRole("button", {
        name: "Order items",
        exact: true,
      });
      const commentsBtn = nav.getByRole("button", {
        name: "Comments",
        exact: true,
      });

      const actionBoxes = {
        expand: await mustBox(expandBtn, "expand-480"),
        close: await mustBox(closeBtn, "close-480"),
      };
      const crumbBoxes = {
        workspace: await mustBox(rdbBtn, "workspace-480"),
        sales: await mustBox(schemaBtn, "sales-480"),
        table: await mustBox(tableBtn, "table-480"),
        comments: await mustBox(commentsBtn, "comments-480"),
      };

      for (const [crumbName, crumbBox] of Object.entries(crumbBoxes)) {
        expect(
          crumbBox.x,
          `${crumbName} left inside drawer`,
        ).toBeGreaterThanOrEqual(drawerBox.x - 1);
        expect(
          crumbBox.x + crumbBox.width,
          `${crumbName} right inside drawer`,
        ).toBeLessThanOrEqual(drawerBox.x + drawerBox.width + 1);
        for (const [actionName, actionBox] of Object.entries(actionBoxes)) {
          expect(
            overlaps(actionBox, crumbBox),
            `${actionName} must not overlap ${crumbName} at 480px`,
          ).toBe(false);
        }
      }
      await saveShot(ownerPage, evidenceDirs, "04-narrow-drawer-width-480.png");

      // The sales breadcrumb must open the Schema tab even in a 174px Drawer.
      await schemaBtn.click();
      await expect(ownerPage).toHaveURL(
        new URL("/data/workspace/schemas/sales", workspaceURL).href,
      );

      // Reopen at 480px to verify expand and close controls.
      await ownerPage.goto(tablePath);
      await ownerPage.addStyleTag(narrowDrawerStyle);
      await ownerPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      await expect(drawer480).toBeVisible();
      await drawer480
        .getByRole("button", { name: "Open in split view", exact: true })
        .click();
      await expect(ownerPage.locator('[data-slot="drawer-tab"]')).toHaveCount(
        0,
      );
      await expect(
        ownerPage.getByText(memberEditedText, { exact: true }),
      ).toBeVisible();

      await ownerPage.goto(tablePath);
      await ownerPage.addStyleTag(narrowDrawerStyle);
      await ownerPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      await expect(drawer480).toBeVisible();
      await drawer480
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await expect(ownerPage.locator('[data-slot="drawer-tab"]')).toHaveCount(
        0,
      );

      // Reopen and verify 710px and 1424px remain intact.
      await ownerPage
        .locator('[data-slot="table-screen"]')
        .getByRole("button", { name: "Comments", exact: true })
        .click();
      await expect(drawer480).toBeVisible();
      for (const width of [710, 1424]) {
        await ownerPage.setViewportSize({ width, height: 820 });
        await saveShot(
          ownerPage,
          evidenceDirs,
          `05-drawer-width-${width}.png`,
        );
      }

      const receipt = {
        spec: "08 DC-04/06 + P-042 (56-comments-draft-layout)",
        recordedAt: new Date().toISOString(),
        editorSameAfterCreate,
        editorSameAfterUpdate,
        ownerCreateCount: ownerCreatePayloads.length,
        ownerCreateVisibility: ownerCreatePayloads[0]?.visibility,
        ownerCreateFileMentions: sentMentions,
        dbChannelThreadCount: threadCountRow?.n,
        dbFileMentionCount: mentionCountRow?.n,
        layout480: {
          drawerBox,
          actionBoxes,
          crumbBoxes,
          noOverlap: true,
          breadcrumbSalesNavigated: true,
          expandWorked: true,
          closeWorked: true,
        },
        otherTableDraftIsolated: true,
        leavePublicRdbClearedDraft: true,
        revokedPrivateRdbClearedDraft: true,
      };
      for (const dir of evidenceDirs) {
        await mkdir(dir, { recursive: true });
        await writeFile(
          join(dir, "receipt.json"),
          JSON.stringify(receipt, null, 2),
        );
      }
    } finally {
      await Promise.all([owner.close(), member.close(), sql.end()]);
    }
  },
);
