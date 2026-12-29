import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import {
  cloudAgentCommands as agents,
  cloudAgentRequestCommands as cards,
  cloudAgentRuntimeCommands as runtime,
} from "@work-system/protocol/cloud-agents";
import { conversationCommands as chat } from "@work-system/protocol/conversations";
import { type Scenario, test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Build the Swift tablet test host on macOS.",
);

// Only the external service is scripted. Exchange a real one-time code with
// the isolated workspace, without either member's cookies or a provider key.
async function connectDot({ origin, owner }: Scenario) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected a loopback workspace.");
  const issued = agents.create.output.parse(
    await owner(agents.create.name, {
      alias: "Dot",
      service: "chatgpt_dot",
    }),
  );
  async function call<T>(
    command: { name: string; output: { parse(value: unknown): T } },
    data: object,
    credential?: string,
  ) {
    const response = await fetch(`${origin}/api/commands/${command.name}`, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
      body: JSON.stringify(data),
    });
    expect(response.status, command.name).toBe(200);
    return command.output.parse(await response.json());
  }
  const { agent, credential } = await call(runtime.connect, {
    code: issued.connection.code,
  });
  expect(agent.id).toBe(issued.agent.id);
  return {
    id: agent.id,
    mentions: async () =>
      (await call(runtime.listMentions, {}, credential)).mentions,
    context: (requestId: string) =>
      call(runtime.getMentionContext, { requestId }, credential),
    reply: (requestId: string, parentThreadId: string, body: string) =>
      call(
        chat.replyToAgentMention,
        { requestId, parentThreadId, body },
        credential,
      ),
    archive: (requestId: string, parentThreadId: string, channelId: string) =>
      call(
        runtime.requestAction,
        {
          id: randomUUID(),
          requestId,
          parentThreadId,
          body: "Please confirm whether we should archive this channel.",
          reason: "The campaign has ended and the report is ready.",
          action: { kind: "channel.archive", channelId },
        },
        credential,
      ),
  };
}

const discussion = (page: Page) =>
  page.locator("[data-conversation-thread]:visible").last();
const composer = (page: Page) =>
  discussion(page).locator("[data-ipad-composer]");
const editor = (page: Page) =>
  composer(page).locator('.ProseMirror[contenteditable="true"]');

async function send(page: Page, form = composer(page)) {
  const saved = page.waitForResponse((r) =>
    r.url().endsWith(`/${chat.createThread.name}`),
  );
  await form.getByRole("button", { name: "Send", exact: true }).tap();
  const response = await saved;
  expect(response.status()).toBe(200);
  return chat.createThread.output.parse(await response.json());
}

async function ask(
  page: Page,
  agent: Awaited<ReturnType<typeof connectDot>>,
  authorId: string,
  text: string,
) {
  await editor(page).tap();
  await editor(page).fill("@Do");
  await composer(page)
    .locator('[data-slot="mention-agent"]')
    .filter({ hasText: "Dot" })
    .tap();
  await expect(editor(page).locator("[data-agent-mention]")).toHaveText("@Dot");
  await page.keyboard.insertText(` ${text}`);
  const post = await send(page);
  expect(post.body).toContain(`agent://${agent.id}`);
  expect(post.body).toContain(text);
  const pending = await agent.mentions();
  expect(pending).toMatchObject([
    { threadId: post.id, mentionedBy: { id: authorId } },
  ]);
  const [mention] = pending;
  if (!mention) throw Error("No pending mention.");
  return mention.requestId;
}

