import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands as settings } from "@work-system/protocol/account-settings";
import { cloudAgentCommands as agents } from "@work-system/protocol/cloud-agents";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";

async function connectDot(request: APIRequestContext, workspaceURL: string) {
  const issued = await invoke(request, agents.create, {
    service: "chatgpt_dot",
    alias: "Dot",
  });
  const exchanged = await fetch(
    `${workspaceURL}/api/commands/cloudAgent.connect`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: issued.connection.code }),
    },
  );
  expect(exchanged.status).toBe(200);
  const { credential } = await exchanged.json();
  const asAgent = async (name: string, input: unknown) => {
    const response = await fetch(`${workspaceURL}/api/commands/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify(input),
    });
    expect(response.status, name).toBe(200);
    return response.json();
  };
  return { agent: issued.agent, asAgent };
}

// P-249 in the conversation screens: the mention menu lists a connected cloud
// Agent where it can be called and tells why it can't elsewhere (01 I-08), its
// posts carry the Agent badge (T-07), the channel's Members list shows it
// apart from people, and the DM preview names it.
test("cloud agents in the mention menu, authors, members and the DM preview (P-249)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const session = await invoke(owner.request, account.getSession, {});
    const peerSession = await invoke(peer.request, account.getSession, {});
    const { asAgent } = await connectDot(owner.request, workspaceURL);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Launch",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const withPeer = await invoke(owner.request, c.openDirect, {
      memberId: peerSession.member.id,
    });
    const ownSelf = (await invoke(owner.request, c.listDirect, {})).find(
      (room) => room.type === "self",
    );
    if (!ownSelf) throw new Error("Expected the self chat.");
    // The peer's own chat opens like any conversation.
    await invoke(peer.request, c.openDirect, {
      memberId: peerSession.member.id,
    });
    await invoke(owner.request, c.createThread, {
      channelId: withPeer.id,
      body: "Hello",
    });

    const shot = async (page: Page, name: string, widths = [1424]) => {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: info.outputPath(`${name}-${width}.png`),
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1424, height: 900 });
    };
    const sidebarChannel = (page: Page, name: string) =>
      page
        .getByRole("navigation", { name: "Home", exact: true })
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: name });
    const menu = (page: Page) =>
      page.getByRole("listbox", { name: "Mention someone" });
    const expectBlocked = async (page: Page, reason: string) => {
      const agent = menu(page).getByRole("option", { name: /Dot/ }).first();
      await expect(agent).toHaveAttribute("aria-disabled", "true");
      await expect(menu(page).getByText(reason)).toHaveCount(0);
      await agent.hover();
      const tooltip = page.getByRole("tooltip").filter({ hasText: reason });
      await expect(tooltip).toBeVisible();
      await expect(agent).toHaveAccessibleDescription(reason);
      await page.mouse.move(2, 2);
      await expect(tooltip).toBeHidden();
    };
    // The self chat's composer is named after its placeholder, so this takes
    // the open frame's editor at the bottom.
    const composer = (page: Page) =>
      page.locator('[contenteditable="true"]').filter({ visible: true }).last();

    // A public channel lists Dot under Agents and inserts an agent:// chip.
    const A = await owner.newPage();
    await A.goto("/");
    await sidebarChannel(A, "Launch").click();
    await composer(A).click();
    await A.keyboard.type("@Do");
    const option = menu(A).locator('[data-slot="mention-agent"]');
    await expect(option).toHaveCount(1);
    await expect(option).toContainText("Dot");
    await expect(menu(A).getByText("Agents", { exact: true })).toBeVisible();
    await shot(A, "01-channel-mention-menu", [1424, 710, 480]);
    await option.click();
    const draftChip = composer(A).locator(
      "span.work-markdown-mention[data-agent-mention]",
    );
    await expect(draftChip).toHaveText("@Dot");
    const channelUrl = A.url();
    await draftChip.click();
    await expect(draftChip).toBeVisible();
    await expect(A.getByText("Link address", { exact: true })).toHaveCount(0);
    expect(A.url()).toBe(channelUrl);
    await shot(A, "01b-draft-agent-chip", [1424, 710, 480]);
    await A.keyboard.press("End");
    await A.keyboard.type("please summarize the launch");
    await A.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await asAgent("cloudAgent.listMentions", {})).mentions.length,
      )
      .toBe(1);
    const chip = A.locator(
      '[data-slot="thread-row"]:not([data-sending]) .work-markdown-mention[data-agent-mention]',
    );
    await expect(chip).toHaveText("@Dot");
    await shot(A, "02-posted-agent-chip");

    // The Agent's own post shows its alias with the Agent badge to the peer.
    await asAgent("thread.create", {
      channelId: channel.id,
      body: "Launch summary from Dot",
    });
    const B = await peer.newPage();
    await B.goto("/");
    await sidebarChannel(B, "Launch").click();
    const agentPost = B.locator("article, [data-slot=thread-row], li")
      .filter({ hasText: "Launch summary from Dot" })
      .first();
    await expect(agentPost).toBeVisible();
    await expect(agentPost.getByText("Agent", { exact: true })).toBeVisible();
    await shot(B, "03-agent-author", [1424, 710, 480]);

    const {
      mentions: [mention],
    } = await asAgent("cloudAgent.listMentions", {});
    const dotReply = await asAgent("thread.replyToAgentMention", {
      requestId: mention.requestId,
      body: "I am Dot, replying as the connected agent.",
    });
    const parentThreadId = dotReply.parentThreadId;
    expect(typeof parentThreadId).toBe("string");
    expect(dotReply.authorId).toBe(session.member.id);
    await invoke(owner.request, c.createThread, {
      parentThreadId,
      body: "A private note that must not affect the peer’s reply activity",
      visibility: "private",
    });
    const parentPost = (
      await invoke(peer.request, c.getThread, {
        threadId: parentThreadId,
      })
    ).thread;
    expect(parentPost.replyCount).toBe(1);
    expect(parentPost.replyAuthors).toMatchObject([
      {
        authorAgent: "Dot",
        authorCloudAgent: { id: dotReply.authorCloudAgent.id },
      },
    ]);
    const mentionsRow = B.locator('[data-slot="thread-row"]').filter({
      hasText: "please summarize the launch",
    });
    const dotStack = mentionsRow
      .getByRole("button", { name: /^1 reply(?:, unread)?$/ })
      .locator('[data-slot="replier-stack"]');
    await expect(dotStack.locator('[aria-label="Dot"]')).toBeVisible();
    await expect(
      dotStack.locator(`[aria-label="${session.member.name}"]`),
    ).toHaveCount(0);
    await shot(B, "03b-real-dot-reply", [1424, 710, 480]);

    // Members counts people only and lists the auto-joined Agent apart.
    await B.getByRole("button", { name: "2 members" }).click();
    const members = B.locator('[data-slot="members-dialog"]');
    await expect(members.locator('[data-slot="dialog-title"]')).toHaveText(
      "Members 2",
    );
    await expect(members.getByText("Agents", { exact: true })).toBeVisible();
    await expect(members.getByText("Dot", { exact: true })).toBeVisible();
    await shot(B, "04-members-agents");
    await B.keyboard.press("Escape");

    // A Private post can't call Agents and says why.
    await composer(A).click();
    await A.getByRole("checkbox", { name: "Private", exact: true })
      .first()
      .click();
    await composer(A).click();
    await A.keyboard.type("@");
    await expectBlocked(A, "Cloud agents can't read private posts.");
    await shot(A, "05-private-post-menu");
    await A.keyboard.press("Escape");

    // A DM says why no Agent can be chosen.
    await A.getByRole("button", { name: /^DM/ }).click();
    const dms = A.getByRole("navigation", {
      name: "Direct messages",
      exact: true,
    }).locator('[data-slot="dm-menu-item"]');
    await dms.filter({ hasText: "Invited Member" }).click();
    await composer(A).click();
    await A.keyboard.type("@");
    await expectBlocked(A, "Cloud agents can't be called in direct messages.");
    await shot(A, "06-dm-menu");
    await A.keyboard.press("Escape");

    // The connector's self chat: the Agent's post previews as "Dot: …".
    await asAgent("thread.create", {
      channelId: ownSelf.id,
      body: "Reminder from Dot",
    });
    await expect(
      dms.filter({ hasText: session.member.name }).first(),
    ).toContainText("Dot: Reminder from Dot");
    await dms.filter({ hasText: session.member.name }).first().click();
    // The Agent's posts aren't the connector's own posts in Sent either.
    const sent = JSON.stringify(await invoke(owner.request, c.sent, {}));
    expect(sent).toContain("please summarize the launch");
    expect(sent).not.toContain("Launch summary from Dot");
    expect(sent).not.toContain("Reminder from Dot");
    await composer(A).click();
    await A.keyboard.type("@");
    await expect(
      menu(A).locator('[data-slot="mention-agent"]').filter({ hasText: "Dot" }),
    ).toBeVisible();
    await shot(A, "07-self-chat-menu");
    await A.keyboard.press("Escape");

    // Another member's self chat lists Dot dimmed with the reason.
    await B.getByRole("button", { name: /^DM/ }).click();
    await B.getByRole("navigation", { name: "Direct messages", exact: true })
      .locator('[data-slot="dm-menu-item"]')
      .filter({ hasText: "(you)" })
      .click();
    await composer(B).click();
    await B.keyboard.type("@");
    await expectBlocked(
      B,
      "Only cloud agents you connected can be called here.",
    );
    await shot(B, "08-self-others-menu");
  } finally {
    await owner.close();
    await peer.close();
  }
});

test("P250 thread detail separates root reactions from reply actions (01 T-05, T-06, T-07, T-31, T-45)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1282, height: 720 },
    deviceScaleFactor: 2,
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    await invoke(peer.request, settings.profile, { name: "Member" });
    const { agent, asAgent } = await connectDot(owner.request, workspaceURL);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "P250 acceptance",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const answer = "P250-DOT-1208-R2-2328";
    const post = await invoke(peer.request, c.createThread, {
      channelId: channel.id,
      body: `[@Dot](agent://${agent.id}) 이 새 스레드의 답글에 확인 문구 ${answer}를 그대로 남겨 주세요.`,
    });
    const { mentions } = await asAgent("cloudAgent.listMentions", {});
    expect(mentions).toHaveLength(1);
    await asAgent("thread.replyToAgentMention", {
      requestId: mentions[0].requestId,
      body: answer,
    });
    await invoke(owner.request, c.addReaction, {
      threadId: post.id,
      emoji: "👍",
    });

    const page = await owner.newPage();
    await page.goto(`/#/channel/${channel.id}`);
    const feedRow = page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "이 새 스레드의 답글에" });
    const detailLink = feedRow.getByRole("link", {
      name: "Open thread details",
      exact: true,
    });
    await detailLink.click({ button: "right" });
    await chooseOpenPlacement(page, "Split view");
    const detail = page.locator(`[data-conversation-thread="${post.id}"]`);
    const root = detail.locator('[data-slot="root-post"]');
    const reactions = root.locator('[data-slot="root-post-reactions"]');
    const reply = detail
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: answer });
    await expect(root.getByText("Member", { exact: true })).toBeVisible();
    await expect(root.locator("[data-agent-mention]")).toHaveText("@Dot");
    await expect(reply.getByText("Agent", { exact: true })).toBeVisible();
    await reply.hover();
    const frame = detail.locator('[data-slot="thread-screen"]');
    const bounds = await frame.boundingBox();
    if (!bounds) throw new Error("Expected the thread detail frame.");
    expect(Math.abs(bounds.width - 487)).toBeLessThanOrEqual(3);
    await page.screenshot({
      path: info.outputPath("p250-detail-487.png"),
      animations: "disabled",
      clip: { ...bounds, height: 424 },
    });

    await expect(reactions.getByRole("button")).toHaveCount(2);
    await expect(
      reactions.getByRole("button", { name: "👍 1", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      reactions.getByRole("button", { name: "Add reaction" }),
    ).toBeVisible();
    // This fixture creates a workspace channel, outside a project (CS-12).
    await expect(root.getByRole("tab", { name: /^Issues/ })).toHaveCount(0);
    for (const label of ["Replies 1", "Shares 0", "Files 0"]) {
      await expect(root.getByRole("tab", { name: label })).toBeVisible();
    }
    await expect(root.getByRole("tab", { name: "Replies 1" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(reply.getByText("Dot", { exact: true })).toBeVisible();
    await expect(
      reply.getByRole("button", { name: "Add reaction" }),
    ).toBeVisible();
    await expect(
      reply.getByRole("button", { name: "Reply", exact: true }),
    ).toBeVisible();
    const replyShare = reply.getByRole("button", { name: "Share, 0 shares" });
    await expect(replyShare.locator("svg")).toBeVisible();
    await expect(replyShare).toHaveText("");
    const shareDialog = page.getByRole("dialog", { name: "Share thread" });
    const menuShare = page.getByRole("menuitem", {
      name: /^Share(?:\s|$)/,
    });
    await detail
      .getByRole("button", { name: "Thread actions", exact: true })
      .click();
    await menuShare.click();
    await expect(shareDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shareDialog).toBeHidden();
    await root.click({ button: "right", position: { x: 12, y: 16 } });
    await menuShare.click();
    await expect(shareDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shareDialog).toBeHidden();
    await replyShare.click();
    await expect(shareDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shareDialog).toBeHidden();
    await detail
      .getByRole("button", { name: "Thread actions", exact: true })
      .click();
    await chooseOpenPlacement(page, "New tab");
    await expect(page.locator(".ws-pane:visible")).toHaveCount(1);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(replyShare).toBeInViewport();
      await page.screenshot({
        path: info.outputPath(`p250-detail-${width}.png`),
      });
    }

    await page.setViewportSize({ width: 1424, height: 850 });
    for (const [placement, slot] of [
      ["Floating tab", "floating-tab-dialog"],
      ["Drawer", "drawer-tab"],
    ] as const) {
      await page.goto(`/#/channel/${channel.id}`);
      await detailLink.click({ button: "right" });
      await chooseOpenPlacement(page, placement);
      const overlay = page.locator(`[data-slot="${slot}"]`);
      await expect(
        overlay
          .locator('[data-slot="root-post-reactions"]')
          .getByRole("button"),
      ).toHaveCount(2);
      await expect(
        overlay.getByRole("button", { name: "Share, 0 shares" }),
      ).toHaveText("");
      await expect(
        overlay.getByRole("button", { name: "Thread actions", exact: true }),
      ).toBeVisible();
      await overlay.screenshot({
        animations: "disabled",
        path: info.outputPath(`p250-detail-${slot}.png`),
      });
      await overlay.getByRole("button", { name: "Close", exact: true }).click();
      await expect(overlay).toBeHidden();
    }
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});
