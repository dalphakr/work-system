import { writeFile } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { androidDriver, press } from "./catalog";
import { browserHost } from "./host";
import { login } from "./login";
import { test } from "./samples";

test("switching the reaction list does not vote and the picker changes only my own reaction", async ({
  scenario: s,
  playwright,
  page: browser,
}, info) => {
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  const device = serial ? await androidDriver(serial, s.origin) : undefined;
  const client = await playwright.request.newContext();
  const p = device?.page ?? browser;
  const host = device ? undefined : await browserHost(p, client, s.origin);
  const snap = async (key: string) => {
    const path = info.outputPath(`${key}.png`);
    if (device) {
      await p.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await writeFile(path, device.grab());
    } else await p.screenshot({ path });
  };
  p.setDefaultTimeout(9600);
  const fromPeer = async () =>
    c.listReactions.output.parse(
      await s.guest(c.listReactions.name, { threadId: s.threadId }),
    );
  const sheet = p.getByRole("dialog");
  const search = sheet.getByRole("searchbox", { name: "Search emoji" });
  const emoji = (name: string) =>
    sheet.getByRole("button", { name, exact: true }).first();
  const tap = (element: Locator) =>
    device ? press(device, element) : element.click();
  try {
    if (!device) await p.setViewportSize({ width: 412, height: 915 });
    await login(p, s.origin, s.password, s.email);
    await p.getByText("discussion", { exact: true }).first().click();
    const topic = p
      .getByText("Kicking off the mobile pass", { exact: false })
      .first();
    await expect(topic).toBeVisible();
    const original = await fromPeer();
    const row = p.getByRole("article").filter({ has: topic });
    const summary = row.getByRole("button", {
      name: "2 reactions",
      exact: true,
    });
    await expect(summary.locator('[data-slot="reaction-stack"]')).toHaveText(
      "👍🎉",
    );
    await tap(summary);
    await expect(search).toBeVisible();
    await expect(emoji("👍")).toHaveAttribute("aria-pressed", "true");
    await p.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await topic.click();
    const root = p.locator(".m-post[data-root]");
    await expect(root.locator('[data-slot="thread-actions"]')).toHaveCount(0);
    const mine = root.getByRole("button", { name: "👍 1", exact: true });
    await mine.click({ delay: 720 });
    await expect(sheet).toHaveAccessibleName("Reactions");
    const panel = sheet.getByRole("tabpanel");
    const thumb = sheet.getByRole("tab", { name: "👍 1" });
    const party = sheet.getByRole("tab", { name: "🎉 1" });
    await expect(thumb).toHaveAttribute("aria-selected", "true");
    await expect(panel).toContainText("You");
    await snap("125-emoji-people");
    await tap(party);
    await expect(panel).toContainText("Anna Park");
    await expect(panel).not.toContainText("You");
    await snap("other-person");
    await party.press("ArrowLeft");
    await expect(thumb).toBeFocused();
    await expect(panel).toContainText("You");
    await p.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(mine).toHaveAttribute("aria-pressed", "true");
    expect(await fromPeer()).toEqual(original);
    await expect(
      p.getByText("I’ll check the numbers.", { exact: true }),
    ).toBeVisible();
    const open = root.getByRole("button", {
      name: "Add reaction",
      exact: true,
    });
    await open.click();
    await expect(emoji("👍")).toHaveAttribute("aria-pressed", "true");
    await expect(emoji("🎉")).toHaveAttribute("aria-pressed", "false");
    await expect(emoji("👍").locator(".m-emoji-check")).toBeVisible();
    await expect(emoji("🎉").locator(".m-emoji-check")).toHaveCount(0);
    await expect(search).not.toBeFocused();
    await expect(emoji("⭐")).toBeInViewport({ ratio: 1 });
    await snap("35-emoji");
    // The owner also has the workspace open on another device. While the
    // picker remains open its next tap must undo that device's reaction.
    await s.owner(c.addReaction.name, { threadId: s.threadId, emoji: "⭐" });
    await expect(emoji("⭐")).toHaveAttribute("aria-pressed", "true");
    await tap(emoji("⭐"));
    await expect(sheet).toBeHidden();
    await expect.poll(fromPeer).toEqual(original);
    await open.click();
    await expect(emoji("⭐")).toHaveAttribute("aria-pressed", "false");
    await tap(search);
    if (device)
      await expect
        .poll(async () => device.keyboard(await p.evaluate(() => innerHeight)))
        .toBe(true);
    else await p.setViewportSize({ width: 320, height: 346 });
    await search.fill("heart");
    await expect(emoji("❤️")).toBeVisible();
    await snap("118-emoji-filter");
    await search.fill("");
    await expect(search).toBeFocused();
    const top = () => search.evaluate((el) => el.getBoundingClientRect().top);
    const origin = await top();
    const lock = emoji("🔒");
    await lock.scrollIntoViewIfNeeded();
    await expect(lock).toBeInViewport({ ratio: 1 });
    await expect(search).toBeFocused();
    expect(await top()).toBeCloseTo(origin, 0);
    await snap("keyboard-lock");
    await tap(lock);
    await expect(sheet).toBeHidden();
    await expect
      .poll(async () =>
        (await fromPeer())
          .find((r) => r.emoji === "🔒")
          ?.people?.map((m) => m.memberId),
      )
      .toEqual([s.memberId]);
    await expect(p.getByRole("button", { name: "🔒 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    if (!device) await p.setViewportSize({ width: 412, height: 915 });
    await open.click();
    await expect(
      sheet.locator(".m-emoji-grid").first().getByRole("button").first(),
    ).toHaveText("🔒");
    await expect(lock).toHaveAttribute("aria-pressed", "true");
    await lock.click();
    await expect(sheet).toBeHidden();
    await expect.poll(fromPeer).toEqual(original);
    if (host) expect(host.errors).toEqual([]);
  } catch (error) {
    await snap("reaction-stopped").catch(() => {});
    throw error;
  } finally {
    host?.close();
    await device?.close();
    await client.dispose();
  }
});