test("the tablet keeps a private branch out of a live Cloud Agent conversation", async ({
  page,
  scenario,
}, info) => {
  const host = await tablet(page);
  try {
    const dot = await connectDot(scenario);
    await connect(page, scenario);
    await page.goto(`${host.origin}/#/agents`);
    const settings = page.locator("[data-ipad-cloud]:visible");
    await expect(
      settings.locator('[data-slot="cloud-agent"][data-state="connected"]'),
    ).toContainText("Dot");
    await expect(settings).not.toContainText(
      /Local agents|Install Codex|Set up agent/,
    );

    const threadId = scenario.timelineId;
    const url = `${host.origin}/#/thread/${threadId}`;
    await page.goto(url);
    const privacy = composer(page).getByRole("checkbox", {
      name: "Private",
      exact: true,
    });
    await editor(page).tap();
    await page.keyboard.press("Meta+Shift+a");
    await expect(
      composer(page).locator('[data-slot="composer-writing-controls"]'),
    ).toHaveCount(0);
    await privacy.tap();
    await expect(privacy).toBeChecked();
    await editor(page).tap();
    await editor(page).fill("@");
    await expect(
      composer(page).getByRole("option", { name: /Mina Kim/ }),
    ).toBeVisible();
    await expect(
      composer(page).locator('[data-slot="mention-agent"]'),
    ).toHaveCount(0);
    const note = "Check the revised budget with Mina before sharing.";
    await editor(page).fill(note);
    const hidden = await send(page);
    expect(hidden).toMatchObject({
      isPrivate: true,
      parentThreadId: threadId,
      body: note,
    });
    await expect(privacy).not.toBeChecked();

    const question = "Where is the launch report?";
    const requestId = await ask(page, dot, scenario.memberId, question);
    const input = await dot.context(requestId);
    expect(input.context).toContain(question);
    expect(input.context).not.toContain(note);
    expect(input.replyTargets).toContainEqual({
      parentThreadId: threadId,
      position: "same_discussion",
    });
    const answer = "The launch report is in the project folder.";
    const reply = await dot.reply(requestId, threadId, answer);
    await expect(
      discussion(page).getByText(answer, { exact: true }),
    ).toBeVisible({ timeout: 15000 });
    expect(await dot.mentions()).toEqual([]);
    const shared = chat.listReplies.output.parse(
      await scenario.guest(chat.listReplies.name, { threadId }),
    );
    expect(shared.threads).toHaveLength(2);
    expect(shared.threads.filter((t) => t.id === reply.id)).toMatchObject([
      {
        authorCloudAgent: { id: dot.id },
        parentThreadId: threadId,
        body: answer,
        isPrivate: false,
      },
    ]);
    expect(
      shared.threads.some((t) => t.id === hidden.id || t.body.includes(note)),
    ).toBe(false);
    await expect(
      scenario.guest(chat.getThread.name, { threadId: hidden.id }),
    ).rejects.toThrow(/returned (403|404)/);
    await page.screenshot({
      path: info.outputPath("cloud-reply.png"),
      animations: "disabled",
    });

    await page.goto(`${host.origin}/#/thread/${hidden.id}`);
    await expect(privacy).toBeChecked();
    await expect(privacy).toBeDisabled();
    const followup = "Review the cost breakdown on Thursday.";
    await editor(page).fill(followup);
    const nested = await send(page);
    expect(nested).toMatchObject({
      parentThreadId: hidden.id,
      isPrivate: true,
    });
    await page.reload();
    await expect(
      discussion(page).getByText(followup, { exact: true }),
    ).toBeVisible();
    await expect(discussion(page)).not.toContainText(
      /Write with AI|Resume agent/,
    );
    await expect(
      scenario.guest(chat.getThread.name, { threadId: nested.id }),
    ).rejects.toThrow(/returned (403|404)/);
    await page.screenshot({
      path: info.outputPath("private-branch.png"),
      animations: "disabled",
    });
  } finally {
    await host.close();
  }
});

