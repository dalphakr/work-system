import { expect, type Page, type Route } from "@playwright/test";
import { conversationCommands as chat } from "@work-system/protocol/conversations";
import {
  issueCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the Swift tablet host.");

const checks = "**/api/commands/navigation.checkLocations";
const message = "Can you review the timeline before Friday?";
const discussion = (page: Page, id: string) =>
  page.locator(`[data-conversation-channel="${id}"]:visible`);
const notify = (page: Page, type: string) =>
  page.evaluate((name) => {
    window.dispatchEvent(new Event(name));
  }, type);

// Delay delivery in WebKit, keeping the host's real socket IDs, envelopes,
// read stamps and ordering. Never synthesize a successful permission check.
async function holdMessages(page: Page) {
  await page.addInitScript(() => {
    const held: Event[] = [];
    const hold = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail.type !== "message")
        return;
      event.stopImmediatePropagation();
      held.push(event);
    };
    window.addEventListener("work-system:ipad-event", hold, true);
    window.addEventListener(
      "test:release-messages",
      () => {
        window.removeEventListener("work-system:ipad-event", hold, true);
        for (const event of held.splice(0)) window.dispatchEvent(event);
      },
      { once: true },
    );
  });
}

async function duringCheck(
  page: Page,
  channelId: string,
  trigger: () => Promise<unknown>,
  inspect: () => Promise<void>,
) {
  const gate = Promise.withResolvers<void>();
  const pending: Route[] = [];
  const pause = async (route: Route) => {
    const { locations } = route.request().postDataJSON();
    if (
      locations.some(
        (loc: { kind: string; id: string }) =>
          loc.kind === "channel" && loc.id === channelId,
      )
    ) {
      pending.push(route);
      await gate.promise;
    }
    await route.continue();
  };
  await page.route(checks, pause);
  try {
    await trigger();
    await expect
      .poll(() => pending.length, { timeout: 15000 })
      .toBeGreaterThan(0);
    await inspect();
    gate.resolve();
    const response = await pending.at(-1)?.request().response();
    expect(response?.ok()).toBe(true);
    await response?.finished();
  } finally {
    gate.resolve();
    await page.unroute(checks, pause);
  }
}

test("a verified channel stays mounted through socket readiness, online and a native reconnect", async ({
  page,
  scenario: s,
}) => {
  await holdMessages(page);
  const host = await tablet(page);
  try {
    for (let i = 1; i <= 10; i++)
      await s.owner(chat.createThread.name, {
        channelId: s.channelId,
        body: `Launch checklist item ${i}\nConfirm the deadline with the team.`,
      });
    await connect(page, s);
    await page.getByText("discussion", { exact: true }).first().tap();
    const channel = discussion(page, s.channelId);
    await expect(channel).toContainText(message);
    const editor = channel.locator(
      "[data-ipad-composer] .ProseMirror[contenteditable=true]",
    );
    const draft = "I'll confirm next week's schedule.";
    await editor.fill(draft);
    await page.keyboard.press("ArrowLeft");
    await expect(editor).toBeFocused();
    const original = await editor.elementHandle();
    const list = channel.locator('[data-slot="thread-list"]');
    await list.evaluate((node) => {
      node.scrollTop = -90;
    });
    const top = await list.evaluate((node) => node.scrollTop);
    expect(top).toBeLessThan(0);
    const offset = await original.evaluate((node) => {
      node.addEventListener("blur", () =>
        node.setAttribute("data-blurred", ""),
      );
      return getSelection()?.anchorOffset;
    });
    expect(offset).toBeGreaterThan(0);
    const uninterrupted = async () => {
      await expect(channel).toContainText(message);
      await expect(editor).toHaveText(draft);
      await expect(editor).toBeFocused();
      await expect(
        page.locator('[data-frame] [role="status"]:visible').filter({
          hasText: "Checking access",
        }),
      ).toHaveCount(0);
      expect(
        await original.evaluate((node) => ({
          same:
            node === document.activeElement &&
            !node.hasAttribute("data-blurred"),
          offset: getSelection()?.anchorOffset,
        })),
      ).toEqual({ same: true, offset });
      expect(await list.evaluate((node) => node.scrollTop)).toBeCloseTo(top, 0);
    };
    for (const event of [
      "test:release-messages",
      "online",
      "work-system:ipad-resumed",
    ]) {
      await duringCheck(
        page,
        s.channelId,
        () => notify(page, event),
        uninterrupted,
      );
      await uninterrupted();
    }

    // An unresolved verdict still conceals the pane and offers the normal retry.
    await page.route(checks, (route) => route.fulfill({ status: 500 }), {
      times: 1,
    });
    await notify(page, "online");
    const failure = page.getByRole("alert").filter({
      hasText: "Couldn't verify access.",
    });
    await expect(failure).toBeVisible();
    await expect(channel).toHaveCount(0);
    await failure.getByRole("button", { name: "Try again" }).tap();
    await expect(editor).toHaveText(draft);
  } finally {
    await host.close();
  }
});

