import { expect, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { managementCommands as projects } from "@work-system/protocol/projects";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Requires the iPad host.");

const conversation = (page: Page) =>
  page.locator("[data-conversation-thread]:visible").last();
const writer = (page: Page) =>
  conversation(page).locator(
    "[data-ipad-composer] .ProseMirror[contenteditable=true]",
  );
const privacy = (page: Page) =>
  conversation(page).getByRole("checkbox", { name: "Private", exact: true });
const notice = (page: Page) =>
  conversation(page)
    .getByRole("alert")
    .filter({ hasText: "Couldn't refresh this thread." });

test("an offline reply keeps its private audience if a second device publishes the parent", async ({
  page,
  scenario: s,
}, info) => {
  const host = await tablet(page);
  try {
    const root = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body: "Recheck the forecast with Mina.",
        visibility: "private",
      }),
    );
    await connect(page, s);
    const url = host.origin + "/#/thread/" + root.id;
    await page.goto(url);
    const discussion = conversation(page),
      editor = writer(page),
      locked = privacy(page);
    await expect(locked).toBeChecked();
    await expect(locked).toBeDisabled();
    const text = "이 수치는 내 메모에만 남겨둘게요.";
    await page.setViewportSize({ width: 834, height: 822 });
    await editor.tap();
    await editor.fill(text);
    await expect(editor).toBeFocused();
    const node = await editor.elementHandle();
    const caret = () =>
      editor.evaluate((el) => {
        const selection = getSelection();
        return el.contains(selection?.anchorNode ?? null)
          ? selection?.anchorOffset
          : null;
      });
    await page.keyboard.press("ArrowLeft");
    const position = await caret();
    expect(position).toBeGreaterThan(0);
    let writes = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/thread.create")) writes++;
    });
    await page.context().setOffline(true);
    // WebKit loses its network while the native listener is still delivering events.
    await s.guest(c.createThread.name, {
      channelId: s.channelId,
      body: "I sent the updated schedule.",
    });
    const alert = notice(page);
    await expect(alert).toHaveCount(1, { timeout: 13000 });
    await expect(discussion).toContainText(root.body);
    await expect(editor).toBeFocused();
    expect(await node.evaluate((el) => el.isConnected)).toBe(true);
    await expect(locked).toBeChecked();
    await expect(locked).toBeDisabled();
    await page.screenshot({ path: info.outputPath("refresh-834.png") });
    const retry = alert.getByRole("button", { name: "Try again" });
    const refresh = page.waitForRequest(
      /\/(thread\.get|channel\.get|thread\.listReplies)$/,
    );
    await retry.tap();
    await refresh;
    await expect(alert).toHaveCount(1);
    await expect(editor).toHaveText(text);
    expect(await caret()).toBe(position);
    await page.setViewportSize({ width: 480, height: 532 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(editor).toBeInViewport();
    await expect(retry).toBeInViewport();
    const parent = discussion.getByText(root.body, { exact: true }).first();
    await expect(parent).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        parent.evaluate((p) => {
          const box = p.getBoundingClientRect();
          const bounds = p
            .closest('[data-slot="thread-screen-body"]')
            ?.getBoundingClientRect();
          return (
            !!bounds && box.top >= bounds.top && box.bottom <= bounds.bottom
          );
        }),
      )
      .toBe(true);
    await page.screenshot({
      path: info.outputPath("refresh-480.png"),
      animations: "disabled",
    });
    await s.owner(c.publishThread.name, {
      threadId: root.id,
      scope: "thread_only",
      includeWorkLogs: false,
    });
    await s.guest(c.createThread.name, {
      parentThreadId: root.id,
      body: "Please share the delivery window.",
    });
    await page.context().setOffline(false);
    await expect(locked).toBeEnabled({ timeout: 18000 });
    await expect(locked).toBeChecked();
    await expect(alert).toHaveCount(0);
    await expect(editor).toHaveText(text);
    await expect(discussion).toContainText("Please share the delivery window.");
    expect(writes).toBe(0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(locked).toBeChecked();
    await expect(editor).toHaveText(text);
    await expect(
      discussion.getByRole("checkbox", { name: /Send to channel/ }),
    ).not.toBeChecked();
    const req = page.waitForRequest((r) => r.url().endsWith("/thread.create"));
    await discussion
      .locator("[data-ipad-composer]")
      .getByRole("button", { name: "Send", exact: true })
      .tap();
    const sent = await req;
    expect(sent.postDataJSON()).toMatchObject({
      visibility: "private",
      sendToChannel: false,
    });
    expect((await sent.response())?.ok()).toBe(true);
    const list = async (read: typeof s.owner) =>
      c.listReplies.output.parse(
        await read(c.listReplies.name, { threadId: root.id }),
      ).threads;
    expect((await list(s.owner)).filter((r) => r.body === text)).toHaveLength(
      1,
    );
    expect(await list(s.guest)).toHaveLength(1);
    expect(writes).toBe(1);
  } finally {
    await page
      .context()
      .setOffline(false)
      .catch(() => {});
    await host.close();
  }
});