test("two signed-in tablets see the same Cloud Agent decisions and only the channel manager can answer", async ({
  page,
  browser,
  scenario,
}, info) => {
  const peer = await browser.newPage({
    viewport: page.viewportSize(),
    isMobile: true,
    hasTouch: true,
  });
  const host = await tablet(page);
  try {
    const other = await tablet(peer);
    try {
      const dot = await connectDot(scenario);
      await connect(page, scenario);
      await connect(peer, {
        origin: scenario.origin,
        email: scenario.peerEmail,
        password: scenario.peerPassword,
      });
      const threadId = scenario.timelineId;
      for (const [client, origin] of [
        [page, host.origin],
        [peer, other.origin],
      ] as const) {
        await client.goto(`${origin}/#/thread/${threadId}`);
        await expect(editor(client)).toBeVisible();
      }

      for (const choice of ["Deny", "Allow"] as const) {
        const name = choice === "Deny" ? "launch-planning" : "spring-recap";
        const channel = chat.createChannel.output.parse(
          await scenario.owner(chat.createChannel.name, { name }),
        );
        const requestId = await ask(
          peer,
          dot,
          scenario.peerId,
          `Can we archive #${name}?`,
        );
        const asked = await dot.archive(requestId, threadId, channel.id);
        expect(asked.status).toBe("pending");
        const card = (client: Page) =>
          discussion(client).locator(`[data-request-id="${asked.id}"]`);
        const manager = card(page);
        const reader = card(peer);
        await expect(manager).toContainText(`Archive #${name}?`, {
          timeout: 15000,
        });
        await expect(reader).toContainText(
          `Waiting for a member who can manage #${name}.`,
          { timeout: 15000 },
        );
        await expect(
          reader.getByRole("button", { name: /^(Allow|Deny)$/ }),
        ).toHaveCount(0);
        await expect(
          scenario.guest(cards.respond.name, {
            id: asked.id,
            decision: "allow",
          }),
        ).rejects.toThrow(/returned 403/);
        const action = manager.getByRole("button", {
          name: choice,
          exact: true,
        });
        await action.scrollIntoViewIfNeeded();
        if (choice === "Allow")
          await page.screenshot({
            path: info.outputPath("cloud-approval.png"),
            animations: "disabled",
          });
        await action.tap();
        const allowed = choice === "Allow";
        const outcome = `${allowed ? "Allowed" : "Denied"} by Jinsu Choi`;
        for (const view of [manager, reader]) {
          await expect(view).toContainText(outcome, { timeout: 15000 });
          await expect(
            view.getByRole("button", { name: /^(Allow|Deny)$/ }),
          ).toHaveCount(0);
        }
        const decision = cards.get.output.parse(
          await scenario.guest(cards.get.name, { threadId: asked.threadId }),
        );
        expect(decision.request).toMatchObject({
          id: asked.id,
          requestedBy: "Anna Park",
          respondedBy: "Jinsu Choi",
          status: allowed ? "allowed" : "denied",
          failure: null,
        });
        const saved = chat.getChannel.output.parse(
          await scenario.owner(chat.getChannel.name, { channelId: channel.id }),
        );
        expect(saved.archived).toBe(allowed);
        expect(await dot.mentions()).toEqual([]);
      }
    } finally {
      await other.close();
    }
  } finally {
    await host.close();
    await peer.close();
  }
});

test("switching members on the same iPad isolates private roots, drafts and saved tabs", async ({
  page,
  scenario,
}, info) => {
  page.setDefaultTimeout(12000);
  const host = await tablet(page);
  try {
    await connect(page, scenario);
    const channel = page.locator(
      `[data-conversation-channel="${scenario.channelId}"]:visible`,
    );
    const form = channel.locator("[data-ipad-composer]");
    const message = "Verify the campaign forecast before publishing.";
    const draft = "Ask Mina whether the forecast includes returns.";
    const menu = page.getByRole("button", {
      name: "Workspace menu",
      exact: true,
    });
    await page.getByText("discussion", { exact: true }).first().tap();
    await form.locator('.ProseMirror[contenteditable="true"]').fill(message);
    await form.getByRole("checkbox", { name: "Private", exact: true }).tap();
    const root = await send(page, form);
    expect(root).toMatchObject({
      authorId: scenario.memberId,
      isPrivate: true,
      parentThreadId: null,
      body: message,
    });
    const privateUrl = `${host.origin}/#/thread/${root.id}`;
    await page.goto(privateUrl);
    await editor(page).fill(draft);
    await page.reload();
    await expect(editor(page)).toHaveText(draft);

    // Keep the original iPad profile and storage while adding the peer.
    await menu.tap();
    await page.getByRole("menuitem", { name: "Add workspace" }).tap();
    await connect(page, {
      origin: scenario.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await page.getByText("discussion", { exact: true }).first().tap();
    await expect(channel).toContainText("Redesign the client dashboard");
    const body = page.locator("body");
    await expect(body).not.toContainText(message);
    await expect(body).not.toContainText(draft);
    await page.goto(privateUrl);
    await expect(
      page
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(body).not.toContainText(message);
    await expect(body).not.toContainText(draft);
    await page.screenshot({
      path: info.outputPath("private-access-denied.png"),
      animations: "disabled",
    });

    await menu.tap();
    const restored = page.waitForResponse(
      (r) => r.url().endsWith("/me.get") && r.ok(),
    );
    await page.getByRole("menuitem").filter({ hasText: scenario.email }).tap();
    expect(await (await restored).json()).toMatchObject({
      member: { id: scenario.memberId },
    });
    await expect(menu).toBeVisible();
    await page.goto(privateUrl);
    await expect(discussion(page)).toContainText(message);
    await expect(editor(page)).toHaveText(draft);
    await expect(
      composer(page).getByRole("checkbox", { name: "Private", exact: true }),
    ).toBeChecked();
  } finally {
    await host.close();
  }
});