test("publishing in a DM and updating an issue in history recheck access without interrupting the active channel", async ({
  page,
  scenario: s,
}) => {
  const host = await tablet(page);
  try {
    const note = chat.createThread.output.parse(
      await s.owner(chat.createThread.name, {
        channelId: s.directId,
        visibility: "private",
        body: "Please check the dates in the invitation.",
      }),
    );
    await connect(page, s);
    await page.goto(`${host.origin}/#/issue/${s.threadId}`);
    await expect(
      page.locator(`[data-conversation-thread="${s.threadId}"]:visible`),
    ).toBeVisible();
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("discussion", { exact: true })
      .first()
      .tap();
    const channel = discussion(page, s.channelId);
    const editor = channel.locator(
      "[data-ipad-composer] .ProseMirror[contenteditable=true]",
    );
    await expect(channel).toContainText(message);
    const draft = "I can review this on Thursday.";
    await editor.fill(draft);
    const writing = async () => {
      await expect(channel).toContainText(message);
      await expect(editor).toBeFocused();
      await expect(editor).toHaveText(draft);
    };
    for (const update of [
      () =>
        s.owner(chat.publishThread.name, {
          threadId: note.id,
          scope: "thread_only",
          includeWorkLogs: false,
        }),
      () =>
        s.owner(issueCommands.update.name, {
          threadId: s.threadId,
          priority: "medium",
        }),
    ]) {
      await duringCheck(page, s.channelId, update, writing);
      await writing();
    }
  } finally {
    await host.close();
  }
});

test("a restored visit and an explicit access change stay masked, and a denied background check removes the channel", async ({
  page,
  scenario: s,
}) => {
  const host = await tablet(page);
  try {
    await s.owner(projects.update.name, {
      projectId: s.projectId,
      visibility: "private",
    });
    await connect(page, {
      origin: s.origin,
      email: s.peerEmail,
      password: s.peerPassword,
    });
    await page.getByText("discussion", { exact: true }).first().tap();
    const channel = discussion(page, s.channelId);
    await expect(channel).toContainText(message);
    const masked = async () => {
      await expect(
        page.locator('[data-frame] [role="status"]:visible').filter({
          hasText: "Checking access",
        }),
      ).toBeVisible();
      await expect(channel).toHaveCount(0);
      await expect(page.getByText(message, { exact: true })).not.toBeVisible();
    };
    await duringCheck(
      page,
      s.channelId,
      () => notify(page, "work-system:history-access-changed"),
      masked,
    );
    await expect(channel).toContainText(message);
    await holdMessages(page);
    await duringCheck(
      page,
      s.channelId,
      () => page.reload({ waitUntil: "domcontentloaded" }),
      masked,
    );
    await expect(channel).toContainText(message);

    // Simulate missed membership events. The actual server verdict must be
    // sufficient even when the conversation refresh has not completed yet.
    await s.owner(projects.changeMember.name, {
      projectId: s.projectId,
      userId: s.peerId,
      role: null,
    });
    const refresh = Promise.withResolvers<void>();
    await page.route(
      /\/(channel\.get|thread\.listInChannel)$/,
      async (route) => {
        await refresh.promise;
        await route.continue().catch(() => {});
      },
    );
    try {
      await duringCheck(
        page,
        s.channelId,
        () => notify(page, "online"),
        async () => {
          await expect(channel).toContainText(message);
        },
      );
      await expect(
        page.getByText("This page doesn't exist or you don't have access."),
      ).toBeVisible();
      await expect(page.locator("[data-conversation-channel]")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(message);
    } finally {
      refresh.resolve();
    }
  } finally {
    await host.close();
  }
});
