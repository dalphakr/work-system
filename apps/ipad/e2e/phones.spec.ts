import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { androidDriver, press } from "../../mobile/e2e/catalog";
import { login } from "../../mobile/e2e/login";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

const serial = process.env.MOBILE_ANDROID_SERIAL;
test.skip(
  !process.env.PAD_TEST_HOST || !serial?.startsWith("emulator-"),
  "Requires the Swift host and a disposable Android emulator.",
);

test("an iPad and a phone on one account share a private reply without disturbing the other device's draft", async ({
  scenario: s,
  page,
}, info) => {
  if (!serial) throw Error("Missing emulator");
  const device = await tablet(page);
  const phone = await androidDriver(serial, s.origin);
  const mobile = phone.page;
  try {
    const threadId = s.timelineId;
    const root = "Can you review the timeline before Friday?";
    const fromPhone = "Double-check the internal margin.";
    const fromTablet = "서울 캠페인 원가 다시 확인하기";
    const writer = mobile.locator(".m-writing[contenteditable=true]").last();
    const button = (name: string) =>
      mobile.getByRole("button", { name, exact: true }).first();
    const discussion = page
      .locator("[data-conversation-thread]:visible")
      .last();
    const form = discussion.locator("[data-ipad-composer]");
    const editor = form.locator(".ProseMirror[contenteditable=true]");
    const replies = async (read: typeof s.owner) =>
      (await read("thread.listReplies", { threadId })).threads;
    await connect(page, s);
    await page.goto(device.origin + "/#/thread/" + threadId);
    await expect(
      discussion.getByText(root, { exact: true }).first(),
    ).toBeVisible();
    await login(mobile, s.origin, s.password, s.email);
    await press(phone, mobile.getByText("discussion", { exact: true }).first());
    await press(phone, mobile.getByText(root, { exact: true }).first());
    await expect(mobile.getByRole("tab", { name: /^Replies/ })).toBeVisible();
    await editor.fill(fromTablet);
    const check = form.getByRole("checkbox", { name: "Private", exact: true });
    await check.tap();
    await expect(check).toBeChecked();
    await press(phone, writer);
    await writer.fill(fromPhone);
    await press(phone, button("Private"));
    await expect(button("Private")).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () =>
        phone.keyboard(await mobile.evaluate(() => innerHeight)),
      )
      .toBe(true);
    await writeFile(info.outputPath("android-private.png"), phone.grab());
    await press(phone, button("Send privately"));
    const disclosure = discussion.getByRole("button", {
      name: /1 private thread/,
    });
    await expect(disclosure).toBeVisible({ timeout: 18000 });
    await expect(editor).toHaveText(fromTablet);
    await expect(check).toBeChecked();
    await disclosure.tap();
    await expect(
      discussion.getByText(fromPhone, { exact: true }).first(),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("tablet-private.png"),
      animations: "disabled",
    });
    await form.getByRole("button", { name: "Send", exact: true }).tap();
    await expect(button("2 private threads")).toBeVisible({ timeout: 18000 });
    await expect(mobile.getByRole("tab", { name: "Replies 2" })).toBeVisible();
    await expect(
      mobile.getByText(fromTablet, { exact: true }).first(),
    ).toBeVisible();
    await expect
      .poll(async () =>
        (await replies(s.owner)).map((v: { body: string }) => v.body).sort(),
      )
      .toEqual([fromPhone, fromTablet].sort());
    expect(
      (await replies(s.owner)).every(
        (row: { isPrivate: boolean }) => row.isPrivate,
      ),
    ).toBe(true);
    expect(await replies(s.guest)).toHaveLength(0);
    expect((await s.guest("thread.get", { threadId })).thread.replyCount).toBe(
      0,
    );
    await writeFile(info.outputPath("android-synced.png"), phone.grab());
  } finally {
    await phone.close();
    await device.close();
  }
});
