import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import {
  _android,
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import type { Scenario } from "./samples";

export async function androidDriver(
  serial: string,
  origin: string,
  launch?: () => void,
) {
  if (!serial.startsWith("emulator-"))
    throw Error("Expected the dedicated test emulator.");
  const devices = await _android.devices({
    port: Number(process.env.ANDROID_ADB_SERVER_PORT ?? 5037),
    omitDriverInstall: true,
  });
  const phone = devices.find((v) => v.serial() === serial);
  const disconnect = () => Promise.all(devices.map((d) => d.close()));
  if (!phone) {
    await disconnect();
    throw Error("No such emulator");
  }
  const socket = `tcp:${new URL(origin).port}`;
  const adb = (...args: string[]) =>
    execFileSync("adb", ["-s", serial, ...args], {
      maxBuffer: 24 * 1024 * 1024,
    });
  let forwarded = false;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (forwarded) adb("reverse", "--remove", socket);
    } finally {
      await disconnect();
    }
  }
  try {
    adb("reverse", socket, socket);
    forwarded = true;
    launch?.();
    const view = await phone.webView(
      { pkg: "app.worksystem.mobile.debug" },
      { timeout: 20000 },
    );
    const page = await view.page();
    page.setDefaultTimeout(12000);
    const initialHeight = await page.evaluate(() => innerHeight);
    return {
      page,
      shell: (...args: string[]) =>
        adb("shell", ...args)
          .toString("utf8")
          .trim(),
      grab: () => adb("exec-out", "screencap", "-p"),
      // The view resizes to the IME inset. dumpsys also contains historical
      // input sessions, which can report a keyboard after it has been dismissed.
      keyboard: (height: number) => initialHeight - height > 100,
      initialHeight,
      tap: (x: number, y: number) =>
        adb("shell", "input", "tap", String(x), String(y)),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
type Probe = Awaited<ReturnType<typeof androidDriver>>;
// The native client lays out the WebView below the status bar. Use real
// Android touch events for controls next to the moving IME boundary.
export async function press(phone: Probe, control: Locator) {
  await expect(control).toBeEnabled();
  await control.evaluate((el) =>
    el.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  await control.click({ trial: true });
  // The debug activity fills the display. Its only WebView is inset by
  // WorkspaceInsets. Read its physical origin without starting another
  // accessibility service or dumping the user's entire view hierarchy.
  const hierarchy = phone.shell(
    "dumpsys activity app.worksystem.mobile.debug | grep -F 'android.webkit.WebView{' | head -1",
  );
  const bounds = hierarchy.match(
    /android\.webkit\.WebView\{[^\n]*?\s(-?\d+),(-?\d+)-\d+,\d+/,
  );
  if (!bounds) throw Error("Android did not report the workspace viewport");
  const [x, y] = await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (
      !el.contains(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      )
    )
      throw Error("Control center is covered");
    return [
      (r.x + r.width / 2) * devicePixelRatio,
      (r.y + r.height / 2) * devicePixelRatio,
    ] as const;
  });
  phone.tap(
    Math.round(Number(bounds[1]) + x),
    Math.round(Number(bounds[2]) + y),
  );
}
export async function catalog(
  page: Page,
  context: TestInfo,
  sample: Scenario,
  phone?: Probe,
) {
  const reports: unknown[] = [];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();
  const click = async (name: string) => button(name).click({ timeout: 6000 });
  const tab = (name: string) =>
    page.getByRole("tab", { name, exact: true }).click({ timeout: 6000 });
  const browse = async () => {
    await click("Add a workspace channel");
    await row("Browse channels");
  };
  const search = () => page.getByRole("searchbox").first();
  const text = (title: string) =>
    page.getByText(title, { exact: true }).first();
  const row = (title: string) => text(title).click({ timeout: 6000 });
  const back = async () => click("Back");
  const close = async () => {
    const sheet = page.getByRole("dialog").last();
    await expect(sheet).toBeVisible();
    const dismiss = sheet.getByRole("button", { name: "Close", exact: true });
    if (await dismiss.isVisible()) await dismiss.click();
    else {
      // Android goes up one level when a menu opens a nested choice.
      const up = sheet
        .locator("header")
        .getByRole("button", { name: "Back", exact: true });
      if (await up.isVisible()) await up.click();
      await page.keyboard.press("Escape");
    }
    await expect(sheet).toBeHidden();
  };
  const reply = () =>
    page.locator("[contenteditable=true][role=textbox]").last();
  const focusReply = async () => {
    if (!phone) return reply().tap();
    // One real tap at the WebView's actual origin. A browser click followed
    // by a second tap can dismiss the IME while the app is shrinking.
    await press(phone, reply());
    await expect
      .poll(async () => phone.keyboard(await page.evaluate(() => innerHeight)))
      .toBe(true);
    await expect(reply()).toBeFocused();
  };
  const show = async (name: string, loading = false) => {
    if (!loading) {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await page
        .waitForFunction(
          () => !document.querySelector(".m-loading"),
          undefined,
          { timeout: 3000 },
        )
        .catch(() => {});
    }
    if (phone) await new Promise((resolve) => setTimeout(resolve, 420));
    const measurements = await page.evaluate(() => {
      const boxes = [
        ".m-header",
        ".m-page",
        ".m-scroll",
        ".m-tabs",
        ".m-sheet",
        ".m-compose",
        "textarea",
        ".m-send",
        ".m-mirror",
        ".m-suggestions",
        ".m-line-tabs",
        ".m-grid",
      ];
      return {
        width: innerWidth,
        height: innerHeight,
        scale: devicePixelRatio,
        visualHeight: window.visualViewport?.height,
        scrollWidth: document.documentElement.scrollWidth,
        boxes: Object.fromEntries(
          boxes.map((sel) => {
            const el = document.querySelector(sel);
            if (!el) return [sel, null];
            const { top, left, width, height } = el.getBoundingClientRect();
            return [
              sel,
              { top, left, width, height, scrollWidth: el.scrollWidth },
            ];
          }),
        ),
        errors: [...document.querySelectorAll("[role=alert]")].map(
          (v) => v.textContent,
        ),
      };
    });
    const evidence = {
      name,
      ...measurements,
      keyboard: phone?.keyboard(measurements.height),
      keyboardInset:
        phone && Math.max(0, phone.initialHeight - measurements.height),
    };
    reports.push(evidence);
    await writeFile(
      context.outputPath("screens.json"),
      JSON.stringify(reports, null, 2),
    );
    if (phone) await writeFile(context.outputPath(`${name}.png`), phone.grab());
    else
      await page.screenshot({
        path: context.outputPath(`${name}.png`),
        animations: "disabled",
      });
    console.log(`Captured ${name}`);
  };
  async function settled() {
    if (
      await page
        .locator(".m-loading")
        .isVisible()
        .catch(() => false)
    )
      await page
        .locator(".m-loading")
        .first()
        .waitFor({ state: "hidden", timeout: 5000 });
  }
  async function logIn() {
    await expect(page.getByPlaceholder("team.example.com")).toBeVisible();
    await show("01-connect");
    await page.getByPlaceholder("team.example.com").fill(sample.origin);
    await page.getByRole("checkbox").check();
    await click("Continue");
    await page.getByLabel("Email", { exact: true }).fill(sample.email);
    await show("02-sign-in");
    await page.getByLabel("Password", { exact: true }).fill(sample.password);
    await click("Sign in");
    if (start === "recovery") {
      await expect(text("Threads")).toBeVisible();
      await expect(text("Dashboard")).toHaveCount(0);
      await show("80-home-loading", true);
    }
    await expect(text("Dashboard")).toBeVisible();
    await settled();
    if (process.env.MOBILE_APP_THEME === "dark") {
      await page.locator(".ab-ws").click();
      await click("Settings");
      await row("Dark");
      await expect(page.locator("html")).toHaveClass(/dark/);
      if (process.env.MOBILE_CASE === "night") await show("05-settings");
      await back();
      await expect(text("Dashboard")).toBeVisible();
    }
  }
  const start = process.env.MOBILE_CASE ?? "all";
  try {
    if (start === "recovery")
      expect(await sample.exerciseRecovery()).toBe("recovery-ready");
    await logIn();
    await show("03-home");
    if (start === "recovery") {
      const filter = async (name: string, value?: string) => {
        const field = page.getByPlaceholder(name);
        await field.click();
        if (value) await field.fill(value);
        await expect(field).toBeFocused();
        if (phone)
          await expect
            .poll(async () =>
              phone.keyboard(await page.evaluate(() => innerHeight)),
            )
            .toBe(true);
      };
      const hideIme = async () => {
        if (!phone) return;
        phone.shell("input", "keyevent", "KEYCODE_BACK");
        await expect
          .poll(async () =>
            phone.keyboard(await page.evaluate(() => innerHeight)),
          )
          .toBe(false);
      };
      await row("Threads");
      await expect(button("Try again")).toBeVisible();
      await expect(page.getByRole("alert")).toContainText(
        /^Couldn['’]t load threads\. Check your connection and try again\./,
      );
      await show("81-feed-failed");
      await click("Try again");
      await expect(
        page.getByText("Kicking off the mobile pass", { exact: false }).first(),
      ).toBeVisible();
      await show("82-feed-recovered");
      await back();
      await browse();
      await filter("Find a channel", "bookkeeping");
      await expect(page.getByText(/No channels match/)).toBeVisible();
      await show("83-channel-filter");
      await hideIme();
      await back();
      await click("Search");
      if (phone) await press(phone, search());
      else await search().tap();
      await expect(search()).toBeFocused();
      await show("84-search-focus");
      await hideIme();
      await back();
      await tab("DMs");
      await click("New message");
      await filter("Name or email", "Mina");
      await expect(text("Mina Kim")).toBeVisible();
      await show("85-person-filter");
      await hideIme();
      await back();
      await tab("Files");
      await row("Dashboard");
      await filter("Search this project", "Read");
      await expect(text("README.md")).toBeVisible();
      await show("86-file-filter");
      await hideIme();
      await tab("Data");
      await row("Warehouse");
      await search().fill("orders");
      await expect(text("orders")).toBeVisible();
      await show("87-data-filter");
      return;
    }
    if (start === "night") {
      await tab("DMs");
      await expect(text("Anna Park")).toBeVisible();
      await show("11-directs");
      await tab("Activity");
      await expect(page.locator(".f-note-row").first()).toBeVisible();
      await show("15-activity");
      await tab("Files");
      await expect(text("Dashboard")).toBeVisible();
      await show("53-files");
      await tab("Home");
      await row("campaign-files");
      await row("Campaign.pdf");
      await page.locator(".m-pdf-paper canvas").first().waitFor();
      await show("59-pdf");
      await back();
      await back();
      await tab("Data");
      await expect(text("Warehouse")).toBeVisible();
      await show("64-data");
      await row("Warehouse");
      await row("sales");
      await row("orders");
      await expect(text("1001")).toBeVisible();
      await show("67-table");
      await back();
      await back();
      await back();
      await tab("Home");
      await row("discussion");
      const topic = page
        .getByText("Kicking off the mobile pass", { exact: false })
        .first();
      await expect(topic).toBeVisible();
      await show("25-channel");
      await topic.click();
      await expect(
        page.getByText("The table can stay above", { exact: false }),
      ).toBeVisible();
      await show("30-thread");
      await focusReply();
      await page.keyboard.insertText("Please confirm the changes.");
      await show("46-draft");
      await back();
      await back();
    }
    if (start === "direct") {
      await tab("DMs");
      await row("Anna Park");
      await expect(
        page.getByRole("article").getByText("Are we ready for the review?"),
      ).toBeVisible();
      await show("14-direct");
      await back();
    }
    if (start === "all" || start === "account") {
      await page.locator(".ab-ws").click();
      await show("04-workspace-menu");
      await click("Settings");
      await show("05-settings");
      await row("About Work System");
      await show("06-about");
      await back();
      await back();
      await click("Add a workspace channel");
      await row("Create a channel");
      await show("07-new-channel");
      await back();
      await browse();
      await show("08-channels");
      await row("Archived");
      await show("09-archived-empty");
      await back();
      await click("More for Dashboard");
      await show("10-project-menu");
      await close();
      await tab("DMs");
      await expect(text("Anna Park")).toBeVisible();
      await show("11-directs");
      await click("New message");
      await show("12-compose-dm");
      await row("Anna Park");
      await row("Mina Kim");
      await show("13-compose-group");
      await back();
      await row("Anna Park");
      await expect(
        page.getByRole("article").getByText("Are we ready for the review?"),
      ).toBeVisible();
      await show("14-direct");
      await back();
      await tab("Activity");
      await page.locator(".f-note-row").first().waitFor({ timeout: 5000 });
      await show("15-activity");
      await page.locator(".f-note-row").first().click({ button: "right" });
      await show("16-activity-actions");
      await close();
      await tab("Home");
      for (const [label, filename] of [
        ["Threads", "17-following"],
        ["Sent", "18-sent"],
        ["Later", "19-later"],
        ["My issues", "20-issues"],
      ] as const) {
        await row(label);
        await settled();
        await show(filename);
        await back();
      }
      await click("Search");
      await search().fill("dashboard");
      await page
        .locator(".f-result:not([aria-hidden])")
        .first()
        .waitFor({ timeout: 7000 });
      await show("21-search");
      await page.getByRole("button", { name: /^In: / }).click();
      await show("22-search-filters");
      await back();
      await page.getByRole("tab", { name: /^Channels/ }).click();
      await search().fill("discussion");
      await expect(text("discussion")).toBeVisible();
      await show("23-search-channel");
      await page.getByRole("tab", { name: /^People/ }).click();
      await search().fill("Anna");
      await expect(text("Anna Park")).toBeVisible();
      await show("24-search-people");
      await back();
    }
    if (start === "writer") {
      await row("discussion");
      await page
        .getByText("Kicking off the mobile pass", { exact: false })
        .first()
        .click();
      await expect(
        page.getByText("The table can stay above", { exact: false }),
      ).toBeVisible();
    }
    if (start === "all" || start === "chat") {
      await row("discussion");
      await expect(
        page.getByText("Kicking off the mobile pass", { exact: false }).first(),
      ).toBeVisible();
      await show("25-channel");
      await click("Conversation menu");
      await expect(text("Members")).toBeVisible();
      await show("26-channel-menu");
      await row("Members");
      await show("27-members");
      await back();
      await click("Conversation menu");
      await row("Notifications");
      await show("28-notifications");
      await close();
      await click("Conversation menu");
      await row("Edit details");
      await show("29-details");
      await back();
      await page
        .getByText("Kicking off the mobile pass", { exact: false })
        .first()
        .click();
      await expect(
        page.getByText("The table can stay above", { exact: false }),
      ).toBeVisible();
      await show("30-thread");
      await click("Thread menu");
      await show("31-thread-menu");
      await row("Share");
      await show("32-share");
      await page.getByRole("dialog").getByRole("searchbox").fill("Mina");
      await page
        .getByRole("dialog")
        .getByText("Mina Kim", { exact: true })
        .click();
      await show("33-share-note");
      await close();
      await click("Thread menu");
      await row("View context");
      await expect(text("Sent as written. No summary yet.")).toBeVisible();
      await show("34-context");
      await page.getByRole("tab", { name: "Body", exact: true }).click();
      await expect(
        page.getByText("Kicking off the mobile pass", { exact: false }).first(),
      ).toBeVisible();
      await page.getByRole("tab", { name: "Replies", exact: true }).click();
      await expect(text("Sent as written. No summary yet.")).toBeVisible();
      await back();
      await click("Add reaction");
      await show("35-emoji");
      await close();
      for (const [title, name] of [
        ["Shares", "36-shares"],
        ["Issues", "37-linked-issues"],
        ["Files", "38-thread-files"],
      ] as const) {
        await page
          .locator(".m-line-tabs")
          .getByText(title, { exact: false })
          .first()
          .click();
        await show(name);
      }
      await page
        .locator(".m-line-tabs")
        .getByText("Replies", { exact: false })
        .first()
        .click();
      await row("I’ll check the numbers.");
      await expect(text("No replies yet")).toBeVisible();
      await show("39-subthread");
      await back();
      await click("Message actions for Jinsu Choi");
      await show("40-own-menu");
      await row("Edit");
      await expect(
        page.getByRole("textbox", { name: "Edit message", exact: true }),
      ).toBeVisible();
      await show("41-edit");
      await click("Cancel");
      await click("Message actions for Jinsu Choi");
      await row("Delete");
      await show("42-delete");
      await close();
      await click("Attach");
      await show("43-attach");
      await row("Link a project file");
      await show("44-file-picker");
      await close();
    }
    if (start === "all" || start === "chat" || start === "writer") {
      await focusReply();
      await page.keyboard.insertText("Sounds good. I’ll pair with @");
      await expect(
        page.getByLabel("Mentions").getByText("Mina Kim"),
      ).toBeVisible();
      await show("45-mentions");
      await reply().selectText();
      await page.keyboard.press("Backspace");
      await expect(reply()).toHaveText("");
      await page.keyboard.insertText("I’ll take the table view.");
      await expect(reply()).toHaveText("I’ll take the table view.");
      await show("46-draft");
      await page.getByRole("checkbox", { name: /Also send/ }).click();
      await expect(reply()).toHaveText("I’ll take the table view.");
      await show("47-also-send");
      await reply().fill(
        "Thanks for the review.\nI’ll keep the first column visible while you scroll.\n한글 입력도 확인했습니다.",
      );
      await show("48-multiline");
      await click("Formatting");
      await show("49-formatting");
      await click("Formatting");
      await click("Issue");
      await expect(button("Send as issue")).toBeAttached();
      await show("50-issue-settings");
      await click("Issue");
      const alsoSend = page.getByRole("checkbox", { name: /Also send/ });
      await expect(alsoSend).toBeChecked();
      await reply().fill("");
      await reply().dispatchEvent("compositionstart", { data: "ㅎ" });
      await expect(reply()).toHaveText("");
      await reply().dispatchEvent("compositionend", { data: "한" });
      await reply().fill("한");
      await show("51-hangul");
      await reply().fill("Please confirm the changes.");
      await expect(alsoSend).toBeChecked();
      await click("Send to thread and # discussion");
      await expect(
        page
          .getByRole("article")
          .getByText("Please confirm the changes.", { exact: true }),
      ).toBeVisible();
      await expect(text("Also sent to # discussion")).toBeVisible();
      await show("52-reply-sent");
      await back();
      await back();
    }
    if (start === "all" || start === "files" || start === "project") {
      await tab("Files");
      await show("53-files");
      await row("Dashboard");
      await expect(text("README.md")).toBeVisible();
      await show("54-folder");
      await row("README.md");
      await expect(text("June campaign")).toBeVisible();
      await show("55-markdown");
      await click("File menu");
      await show("56-file-menu");
      await close();
      await back();
      await row("assets");
      await row("Cover.svg");
      await expect(page.getByRole("img", { name: "Cover.svg" })).toBeVisible();
      await show("57-image");
      await back();
      await row("Outline.wav");
      await page
        .locator('button[aria-label="Play Outline.wav"]')
        .first()
        .waitFor({ timeout: 6000 });
      await expect
        .poll(() =>
          page.locator("audio").evaluate((el: HTMLAudioElement) => el.duration),
        )
        .toBe(2);
      await show("58-project-audio");
      await back();
      await row("Campaign.pdf");
      await page
        .locator(".m-pdf-paper canvas")
        .first()
        .waitFor({ timeout: 10000 });
      await show("58-project-pdf");
      await back();
      await row("intro.mp4");
      {
        const video = page.locator("video");
        await video.waitFor({ timeout: 9000 });
        await expect(video.locator("track")).toHaveCount(1);
        await expect(button("Play intro.mp4")).toBeVisible();
        await show("58-project-video");
        await video.evaluate(async (el: HTMLVideoElement) => {
          el.muted = true;
          await el.play();
        });
        await expect
          .poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth))
          .toBe(480);
        await expect
          .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
          .toBeGreaterThan(0.25);
        await video.evaluate((el: HTMLVideoElement) => {
          el.pause();
          el.currentTime = 1;
        });
      }
      await back();
      await row("안내서.pdf");
      await page
        .locator(".m-pdf-paper canvas")
        .first()
        .waitFor({ timeout: 12000 });
      await show("58-project-guide");
      {
        const previous = sample.mediaResponses.length;
        await click("File menu");
        await row("Refresh");
        await expect
          .poll(() => sample.mediaResponses.slice(previous))
          .toContain(204);
        await page.locator(".m-pdf-paper canvas").first().waitFor();
      }
      if (!phone) {
        await click("File menu");
        await row("Save a copy");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
      }
      await back();
      await back();
      await row("src");
      await row("stats.ts");
      await expect(
        page.getByRole("document", { name: "File contents" }),
      ).toBeVisible();
      await show("63-code");
      await back();
      await back();
      await back();
      await tab("Home");
    }
    if (start === "all" || start === "files" || start === "attachments") {
      await row("campaign-files");
      await expect(text("Campaign.pdf")).toBeVisible();
      await show("58-attachments");
      await row("Outline.wav");
      await expect(button("Play Outline.wav")).toBeVisible({ timeout: 7000 });
      await expect
        .poll(() =>
          page.locator("audio").evaluate((el: HTMLAudioElement) => el.duration),
        )
        .toBe(2);
      await show("58-audio");
      await back();
      await row("Campaign notes.md");
      await expect(text("Campaign notes")).toBeVisible();
      await show("58-attachment-markdown");
      await back();
      await row("Campaign.pdf");
      await page
        .locator(".m-pdf-paper canvas")
        .first()
        .waitFor({ timeout: 18000 });
      await show("59-pdf");
      await click("Find in PDF");
      await page.getByRole("searchbox").fill("budget");
      await expect(page.getByText("1 of 2", { exact: true })).toBeVisible();
      await show("60-pdf-find");
      await click("Next result");
      await show("61-pdf-next");
      await click("Close find");
      await click("File menu");
      await row("Rotate");
      await expect(
        page.getByRole("button", { name: "Page 2 of 2. Go to page" }),
      ).toBeVisible();
      await show("62-pdf-rotate");
      await back();
      await back();
    }
    if (start === "all" || start === "data") {
      await tab("Data");
      await expect(text("Warehouse")).toBeVisible();
      await show("64-data");
      await row("Warehouse");
      await expect(text("sales")).toBeVisible();
      await show("65-database");
      await row("sales");
      await expect(text("orders")).toBeVisible();
      await show("66-schema");
      await row("orders");
      await expect(text("1001")).toBeVisible();
      await show("67-table");
      await row("1001");
      await expect(
        page.locator(".dr-row").getByText("Anna Park", { exact: true }),
      ).toBeVisible();
      const customers = page.getByRole("button", {
        name: "Customers",
        exact: true,
      });
      await expect(customers).toBeVisible();
      await show("68-row");
      await customers.click();
      await expect(
        page.locator(".dr-entity").getByText("1001", { exact: true }),
      ).toBeVisible();
      await show("69-entity");
      await back();
      await expect(customers).toBeVisible();
      await back();
      await click("Table options");
      await show("70-table-menu");
      await close();
      await click("Filter rows");
      await show("71-filter");
      await click("Cancel");
      await click("Visible columns");
      await show("72-columns");
      await back();
      await tab("Structure");
      await expect(page.locator(".dr-col").first()).toBeVisible();
      await show("73-structure");
      await page.locator(".dr-col").last().scrollIntoViewIfNeeded();
      await show("74-column");
      await back();
      await back();
      await row("Monthly revenue");
      await show("75-metric");
      await page.getByRole("button", { name: /^Group by,/ }).click();
      await row("region");
      await show("76-grouped");
      await back();
      await back();
    }
    await tab("Home");
    await show("77-home-read");
  } finally {
    if (!page.isClosed()) await show("final-state", true).catch(() => {});
  }
}
