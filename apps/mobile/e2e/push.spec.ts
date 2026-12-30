import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { browserHost } from "./host";
import { login } from "./login";
import { test } from "./samples";

test("a cold tap opens the current reply once and clears banners read by another device", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const client = await playwright.request.newContext();
  const pending: string[] = [];
  const delivered = new Set<string>();
  const requests: boolean[] = [];
  const receipts: string[] = [];
  const views: string[] = [];
  const host = await browserHost(page, client, s.origin, (p) => {
    expect(p.origin).toBe(s.origin);
    expect(p.memberId).toBe(s.memberId);
    if (p.op === "pushVisible") {
      views.push(p.view ?? "missing");
      return true;
    }
    if (p.op === "pushSync") {
      requests.push(Boolean(p.requestPermission));
      return { state: "active" };
    }
    if (p.op === "pushOpen") return pending.length ? { id: pending[0] } : null;
    if (p.op === "pushAck" && p.noticeId === pending[0]) {
      receipts.push(pending.shift() ?? "");
      return true;
    }
    if (p.op === "pushDelivered") return Array.from(delivered);
    if (p.op === "pushRemove") {
      for (const id of p.ids ?? []) delivered.delete(id);
      return true;
    }
    throw Error("Unexpected device request");
  });
  async function createMention(text: string) {
    const note = c.createThread.output.parse(
      await s.guest(c.createThread.name, {
        id: randomUUID(),
        channelId: s.channelId,
        parentThreadId: s.threadId,
        body: `${text} [@Jinsu Choi](member://${s.memberId})`,
      }),
    );
    const list = c.notifications.output.parse(
      await s.owner(c.notifications.name, { filter: "unread" }),
    );
    const item = list.find((n) => n.thread.id === note.id);
    if (!item)
      throw Error("The other member's reply did not create a notification");
    return item;
  }
  const activate = () => host.lifecycle("pushChanged");
  try {
    await login(page, s.origin, s.password, s.email);
    await expect.poll(() => requests).toContain(true);
    const reply = await createMention("A cold-start reply.");
    pending.push(reply.id);
    delivered.add(reply.id);
    await page.reload();
    await expect(page.getByText(/A cold-start reply/).first()).toBeVisible();
    await expect.poll(() => receipts).toEqual([reply.id]);
    await expect.poll(() => views.at(-1)).toBe(`thread:${s.threadId}`);
    await expect
      .poll(
        async () =>
          c.getNotice.output.parse(
            await s.owner(c.getNotice.name, { id: reply.id }),
          ).read,
      )
      .toBe(true);
    await expect.poll(() => delivered.size).toBe(0);
    const previous = host.commands.filter(
      (name) => name === c.getNotice.name,
    ).length;
    await activate();
    await host.lifecycle("pause");
    await host.lifecycle("resume");
    await expect.poll(() => requests.length).toBeGreaterThan(2);
    expect(
      host.commands.filter((name) => name === c.getNotice.name),
    ).toHaveLength(previous);
    await page
      .getByRole("button", { name: "Back", exact: true })
      .first()
      .click();
    await expect.poll(() => views.at(-1)).toBe("");
    const elsewhere = await createMention("Read elsewhere.");
    delivered.add(elsewhere.id);
    await s.owner(c.readNotes.name, { ids: [elsewhere.id] });
    await expect.poll(() => delivered.size).toBe(0);
    const stale = randomUUID();
    pending.push(stale);
    await activate();
    await expect(
      page.getByText("This notification is no longer available."),
    ).toBeVisible();
    await expect.poll(() => receipts).toEqual([reply.id, stale]);
    const live = await createMention("Reconnect at my reply.");
    const lost = host.delayNext(c.getNotice.name);
    pending.push(live.id);
    await activate();
    await expect.poll(() => lost.received).toBe(true);
    lost.reject = true;
    lost.release();
    await expect(
      page.getByText("Couldn’t open the notification."),
    ).toBeVisible();
    expect(receipts).not.toContain(live.id);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText(/Reconnect at my reply/).first()).toBeVisible();
    await expect.poll(() => receipts).toEqual([reply.id, stale, live.id]);
    expect(host.errors).toEqual([]);
  } finally {
    host.close();
    await client.dispose();
  }
});
