import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { androidDriver, press } from "./catalog";
import { browserHost } from "./host";
import { login } from "./login";
import { test } from "./samples";

test("a reader keeps an earlier reply visible during two arrivals and only marks them read after jumping", async ({
  scenario: s,
  playwright,
  page: browser,
}, info) => {
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  const device = serial ? await androidDriver(serial, s.origin) : undefined;
  const client = await playwright.request.newContext();
  const p = device?.page ?? browser;
  const host = device ? undefined : await browserHost(p, client, s.origin);
  test.setTimeout(101000);
  p.setDefaultTimeout(11000);
  const editor = p.locator("[contenteditable=true][role=textbox]").last();
  const port = p.locator(".m-timeline > .m-scroll");
  const jump = p.getByRole("button", { name: "New replies", exact: true });
  const visible = (body: string) => p.getByText(body, { exact: true }).first();
  const snapshot = async (name: string) => {
    if (device) await writeFile(info.outputPath(`${name}.png`), device.grab());
    else await p.screenshot({ path: info.outputPath(`${name}.png`) });
  };
  const reply = async (body: string) =>
    c.createThread.output.parse(
      await s.guest(c.createThread.name, {
        id: randomUUID(),
        channelId: s.channelId,
        parentThreadId: s.threadId,
        body,
      }),
    );
  const unread = async () =>
    c.followed.output
      .parse(
        await s.owner(c.followed.name, {
          excludePrivateThreads: true,
          excludeRunEvents: true,
        }),
      )
      .find((post) => post.id === s.threadId)?.unreadReplyCount;
  const distance = () =>
    port.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const atEnd = async () => {
    await port.evaluate((el) =>
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" }),
    );
    await expect.poll(distance).toBeLessThan(3);
  };
  const draft = "Reviewing the totals.\n아직 전송 전입니다.";
  try {
    for (const body of [
      "Use figures from last week.",
      "I updated the source query.",
      "Start with the South region.",
      "Check the unassigned orders.",
      "The new campaign begins Friday.",
      "Check the running total.",
      "Include entries from both systems.",
      "First part ready.",
    ])
      await reply(body);
    await s.owner(c.readThread.name, {
      threadId: s.threadId,
      excludePrivateThreads: true,
      excludeRunEvents: true,
    });
    await expect.poll(unread).toBe(0);
    await login(p, s.origin, s.password, s.email);
    await visible("discussion").click();
    await p
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect(visible("First part ready.")).toBeAttached();
    await atEnd();
    if (device) await press(device, editor);
    else {
      await editor.click();
      await p.setViewportSize({ width: 390, height: 480 });
    }
    await editor.fill(draft);
    await expect.poll(distance).toBeLessThan(3);
    await reply("Followed while typing.");
    await expect(visible("Followed while typing.")).toBeInViewport({
      ratio: 1,
    });
    await expect(jump).toHaveCount(0);
    await expect.poll(unread).toBe(0);
    await port.evaluate((el) =>
      el.scrollTo({
        top: Math.floor(el.scrollHeight / 3),
        behavior: "instant",
      }),
    );
    await expect.poll(distance).toBeGreaterThan(100);
    await expect(editor).toBeFocused();
    const leading = "The temperature log is ready.";
    await reply(leading);
    await expect(jump).toBeVisible();
    await snapshot("arriving");
    const gap = await jump.evaluate((el) => {
      const view = el.closest(".m-page")?.querySelector(".m-scroll");
      const field = el.closest(".m-page")?.querySelector(".m-compose-card");
      return {
        upper:
          el.getBoundingClientRect().top -
          (view?.getBoundingClientRect().bottom ?? Infinity),
        lower:
          (field?.getBoundingClientRect().top ?? 0) -
          el.getBoundingClientRect().bottom,
      };
    });
    expect(gap.upper).toBeGreaterThanOrEqual(3);
    expect(gap.lower).toBeGreaterThanOrEqual(11);
    await expect.poll(unread).toBe(1);
    await editor.fill("I'll check with @");
    await expect(p.getByLabel("Mentions").getByText("Mina Kim")).toBeVisible();
    await expect(jump).toBeHidden();
    const last = "Please include the final order.";
    await reply(last);
    await expect(visible(last)).toBeAttached();
    await editor.fill(draft);
    await expect(jump).toBeVisible();
    await expect.poll(unread).toBe(2);
    await expect(visible(leading)).not.toBeInViewport();
    if (device) await press(device, jump);
    else await jump.click();
    await expect(visible(last)).toBeInViewport({ ratio: 1 });
    await expect(jump).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveJSProperty("innerText", draft);
    await expect.poll(unread).toBe(0);
    await snapshot("latest");
    const deliveries = c.listReplies.output.parse(
      await s.guest(c.listReplies.name, { threadId: s.threadId }),
    ).threads;
    expect(deliveries.filter((r) => r.body === last)).toHaveLength(1);
    expect(deliveries.some((r) => r.body.includes("아직 전송 전"))).toBe(false);
    if (host) expect(host.errors).toEqual([]);
  } catch (error) {
    await snapshot("stopped").catch(() => {});
    throw error;
  } finally {
    host?.close();
    await device?.close();
    await client.dispose();
  }
});