test("a real membership loss removes a previously open discussion after an outage", async ({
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
    await page.goto(host.origin + "/#/thread/" + s.threadId);
    const draft = "Private reminder before release";
    const editor = writer(page);
    await editor.fill(draft);
    await privacy(page).tap();
    await expect(privacy(page)).toBeChecked();
    await page.context().setOffline(true);
    await s.owner(c.createThread.name, {
      channelId: s.channelId,
      body: "Status updated.",
    });
    await expect(notice(page)).toBeVisible({ timeout: 13000 });
    await expect(editor).toHaveText(draft);
    await s.owner(projects.changeMember.name, {
      projectId: s.projectId,
      userId: s.peerId,
      role: null,
    });
    await expect(
      s.guest(c.getThread.name, { threadId: s.threadId }),
    ).rejects.toThrow(/40[34]/);
    await page.context().setOffline(false);
    await expect(editor).toHaveCount(0, { timeout: 18000 });
    await expect(page.locator("body")).not.toContainText(draft);
    await expect(page.locator("body")).not.toContainText(
      "The table can stay above",
    );
    await expect(notice(page)).toHaveCount(0);
  } finally {
    await page
      .context()
      .setOffline(false)
      .catch(() => {});
    await host.close();
  }
});

test("retry refreshes only the interrupted channel read and preserves its editor", async ({
  page,
  scenario: s,
}) => {
  const host = await tablet(page);
  try {
    await connect(page, s);
    await page.getByText("discussion", { exact: true }).first().tap();
    const channel = page.locator(
      `[data-conversation-channel="${s.channelId}"]:visible`,
    );
    const input = channel.locator(
      "[data-ipad-composer] .ProseMirror[contenteditable=true]",
    );
    await expect(channel).toContainText("Can you review the timeline");
    const draft = "Revisit terms after the check-in.";
    await input.fill(draft);
    await channel.getByRole("checkbox", { name: "Private", exact: true }).tap();
    let down = true,
      reads = 0,
      writes = 0;
    const message = "The delivery is now confirmed.";
    await page.route("**/api/commands/thread.listInChannel", async (route) => {
      reads++;
      if (down) await route.abort("internetdisconnected");
      else await route.continue();
    });
    page.on("request", (r) => {
      if (r.url().endsWith("/thread.create")) writes++;
    });
    await s.guest(c.createThread.name, {
      channelId: s.channelId,
      body: message,
    });
    const inline = channel
      .getByRole("alert")
      .filter({ hasText: "Couldn't refresh messages." });
    await expect(inline).toHaveCount(1, { timeout: 17000 });
    await expect(input).toHaveText(draft);
    await expect(channel).not.toContainText(message);
    const before = reads;
    down = false;
    const retry = inline.getByRole("button", { name: "Try again" });
    await retry.focus();
    await retry.press("Enter");
    await expect(channel).toContainText(message);
    await expect(inline).toHaveCount(0);
    expect(reads).toBeGreaterThan(before);
    await expect(input).toHaveText(draft);
    await expect(
      channel.getByRole("checkbox", { name: "Private", exact: true }),
    ).toBeChecked();
    expect(writes).toBe(0);
  } finally {
    await host.close();
  }
});
