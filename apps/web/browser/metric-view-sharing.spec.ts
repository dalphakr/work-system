import { writeFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import {
  issueCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { setupProjectPair } from "./project-pair";
import { fixtureDatabase } from "./rdb-fixture";

test("DC-10/11 Metric View share and project Issue keep the original permission", async ({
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
    const metricName = "Order totals";
    const address = { rdb, metric_view: metricName };
    await sql`
      insert into work_system_internal.metric_views
        (id, workspace_id, rdb_id, name, yaml, updated_by)
      values (gen_random_uuid(), ${rdb}::uuid, ${rdb}::uuid, ${metricName},
        'base: public.orders
metrics:
  revenue:
    sql: sum(amount)
  order_count:
    sql: count(*)
', ${ownerSession.member.id})
    `;

    const projectPost = await invoke(owner.request, c.createThread, {
      channelId: project.channelId,
      body: "Project post about order totals",
    });
    const [a, b] = await Promise.all([owner.newPage(), peer.newPage()]);
    async function sharePicker(page: Page) {
      await page.goto(`/#/channel/${project.channelId}`);
      await page
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: projectPost.body })
        .getByRole("button", { name: /^Share,/ })
        .click();
      return page.getByRole("dialog", { name: "Share thread" });
    }
    const [aPicker, bPicker] = await Promise.all([
      sharePicker(a),
      sharePicker(b),
    ]);
    const candidate = (dialog: typeof aPicker) =>
      dialog.getByRole("option", {
        name: `Workspace > ${metricName}`,
        exact: true,
      });
    await expect(
      aPicker.getByRole("option", { name: "Workspace", exact: true }),
    ).toBeVisible();
    await expect(candidate(aPicker)).toHaveCount(0);
    await expect(
      bPicker.getByRole("option", { name: "Owner", exact: true }),
    ).toBeVisible();
    await bPicker.getByPlaceholder("Search places to share").fill(metricName);
    await expect(
      bPicker.getByRole("group", { name: "Data", exact: true }),
    ).toHaveCount(0);
    await expect(candidate(bPicker)).toHaveCount(0);
    await invoke(peer.request, rdbCommands.join, { rdbId: rdb });
    await expect(candidate(bPicker)).toBeVisible();
    await aPicker.getByPlaceholder("Search places to share").fill(metricName);
    await expect(candidate(aPicker)).toHaveCount(1);
    await expect(candidate(bPicker)).toHaveCount(1);
    await a.screenshot({ path: info.outputPath("metric-share-target.png") });
    const empty = await invoke(owner.request, dataChannelCommands.get, address);
    expect(empty).toMatchObject({ channelId: null, threadCount: 0 });

    await candidate(aPicker).click();
    await aPicker
      .getByRole("textbox", { name: "Add a message" })
      .fill("Shared project context");
    const metricResponse = a.waitForResponse((response) =>
      response.url().endsWith("/api/commands/thread.share"),
    );
    await aPicker.getByRole("button", { name: "Send", exact: true }).click();
    const metricSent = await metricResponse;
    expect(metricSent.status()).toBe(200);
    const metricShare = c.shareThread.output.parse(await metricSent.json());
    const metricInput = {
      threadId: projectPost.id,
      shareId: metricShare.id,
      data_channel: address,
      body: "Shared project context",
    };
    expect(metricSent.request().postDataJSON()).toEqual(metricInput);
    expect((await invoke(owner.request, c.shareThread, metricInput)).id).toBe(
      metricShare.id,
    );
    expect(
      await invoke(peer.request, dataChannelCommands.get, address),
    ).toMatchObject({ channelId: metricShare.channelId, threadCount: 1 });
    expect(
      (
        await invoke(owner.request, c.listShares, { threadId: projectPost.id })
      ).map((row) => row.id),
    ).toEqual([metricShare.id]);

    const metricPost = await invoke(owner.request, c.createThread, {
      data_channel: address,
      body: "Metric original about revenue",
    });
    expect(metricPost.channelId).toBe(metricShare.channelId);
    await a.goto(`/#/thread/${metricPost.id}`);
    await a
      .getByRole("button", { name: "Thread actions", exact: true })
      .first()
      .click();
    await a.getByRole("menuitem", { name: /Create issue in project/ }).click();
    const issueDialog = a.getByRole("dialog", {
      name: "Create issue in project",
    });
    await issueDialog
      .getByRole("option", { name: "# general", exact: true })
      .click();
    const issueResponse = a.waitForResponse((response) =>
      response.url().endsWith("/api/commands/thread.share"),
    );
    await issueDialog
      .getByRole("button", { name: "Create issue", exact: true })
      .click();
    const issueSent = await issueResponse;
    expect(issueSent.status()).toBe(200);
    const issueShare = c.shareThread.output.parse(await issueSent.json());
    const issueInput = {
      threadId: metricPost.id,
      shareId: issueShare.id,
      channelId: project.channelId,
      issue: {},
      body: "",
    };
    expect(issueSent.request().postDataJSON()).toEqual(issueInput);
    expect((await invoke(owner.request, c.shareThread, issueInput)).id).toBe(
      issueShare.id,
    );
    expect(
      (
        await invoke(owner.request, c.listShares, { threadId: metricPost.id })
      ).map((row) => row.id),
    ).toEqual([issueShare.id]);

    const issue = await invoke(peer.request, issueCommands.get, {
      threadId: issueShare.id,
    });
    expect(issue).toMatchObject({
      identifier: "PRJA-001",
      projectId: project.id,
      threadId: issueShare.id,
    });
    const issuePath = `/#/thread/${issueShare.id}`;
    const originalButton = (page: Page) =>
      page.getByRole("button", {
        name: new RegExp(`Open original thread in .*${metricName}.* by `),
      });
    await b.goto(issuePath);
    await expect(originalButton(b).first()).toBeVisible();
    const opened = b.waitForResponse(
      (response) =>
        response.url().endsWith("/api/commands/thread.get") &&
        response.request().postDataJSON().threadId === metricPost.id,
    );
    await originalButton(b).first().click();
    const openedResponse = await opened;
    expect(openedResponse.status()).toBe(200);
    const openedThread = c.getThread.output.parse(await openedResponse.json());
    expect(openedThread.thread).toMatchObject({
      id: metricPost.id,
      body: metricPost.body,
    });
    await expect(
      b
        .getByRole("article")
        .filter({ has: b.getByRole("tab", { name: "Shares 1", exact: true }) })
        .getByText(metricPost.body, { exact: true }),
    ).toBeVisible();
    await b.screenshot({
      path: info.outputPath("issue-opened-metric-original.png"),
    });

    await Promise.all([a.goto(issuePath), b.goto(issuePath)]);
    await expect(originalButton(a).first()).toBeVisible();
    await expect(originalButton(b).first()).toBeVisible();
    const [{ private: isPrivate }] = await sql`
      insert into work_system_internal.builtin_rdb_settings(workspace_id, private)
      values (${rdb}, true)
      on conflict (workspace_id) do update set private = true
      returning private
    `;
    expect(isPrivate).toBe(true);
    await invoke(peer.request, rdbCommands.leave, { rdbId: rdb });
    const locked = b.locator(
      '[data-slot="shared-thread-card"][data-status="no-access"]',
    );
    await expect(locked.first()).toBeVisible();
    await expect(originalButton(b)).toHaveCount(0);
    await expect(b.getByText(metricPost.body, { exact: true })).toHaveCount(0);
    const revokedRequest = (threadId: string) =>
      peer.request.post("/api/commands/thread.get", { data: { threadId } });
    const [peerOriginal, peerMetricShare] = await Promise.all([
      revokedRequest(metricPost.id),
      revokedRequest(metricShare.id),
    ]);
    expect(peerOriginal.status()).toBe(404);
    expect(peerMetricShare.status()).toBe(404);
    const peerIssue = await invoke(peer.request, c.getThread, {
      threadId: issueShare.id,
    });
    expect(peerIssue.thread).toMatchObject({ id: issueShare.id, source: null });
    await expect(originalButton(a).first()).toBeVisible();
    const ownerIssue = await invoke(owner.request, c.getThread, {
      threadId: issueShare.id,
    });
    expect(ownerIssue.thread.source?.id).toBe(metricPost.id);
    await b.screenshot({
      path: info.outputPath("issue-metric-access-revoked.png"),
    });

    await invoke(owner.request, managementCommands.changeMember, {
      projectId: project.id,
      userId: peerSession.member.id,
      role: null,
    });
    await expect(locked).toHaveCount(0);
    const peerRevokedIssue = await revokedRequest(issueShare.id);
    expect(peerRevokedIssue.status()).toBe(404);
    await expect(originalButton(a).first()).toBeVisible();
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(
        {
          address,
          empty,
          metricSend: metricInput,
          issueSend: issueInput,
          issue,
          openedThreadId: openedThread.thread.id,
          peerOriginal: peerOriginal.status(),
          peerMetricShare: peerMetricShare.status(),
          peerIssueSource: peerIssue.thread.source,
          peerRevokedIssue: peerRevokedIssue.status(),
          ownerIssueSource: ownerIssue.thread.source?.id,
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.all([sql.end(), owner.close(), peer.close()]);
  }
});
