import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { androidDriver, press } from "./catalog";
import { login } from "./login";
import { test } from "./samples";

const serial = process.env.MOBILE_ANDROID_SERIAL;
test.skip(
  !serial,
  "Requires a dedicated emulator and a clean mobile debug install.",
);

test("Android resumes a live conversation and recovers a draft after the process exits", async ({
  scenario,
}, info) => {
  if (!serial?.startsWith("emulator-"))
    throw Error("Expected a dedicated emulator");
  const app = "app.worksystem.mobile.debug";
  const component = `${app}/app.worksystem.mobile.MainActivity`;
  let device = await androidDriver(serial, scenario.origin);
  let page = device.page;
  const launch = () =>
    device.shell(
      "am",
      "start",
      "-W",
      "-f",
      "0x10200000",
      "-a",
      "android.intent.action.MAIN",
      "-c",
      "android.intent.category.LAUNCHER",
      "-n",
      component,
    );
  const thread = async () => {
    await page.getByText("discussion", { exact: true }).first().click();
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect(
      page.getByText("I’ll check the numbers.", { exact: true }),
    ).toBeVisible();
  };
  const input = () =>
    page.locator("[role=textbox][contenteditable=true]").last();
  const incoming = "The export is ready for review.";
  const draft = "Reply from the train.\n수정본 확인할게요.";
  const delivered = () =>
    page.getByRole("article").filter({ hasText: incoming });
  const capture = async (name: string) => {
    await page.waitForTimeout(400);
    await writeFile(info.outputPath(`${name}.png`), device.grab());
  };
  // A WebView can report "visible" even with the launcher in front of it.
  function foreground() {
    const activity = device
      .shell("dumpsys", "activity", "activities")
      .split("\n")
      .find((row) =>
        /(?:topResumedActivity|mResumedActivity)\s*[:=]/.test(row),
      );
    if (activity?.includes("/")) return activity.trim();
    return (
      device
        .shell("dumpsys", "window", "displays")
        .split("\n")
        .find((row) => row.includes("mCurrentFocus="))
        ?.trim() ?? ""
    );
  }
  try {
    await login(page, scenario.origin, scenario.password, scenario.email);
    await thread();
    const frame = () =>
      input().evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const screen = visualViewport;
        const top = screen?.offsetTop ?? 0;
        const bottom = top + (screen?.height ?? innerHeight);
        return {
          t: performance.now(),
          height: innerHeight,
          top,
          bottom,
          start: rect.top,
          end: rect.bottom,
          focused: document.activeElement === element,
          within:
            rect.height > 0 && rect.top >= top && rect.bottom <= bottom + 1,
        };
      });
    const start = await frame();
    await press(device, input());
    await expect(input()).toBeFocused();
    await page.keyboard.insertText("Reply from the train.");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("수정본 확인할게요.");
    await expect(input()).toHaveText(draft, { useInnerText: true });
    if (process.env.MOBILE_IME_TIMELINE) {
      const frames = [start];
      do {
        frames.push(await frame());
        await writeFile(
          info.outputPath(
            `keyboard-${String(frames.length).padStart(3, "0")}.png`,
          ),
          device.grab(),
        );
      } while ((frames.at(-1)?.t ?? start.t) - start.t < 2200);
      await writeFile(info.outputPath("keyboard.json"), JSON.stringify(frames));
    }
    await expect
      .poll(async () => {
        const v = await frame();
        return v.within && v.focused && device.keyboard(v.height);
      })
      .toBe(true);
    await capture("android-draft");
    const active = await page.evaluate(() => performance.timeOrigin);
    await expect.poll(foreground).toContain(app);
    device.shell("input", "keyevent", "KEYCODE_HOME");
    await expect.poll(foreground).toMatch(/launcher/i);
    await scenario.guest(c.createThread.name, {
      id: randomUUID(),
      body: incoming,
      parentThreadId: scenario.threadId,
      channelId: scenario.channelId,
    });
    // Match a launcher activation, not a second Activity with an empty stack.
    launch();
    await expect.poll(foreground).toContain(app);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(active);
    await expect(delivered()).toHaveCount(1);
    await expect(input()).toHaveText(draft, { useInnerText: true });
    await capture("android-resumed");
    // A new reaction must not invalidate the restored draft or trigger a send.
    await scenario.guest(c.addReaction.name, {
      threadId: scenario.replyId,
      emoji: "👍",
    });
    const shell = device.shell;
    const next = "I will add the sources after reconnection.";
    const socket = "tcp:" + new URL(scenario.origin).port;
    // Suspend the installed app before disconnecting the emulator's private
    // loopback binding. The other account retains normal server access.
    device.shell("input", "keyevent", "KEYCODE_HOME");
    await expect.poll(foreground).toMatch(/launcher/i);
    execFileSync("adb", ["-s", serial, "reverse", "--remove", socket]);
    expect(await scenario.closeIdleConnections()).toBe("closed-idle");
    launch();
    await expect.poll(foreground).toContain(app);
    await expect(input()).toHaveText(draft, { useInnerText: true });
    await press(
      device,
      page.getByRole("button", { name: "Send", exact: true }),
    );
    const pending = () =>
      page
        .locator("[data-pending-id]")
        .filter({ hasText: "Reply from the train." });
    await expect(
      pending().getByRole("button", { name: "Try again" }),
    ).toBeVisible({ timeout: 20000 });
    const id = await pending().getAttribute("data-pending-id");
    expect(id).toBeTruthy();
    await input().fill(next);
    await expect(input()).toHaveText(next);
    const before = c.listReplies.output.parse(
      await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
    );
    expect(before.threads.some((r) => r.body === draft || r.id === id)).toBe(
      false,
    );
    console.log(
      "No network, original message failed before commit. A second draft remains independent.",
    );
    const amended = "Review the export again tomorrow.";
    const pendingEdit = c.createThread.output.parse(
      await scenario.guest(c.createThread.name, {
        id: randomUUID(),
        channelId: scenario.channelId,
        parentThreadId: scenario.threadId,
        body: "Review the export this afternoon.",
      }),
    );
    // Return the binding and close the debug-transport session cleanly.
    execFileSync("adb", ["-s", serial, "reverse", socket, socket]);
    await device.close();
    shell("am", "force-stop", app);
    await scenario.guest(c.editThread.name, {
      threadId: pendingEdit.id,
      body: amended,
    });
    // Restore the loopback binding before the native session sends its first request.
    device = await androidDriver(serial, scenario.origin, () => {
      launch();
    });
    page = device.page;
    await expect(
      page.getByText("Dashboard", { exact: true }).first(),
    ).toBeVisible();
    await thread();
    await expect(input()).toHaveText(next);
    await expect(delivered()).toHaveCount(1);
    await expect(page.getByText(amended, { exact: true })).toHaveCount(1);
    await expect(
      page.getByText("Review the export this afternoon.", { exact: true }),
    ).toHaveCount(0);
    await expect(pending()).toHaveAttribute("data-pending-id", id ?? "");
    await capture("android-recovered");
    await press(device, pending().getByRole("button", { name: "Try again" }));
    await expect(pending()).toHaveCount(0);
    await expect(input()).toHaveText(next);
    const replies = c.listReplies.output.parse(
      await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
    );
    expect(
      replies.threads.filter((v) => v.body === draft).map((v) => v.id),
    ).toEqual([id]);
    expect(replies.threads.some((v) => v.body === next)).toBe(false);
    console.log(
      "One server copy retained the original ID and multiline text. Neither the new draft nor a duplicate reached the other account.",
    );
  } finally {
    await capture("android-final").catch(() => {});
    await device.close();
  }
});
