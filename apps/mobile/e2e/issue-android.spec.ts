import { execFileSync } from "node:child_process";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { androidDriver, press } from "./catalog";
import { startIssueRace } from "./issue-race";
import { login } from "./login";
import { test } from "./samples";

const serial = process.env.MOBILE_ANDROID_SERIAL;
test.skip(
  !serial,
  "Use an isolated emulator with a disposable debug installation.",
);

for (const kind of ["files", "data", "mixed"] as const) {
  test(`Android: editing during a late ${kind} link keeps unsaved fields and the separate reply`, async ({
    scenario: s,
  }) => {
    test.setTimeout(74000);
    if (!serial?.startsWith("emulator-"))
      throw Error("Use a dedicated emulator.");
    const app = "app.worksystem.mobile.debug";
    const component = `${app}/app.worksystem.mobile.MainActivity`;
    if (kind !== "files") {
      const shell = (...args: string[]) =>
        execFileSync("adb", ["-s", serial, "shell", ...args], {
          stdio: "pipe",
        });
      shell("am", "force-stop", app);
      shell("pm", "clear", app);
      shell(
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
    }
    const device = await androidDriver(serial, s.origin);
    const page = device.page;
    const pageErrors: Error[] = [];
    page.on("pageerror", (e) => pageErrors.push(e));
    try {
      await login(page, s.origin, s.password, s.email);
      if (kind === "mixed") {
        await page.getByRole("button", { name: /^My issues/ }).click();
        await page
          .getByText("Redesign the client dashboard", { exact: true })
          .first()
          .click();
      } else {
        await page.getByRole("button", { name: /^# discussion/ }).click();
        await page
          .getByText("Kicking off the mobile pass", { exact: false })
          .first()
          .click();
      }
      await expect(
        page.getByText("I’ll check the numbers.", { exact: true }),
      ).toBeVisible();
      const reply = page.getByRole("textbox", { name: /^Reply/ });
      const draft = "Hold this note until review.";
      await reply.fill(draft);
      await expect(reply).toHaveText(draft);
      if (device.keyboard(await page.evaluate(() => innerHeight))) {
        device.shell("input", "keyevent", "KEYCODE_BACK");
        await expect
          .poll(async () =>
            device.keyboard(await page.evaluate(() => innerHeight)),
          )
          .toBe(false);
      }
      if (kind === "data") {
        await page.getByRole("button", { name: "Thread menu" }).click();
        await page.getByRole("button", { name: /^Issue DSH-001/ }).click();
        await page.getByRole("button", { name: /^Change status/ }).click();
      } else {
        await page
          .getByRole("button", { name: /Redesign the client dashboard/ })
          .first()
          .click();
      }
      const form = page.getByRole("dialog").last();
      const menu = form.getByRole("button", { name: /^Status:/ });
      const labels = {
        todo: "To-do",
        need_review: "Need review",
        closed: "Closed",
        completed: "Completed",
      };
      const expectStatus = async (next: keyof typeof labels) => {
        await expect(menu).toHaveAccessibleName(`Status: ${labels[next]}`);
      };
      const chooseStatus = async (next: keyof typeof labels) => {
        await menu.click();
        await form
          .getByRole("button", { name: new RegExp(`^${labels[next]}`) })
          .click();
        await expectStatus(next);
      };
      const priority = form.getByRole("button", { name: /^Priority:/ });
      const priorityName = {
        none: "No priority",
        low: "Low",
        medium: "Medium",
        high: "High",
      };
      const choosePriority = async (v: keyof typeof priorityName) => {
        await priority.click();
        await form
          .getByRole("button", { name: priorityName[v], exact: true })
          .click();
        await expect(priority).toHaveAccessibleName(
          `Priority: ${priorityName[v]}`,
        );
      };
      const title = form.getByLabel("Title", { exact: true });
      const assignee = form.getByRole("button", { name: /^Assignee: / });
      const date = form.getByRole("button", {
        name: /^(Set due date|Due date:)/,
      });
      const nextDate = await page.evaluate(() => {
        const d = new Date();
        d.setDate(19);
        d.setMonth(d.getMonth() + 1);
        const iso = [
          d.getFullYear(),
          String(d.getMonth() + 1).padStart(2, "0"),
          19,
        ].join("-");
        return {
          iso,
          label: d.toLocaleDateString("en-US", { dateStyle: "long" }),
        };
      });
      const save = form.getByRole("button", { name: "Save", exact: true });
      await expectStatus("todo");
      const changes =
        kind === "files"
          ? {
              title: "Check the public file before sharing",
              assigneeId: s.peerId,
              priority: "low" as const,
            }
          : kind === "data"
            ? { priority: "low" as const, dueDate: nextDate.iso }
            : { assigneeId: null, priority: "medium" as const };
      if (kind === "mixed") await choosePriority("none");
      if (changes.title) {
        await press(device, title);
        await expect
          .poll(async () =>
            device.keyboard(await page.evaluate(() => innerHeight)),
          )
          .toBe(true);
        await title.press("Control+a");
        await expect
          .poll(() =>
            title.evaluate(
              (node: HTMLInputElement) =>
                node.selectionStart === 0 &&
                node.selectionEnd === node.value.length,
            ),
          )
          .toBe(true);
        await page.keyboard.insertText(changes.title);
        await expect(title).toHaveValue(changes.title);
        await title.press("End");
        await s.guest(c.save.name, { threadId: s.threadId });
      }
      if (changes.dueDate) {
        await date.click();
        await form.getByRole("button", { name: "Next month" }).click();
        await form
          .getByRole("button", { name: nextDate.label, exact: true })
          .click();
        await expect(date).toHaveAccessibleName(`Due date: ${nextDate.label}`);
      }
      const assigneeName = changes.assigneeId ? "Anna Park" : "No assignee";
      if (changes.assigneeId !== undefined) {
        await assignee.click();
        if (changes.assigneeId) await form.getByRole("searchbox").fill("Anna");
        await form
          .getByRole("button", { name: new RegExp(assigneeName) })
          .click();
        await expect(assignee).toContainText(assigneeName);
      }
      if (changes.priority) await choosePriority(changes.priority);
      // The original read and user edits must precede the link.
      const race = await startIssueRace(s, kind);
      await chooseStatus(race.status);
      await s.guest(c.addReaction.name, { threadId: s.replyId, emoji: "👍" });
      await press(device, save);
      await race.verifyRefused(changes);
      await expect(form.getByRole("alert")).toContainText(
        "pull requests changed",
      );
      await expect(form.getByRole("alert")).toContainText("computer");
      await form.getByRole("button", { name: "OK", exact: true }).click();
      if (kind === "data") {
        const running = () =>
          device
            .shell("dumpsys", "activity", "activities")
            .match(/(?:mResumedActivity|topResumedActivity)[^\n]*/)?.[0];
        const original = running();
        device.shell("input", "keyevent", "KEYCODE_HOME");
        await expect
          .poll(
            () =>
              device
                .shell("dumpsys", "activity", "activities")
                .match(/(?:mResumedActivity|topResumedActivity)[^\n]*/)?.[0],
          )
          .toMatch(/launcher/i);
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
        await expect
          .poll(
            () =>
              device
                .shell("dumpsys", "activity", "activities")
                .match(/(?:mResumedActivity|topResumedActivity)[^\n]*/)?.[0],
          )
          .toContain(app);
        await expect
          .poll(() => page.evaluate(() => document.hasFocus()))
          .toBe(true);
        await expect.poll(running).toBe(original);
        await s.owner(c.addReaction.name, { threadId: s.replyId, emoji: "🎉" });
      }
      const alert = form
        .getByRole("status")
        .filter({ hasText: "Finish this change on a computer." });
      await expect(alert).toBeVisible();
      await expectStatus("todo");
      await expect(save).toBeEnabled();
      if (changes.title) await expect(title).toHaveValue(changes.title);
      if (changes.dueDate)
        await expect(date).toHaveAccessibleName(`Due date: ${nextDate.label}`);
      if (changes.assigneeId !== undefined)
        await expect(assignee).toContainText(assigneeName);
      if (changes.priority)
        await expect(priority).toHaveAccessibleName(
          `Priority: ${priorityName[changes.priority]}`,
        );
      if (kind === "data") {
        await choosePriority("high");
        await choosePriority("low");
        await expect(alert).toBeVisible();
      }
      expect(s.issueResponses).toEqual([409]);
      await press(device, save);
      await race.verifyExplicitSave(changes);
      expect(s.issueAttempts[1]).toEqual({ threadId: s.threadId, ...changes });
      await expect(form).toHaveCount(0);
      await expect(reply).toHaveText(draft);
      const observed = c.listReplies.output.parse(
        await s.guest(c.listReplies.name, { threadId: s.threadId }),
      );
      expect(observed.threads.some((t) => t.body === draft)).toBe(false);
      expect(pageErrors).toEqual([]);
    } finally {
      await device.close();
    }
  });
}
