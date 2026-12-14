import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { setupProjectPair } from "./project-pair";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";

function response(page: Page, command: string) {
  return page.waitForResponse((res) =>
    res.url().endsWith(`/api/commands/${command}`),
  );
}

test("08 6.6–6.8 Table Comments project Issue, private menu, and revoked Table search", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
  projectFlow: { github },
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    const { ownerSession, peerSession, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    const rdb = ownerSession.workspace.id;
    await sql`create schema sales`;
    await sql`create table sales.customers(id int primary key, name text)`;
    await sql`insert into sales.customers values (1, 'Northwind')`;
    await invoke(owner.request, rdbCommands.refreshStructure, { rdbId: rdb });
    await installRowReadGuard(sql);
    await invoke(peer.request, rdbCommands.join, { rdbId: rdb });
    const source = await invoke(peer.request, c.createThread, {
      data_channel: { rdb, schema: "sales", table: "customers" },
      body: "Customer follow-up from the data channel",
    });
    expect(source.authorId).toBe(peerSession.member.id);

    const [a, b] = await Promise.all([owner.newPage(), peer.newPage()]);
    const tablePath = "/data/workspace/schemas/sales/tables/customers";
    await a.goto(tablePath);
    await expect(a.getByText("Northwind", { exact: true })).toBeVisible();
    await a
      .locator('[data-slot="table-screen"]')
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    const drawer = a.getByRole("dialog", { name: "customers | Comments" });
    const row = (body: string) =>
      drawer.locator('[data-slot="thread-row"]').filter({ hasText: body });
    const createIssue = a.getByRole("menuitem", {
      name: /^Create issue in project/,
    });
    await row(source.body).locator("[data-thread-link]").click({
      button: "right",
    });
    await createIssue.click();
    const dialog = a.getByRole("dialog", { name: "Create issue in project" });
    const destination = dialog.getByRole("option", {
      name: "# general",
      exact: true,
    });
    await expect(destination).toBeVisible();
    const locationBefore = a.url();
    await destination.click();
    const sharing = response(a, c.shareThread.name);
    await dialog
      .getByRole("button", { name: "Create issue", exact: true })
      .click();
    const sent = await sharing;
    expect(sent.status()).toBe(200);
    const share = c.shareThread.output.parse(await sent.json());
    expect(share).toMatchObject({
      authorId: ownerSession.member.id,
      channelId: project.channelId,
      source: { id: source.id, channelId: source.channelId },
      issue: { assigneeId: ownerSession.member.id },
    });
    const toast = a
      .locator('[data-slot="toast"]')
      .filter({ hasText: `Created ${share.issue?.identifier} in # general` });
    await expect(toast).toBeVisible();
    await expect(drawer).toBeVisible();
    await expect(a).toHaveURL(locationBefore);
    await expect(
      row(source.body).getByRole("button", { name: "Share, 1 share" }),
    ).toBeVisible();
    await a.screenshot({
      path: info.outputPath("issue-created-in-drawer.png"),
    });
    await toast.getByRole("button", { name: "View", exact: true }).click();
    const issue = await invoke(owner.request, issueCommands.get, {
      threadId: share.id,
    });
    const issueView = a.locator(`[data-conversation-thread="${share.id}"]`);
    await expect(
      issueView.locator(
        '[data-slot="shared-thread-card"][data-status="available"]',
      ),
    ).toContainText(source.body);

    await a.getByRole("button", { name: "Issues", exact: true }).click();
    await expect(
      a.locator('[data-slot="issue-list"]').getByText(issue.identifier, {
        exact: true,
      }),
    ).toBeVisible();

    await a.goto(tablePath);
    await a
      .locator('[data-slot="table-screen"]')
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    const privateBody = "Unpublished note about a customer";
    await drawer.getByRole("checkbox", { name: "Private" }).click();
    await drawer
      .getByRole("textbox", { name: "Comment on customers" })
      .fill(privateBody);
    const posting = response(a, c.createThread.name);
    await drawer.getByRole("button", { name: "Send", exact: true }).click();
    const privateResponse = await posting;
    expect(privateResponse.status()).toBe(200);
    const privatePost = c.createThread.output.parse(
      await privateResponse.json(),
    );
    expect(privatePost.isPrivate).toBe(true);
    await row(privateBody)
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(createIssue).toBeDisabled();
    await expect(createIssue).toContainText(
      "Make this thread public to share it.",
    );
    await expect(dialog).toHaveCount(0);
    await a.screenshot({ path: info.outputPath("private-comment-menu.png") });
    expect(
      await invoke(owner.request, c.shareTargets, { threadId: privatePost.id }),
    ).toEqual({ channels: [], people: [], rdbs: [] });
    const privateShare = await owner.request.post(
      "/api/commands/thread.share",
      {
        data: {
          threadId: privatePost.id,
          shareId: randomUUID(),
          channelId: project.channelId,
          issue: {},
        },
      },
    );
    expect(privateShare.status()).toBe(403);
    const peerPrivate = await peer.request.post(
      "/api/commands/thread.shareTargets",
      {
        data: { threadId: privatePost.id },
      },
    );
    expect(peerPrivate.status()).toBe(404);

    const search = await Promise.all(
      [a, b].map(async (page) => {
        await page.goto(`/#/channel/${project.channelId}`);
        await page
          .locator('[data-slot="thread-row"]')
          .filter({ hasText: issue.identifier })
          .getByRole("button", { name: /^Share,/ })
          .click();
        const picker = page.getByRole("dialog", { name: "Share thread" });
        const data = picker.getByRole("group", { name: "Data", exact: true });
        await expect(data.getByRole("option")).toHaveText(["Workspace"]);
        await picker
          .getByPlaceholder("Search places to share")
          .fill("customers");
        const candidate = data.getByRole("option", {
          name: "Workspace > sales > customers",
          exact: true,
        });
        await expect(candidate).toBeVisible();
        return { picker, data, candidate };
      }),
    );
    await sql`
      insert into work_system_internal.builtin_rdb_settings (workspace_id, private)
      values (${rdb}, true)
      on conflict (workspace_id) do update set private = true
    `;
    await invoke(peer.request, rdbCommands.leave, { rdbId: rdb });
    await expect(search[1].picker).toBeVisible();
    await expect(search[1].candidate).toHaveCount(0);
    await expect(search[1].data).toHaveCount(0);
    await expect(search[0].candidate).toBeVisible();
    await b.screenshot({
      path: info.outputPath("table-search-after-revocation.png"),
    });
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(
        {
          sourceId: source.id,
          sourceChannel: source.channelId,
          author: share.authorId,
          assignee: issue.assigneeId,
          issueId: issue.identifier,
          shareId: share.id,
          locationBefore,
          privatePost: privatePost.id,
          privateShareStatus: privateShare.status(),
          peerPrivateStatus: peerPrivate.status(),
          revokedSearch: {
            owner: await search[0].candidate.count(),
            peer: await search[1].candidate.count(),
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.all([sql.end(), owner.close(), peer.close()]);
  }
});
