import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { contextCommands } from "@work-system/protocol/context";
import {
  attachmentChunkBytes,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { getEntity } from "@work-system/protocol/entities";
import { fileCommands, issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { browserHost } from "./host";
import { startIssueRace } from "./issue-race";
import { checkDestinations, mirrored, replyOnly } from "./mirror";
import { publicReader } from "./public-database";
import { test as base, type Scenario, sender, silentAudio } from "./samples";

const test = base.extend<{ phone: Awaited<ReturnType<typeof browserHost>> }>({
  phone: async ({ page, playwright, scenario }, use) => {
    page.setDefaultTimeout(8000);
    const session = await playwright.request.newContext();
    const phone = await browserHost(page, session, scenario.origin);
    try {
      await use(phone);
      expect(phone.errors).toEqual([]);
      expect(phone.activeTransfers()).toBe(0);
    } finally {
      phone.close();
      await session.dispose();
    }
  },
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();
const text = (page: Page, value: string) =>
  page.getByText(value, { exact: true }).first();
const dialog = (page: Page) => page.getByRole("dialog").last();
const field = (page: Page) =>
  page.locator("[contenteditable=true][role=textbox]").last();
const posted = (page: Page, message: string) =>
  page.getByRole("article").getByText(message, { exact: true }).first();
async function address(page: Page, value: string) {
  const field = page.getByPlaceholder("team.example.com");
  await field.fill(value);
  await expect(field).toHaveValue(value);
  await page.getByRole("checkbox").check();
  await button(page, "Continue").click();
}
async function signIn(page: Page, scenario: Scenario) {
  await address(page, scenario.origin);
  await page.getByLabel("Email", { exact: true }).fill(scenario.email);
  await page.getByLabel("Password", { exact: true }).fill(scenario.password);
  await button(page, "Sign in").click();
  await expect(text(page, "Dashboard")).toBeVisible();
}
async function thread(page: Page, scenario: Scenario) {
  await signIn(page, scenario);
  await text(page, "discussion").click();
  await page
    .getByText("Kicking off the mobile pass", { exact: false })
    .first()
    .click();
  await expect(text(page, "I’ll check the numbers.")).toBeVisible();
}

test("an invited member can sign in from an invitation and leave without leaking the draft", async ({
  page,
  scenario,
  phone,
}, info) => {
  const email = "new-member@example.test";
  const invite = await scenario.owner(accountCommands.createInvite.name, {
    email,
  });
  const link = new URL(invite.link);
  const workspace = page.getByPlaceholder("team.example.com");
  const trust = page.getByRole("checkbox", { name: "I trust this network" });
  const next = button(page, "Continue");
  await workspace.fill(scenario.origin);
  await expect(trust).not.toBeChecked();
  await expect(trust).toHaveAccessibleDescription(
    /Passwords and messages travel without encryption/,
  );
  await expect(next).toBeDisabled();
  await trust.check();
  await expect(next).toBeEnabled();
  await workspace.fill("https://workspace.example.test");
  await expect(trust).toHaveCount(0);
  await workspace.fill(scenario.origin + link.pathname);
  await expect(trust).not.toBeChecked();
  await expect(next).toBeDisabled();
  await trust.check();
  await next.click();
  await expect(text(page, email)).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("80-accept.png") });
  await page.getByLabel("Name", { exact: true }).fill("Sofia Tan");
  await page.getByLabel("Password", { exact: true }).fill(randomUUID());
  await page.getByRole("button", { name: /^Join Northwind/ }).click();
  const browse = button(page, "Browse channels");
  await expect(browse).toHaveAccessibleDescription("No channels joined.");
  await expect(button(page, "Add a workspace channel")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("81-new-member.png") });
  await browse.click();
  await text(page, "announcements").click();
  await button(page, "Join channel").click();
  const privateDraft = "Waiting to send";
  await field(page).fill(privateDraft);
  await button(page, "Back").click();
  await button(page, "Back").click();
  await text(page, "announcements").click();
  await expect(field(page)).toHaveText(privateDraft);
  await button(page, "Back").click();
  await page.locator(".ab-ws").click();
  await button(page, "Sign out").click();
  await dialog(page)
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await expect(page.getByPlaceholder("team.example.com")).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((x) => x.startsWith("ws-mobile:")),
    ),
  ).toEqual([]);
  expect(phone.commands).toContain("auth.signOut");
  await signIn(page, scenario);
  await expect(text(page, "discussion")).toBeVisible();
  await expect(page.getByText(privateDraft)).toHaveCount(0);
});

test("a channel, a group direct message and a one-to-one message reach the right conversations", async ({
  page,
  scenario,
  phone,
  request,
}, info) => {
  const invite = await scenario.owner(accountCommands.createInvite.name, {
    email: "sofia@example.test",
  });
  const peer = sender(request, scenario.origin);
  const sofia = accountCommands.acceptInvite.output.parse(
    await peer(accountCommands.acceptInvite.name, {
      token: new URL(invite.link).pathname.split("/").pop(),
      name: "Sofia Tan",
      password: randomUUID(),
    }),
  );
  await signIn(page, scenario);
  await button(page, "Add a workspace channel").click();
  await text(page, "Create a channel").click();
  const channelName = page.getByLabel("Channel name", { exact: true });
  const description = page.getByRole("textbox", {
    name: "Description",
    exact: true,
  });
  await channelName.fill("announcements");
  await description.fill("Weekly review agenda");
  await button(page, "Create").click();
  await expect(channelName).toHaveAccessibleDescription(
    /A channel with this name already exists\./,
  );
  await expect(channelName).toHaveValue("announcements");
  await expect(description).toHaveValue("Weekly review agenda");
  await channelName.fill("product-review");
  await button(page, "Create").click();
  await expect(dialog(page)).toHaveCount(0);
  await field(page).fill("New channel agenda");
  await button(page, "Send").click();
  await expect(posted(page, "New channel agenda")).toBeVisible();
  await button(page, "Back").click();
  await expect(text(page, "product-review")).toBeVisible();
  await page.getByRole("tab", { name: "DMs" }).click();
  await button(page, "New message").click();
  await text(page, "Anna Park").click();
  await text(page, "Mina Kim").click();
  await button(page, "Next").click();
  await expect(
    page.getByRole("button", { name: /^Open Launch team/ }),
  ).toBeVisible();
  await button(page, "Edit").click();
  await button(page, "Remove Mina Kim, mina@example.test").click();
  await text(page, "Sofia Tan").click();
  await button(page, "Next").click();
  await page.getByLabel("New group name").fill("Design leads");
  await expect(
    page.getByRole("button", { name: /^Open Launch team/ }),
  ).toHaveCount(0);
  await button(page, "Create new group").click();
  await field(page).fill("Group check-in");
  await button(page, "Send").click();
  await expect(posted(page, "Group check-in")).toBeVisible();
  await page.screenshot({ path: info.outputPath("82-group.png") });
  await button(page, "Back").click();
  await text(page, "Anna Park").click();
  await expect(text(page, "Are we ready for the review?")).toBeVisible();
  await field(page).fill("Yes, let’s go ahead.");
  await button(page, "Send").click();
  await expect(posted(page, "Yes, let’s go ahead.")).toBeVisible();
  const inbox = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId: scenario.directId }),
  );
  expect(inbox.threads.map((v) => v.body)).toContain("Yes, let’s go ahead.");
  expect(inbox.threads.map((v) => v.body)).not.toContain("Group check-in");
  expect(
    phone.commands.filter((command) => command === "dm.createGroup"),
  ).toHaveLength(1);
  const groups = c.listDirect.output.parse(
    await scenario.owner(c.listDirect.name, {
      memberIds: [sofia.member.id, scenario.peerId],
    }),
  );
  expect(groups).toHaveLength(1);
  const shared = c.listThreads.output.parse(
    await peer(c.listThreads.name, { channelId: groups[0]?.id }),
  );
  expect(shared.threads.map((v) => v.body)).toContain("Group check-in");
  expect(shared.threads.map((v) => v.body)).not.toContain(
    "Yes, let’s go ahead.",
  );
});

test("a mention, an uploaded note and a GitHub link survive a reply and can be read", async ({
  browserName,
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  const original = c.createThread.output.parse(
    await scenario.guest(c.createThread.name, {
      id: randomUUID(),
      parentThreadId: scenario.threadId,
      body: "Could you share the latest report?",
    }),
  );
  await expect(posted(page, original.body)).toBeVisible();
  await field(page).fill("Notes for @Anna");
  const candidate = page
    .getByRole("region", { name: "Mentions" })
    .getByRole("button", { name: /Anna Park/ });
  await expect(candidate).toBeVisible();
  await scenario.guest(c.editThread.name, {
    threadId: original.id,
    body: "Please include a link as well.",
  });
  await expect(posted(page, "Please include a link as well.")).toBeVisible();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveText("Notes for @Anna");
  await expect(candidate).toBeVisible();
  await page
    .getByRole("region", { name: "Mentions" })
    .getByRole("button", { name: /Anna Park/ })
    .click();
  await button(page, "Attach").tap();
  const attach = page.getByRole("dialog").last();
  await expect(attach).toBeVisible();
  await expect(attach).toHaveAccessibleName("Attach");
  await expect(attach.locator("header")).toHaveCSS("clip-path", "inset(50%)");
  await expect(attach.getByRole("button")).toHaveText([
    "Photo library",
    "Take photo",
    "Choose files",
    "Link a project file",
  ]);
  await expect(attach.locator(".f-menu-sep + button")).toHaveText(
    "Link a project file",
  );
  await expect(attach.locator("button:focus-visible")).toHaveCount(0);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(attach.locator("button:focus-visible")).toHaveCount(1);
  await text(page, "Link a project file").click();
  await text(page, "Campaign.pdf").click();
  const file = page.locator('input[type="file"]').last();
  await file.setInputFiles({
    name: "Field notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Research notes\n\nThe weekend sample."),
  });
  await expect(button(page, "Remove Field notes.md")).toBeVisible();
  await page.screenshot({ path: info.outputPath("83-ready-attachment.png") });
  await button(page, "Send").click();
  await expect(button(page, "Remove Field notes.md")).toHaveCount(0);
  await expect(posted(page, "Field notes.md")).toBeVisible();
  const replies = c.listReplies.output.parse(
    await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
  );
  const post = replies.threads.find((v) => v.body.includes("Notes for"));
  expect(post?.body).toContain(`member://${scenario.peerId}`);
  expect(post?.body).toContain("attachment://");
  expect(post?.file_mentions?.[0]?.path).toBe("assets/Campaign.pdf");
  await posted(page, "Field notes.md").click();
  await expect(text(page, "Research notes")).toBeVisible();
  await button(page, "Back").click();
  await text(page, "Campaign.pdf").click();
  await expect(page.locator(".m-pdf-paper canvas").first()).toBeVisible();
  await expect.poll(() => phone.mediaResponses.includes(200)).toBe(true);
});

test("the keyboard may mark a settled name again while a colleague edits the thread", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  const editor = field(page);
  const name = page
    .getByRole("region", { name: "Mentions" })
    .getByRole("button", { name: /Anna Park/ });
  await editor.fill("Checking this with @Anna");
  await expect(name).toBeVisible();
  // Simulate an IME reopening the composing region without editing it.
  // A changed region must remain private until the actual commit.
  await editor.dispatchEvent("compositionstart", { data: "Anna" });
  await scenario.guest(c.addReaction.name, {
    threadId: scenario.threadId,
    emoji: "👍",
  });
  await expect(name).toBeVisible();
  await editor.dispatchEvent("compositionend", { data: "Anna" });
  await editor.dispatchEvent("compositionstart", { data: "" });
  await editor.evaluate((el) => {
    el.textContent = "Checking this with @아";
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        isComposing: true,
        inputType: "insertCompositionText",
        data: "아",
      }),
    );
  });
  await expect(page.getByRole("region", { name: "Mentions" })).toHaveCount(0);
  await editor.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await editor.dispatchEvent("compositionend", { data: "아" });
  await expect(editor).toHaveText("Checking this with @아");
  await expect(page.getByRole("region", { name: "Mentions" })).toBeVisible();
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a toolbar tap commits a reselected word without formatting a later edit", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  const editor = field(page);
  const original = "Review the column layout today.";
  await editor.fill(original);
  await button(page, "Formatting").click();
  const pager = button(page, "More formatting tools");
  if (await pager.isVisible()) await pager.click();
  const heading = button(page, "Heading");
  await expect(heading).toBeVisible();
  const mark = async (replace: boolean) => {
    await editor.focus();
    await editor.evaluate((el, replace) => {
      const node = el.firstChild;
      const selection = window.getSelection();
      if (!node || !selection) throw Error("Missing selection in the draft");
      const range = document.createRange();
      range.setStart(node, 13);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(
        new CompositionEvent("compositionstart", {
          data: "column",
          bubbles: true,
        }),
      );
      el.addEventListener(
        "blur",
        () => {
          // Installed keyboards settle the marked range during blur. Simulate
          // both the no-op case and an autocorrection in the same event.
          if (replace) {
            node.textContent = "Review the section layout today.";
            el.dispatchEvent(
              new InputEvent("input", {
                data: "section",
                bubbles: true,
                isComposing: true,
                inputType: "insertCompositionText",
              }),
            );
          }
          el.dispatchEvent(
            new CompositionEvent("compositionend", {
              data: replace ? "section" : "column",
              bubbles: true,
            }),
          );
        },
        { once: true },
      );
    }, replace);
  };
  await mark(false);
  await heading.tap();
  await expect(editor).toHaveText(`## ${original}`);
  await expect(editor).toBeFocused();
  await expect
    .poll(() => editor.evaluate(() => window.getSelection()?.anchorOffset))
    .toBe(16);
  await heading.tap();
  await expect(editor).toHaveText(original);
  await mark(true);
  await heading.tap();
  await expect(editor).toHaveText("Review the section layout today.");
  await expect(heading).toHaveAttribute("aria-pressed", "false");
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("mentions skip uninvited agents in a mixed list and omit the empty DM section", async ({
  page,
  scenario,
  phone,
}) => {
  await signIn(page, scenario);
  await text(page, "discussion").click();
  await page.evaluate(() => {
    const host = window as unknown as {
      WorkSystemMobile: { postMessage: (data: string) => void };
      workSystemReceive: (reply: string) => void;
    };
    const send = host.WorkSystemMobile.postMessage;
    host.WorkSystemMobile.postMessage = (data) => {
      const { id, name } = JSON.parse(data);
      if (name !== "channel.mentionableAgents") return send(data);
      const body = ["Dot Visitor", "Dot Member"].map((alias, index) => ({
        id: crypto.randomUUID(),
        alias,
        service: "chatgpt_dot",
        status: "connected",
        blocked: index === 0 ? "private-project" : undefined,
      }));
      queueMicrotask(() =>
        host.workSystemReceive(
          JSON.stringify({ id, value: { status: 200, body } }),
        ),
      );
    };
  });
  const composer = field(page);
  await composer.tap();
  await composer.fill("@Dot");
  const choices = page.getByRole("region", { name: "Mentions" });
  const disabled = choices.getByRole("button", { name: /Dot Visitor Agent/ });
  await expect(disabled).toBeDisabled();
  await expect(disabled).toHaveAttribute("title", /invited/);
  await expect(disabled).toHaveAccessibleName(/invited/);
  await expect(choices).not.toContainText("invited");
  const invited = choices.getByRole("button", { name: /Dot Member Agent/ });
  await expect(invited).toBeEnabled();
  await invited.tap();
  await expect(composer).toContainText("Dot Member");
  await composer.fill("");
  await button(page, "Back").click();
  await page.getByRole("tab", { name: "DMs" }).click();
  await page.getByText("Launch team", { exact: true }).first().click();
  await field(page).tap();
  await field(page).fill("@");
  await expect(choices.locator(".m-mention-people")).toBeVisible();
  await expect(choices.locator(".m-mention-agents")).toHaveCount(0);
  expect(phone.commands).not.toContain("thread.create");
});

test("a connected Cloud Agent is mentioned once and answers live in the same conversation", async ({
  page,
  scenario,
  phone,
}, info) => {
  const agent = await scenario.connectAgent();
  await signIn(page, scenario);
  await text(page, "discussion").click();
  const composer = field(page);
  await composer.tap();
  await composer.fill("@");
  const choices = page.getByRole("region", { name: "Mentions" });
  const dot = choices.getByRole("button", { name: /^Dot\s+Agent/ });
  await expect(dot).toBeVisible();
  await expect(choices.getByRole("button", { name: /Offline/ })).toHaveCount(0);
  await dot.tap();
  await expect(composer).toBeFocused();
  await page.keyboard.insertText("Where is the report?");
  await button(page, "Send").click();
  const question = page
    .getByRole("article")
    .filter({ hasText: "Where is the report?" });
  await expect(question).toHaveCount(1);
  await question
    .getByRole("button", { name: /^Open thread by/ })
    .press("Enter");
  await expect(page.getByRole("tab", { name: /^Replies/ })).toBeVisible();
  const replyId = await scenario.answerMention();
  const answer = "The launch report is in the project folder.";
  await expect(posted(page, answer)).toBeVisible();
  const detail = c.getThread.output.parse(
    await scenario.guest(c.getThread.name, { threadId: replyId }),
  );
  expect(detail.thread.authorCloudAgent?.id).toBe(agent);
  expect(detail.thread.body).toBe(answer);
  expect(
    detail.ancestors.some((v) => v.body.includes(`agent://${agent}`)),
  ).toBe(true);
  expect(phone.commands.filter((k) => k === c.createThread.name)).toHaveLength(
    1,
  );
  await page.screenshot({ path: info.outputPath("88-cloud-reply.png") });
});

test("touch editing has no square outline and hardware navigation still shows focus", async ({
  browserName,
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  const input = field(page);
  await input.tap();
  await page.keyboard.insertText("Please confirm the changes.");
  await expect(input).toBeFocused();
  await page.screenshot({ path: info.outputPath("86-touch-reply.png") });
  const square = await input.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      style.outlineStyle !== "none" &&
      parseFloat(style.outlineWidth) > 0 &&
      parseFloat(style.borderRadius) === 0 &&
      style.outlineColor !== "transparent"
    );
  });
  expect
    .soft(
      square,
      "A tap should never draw the inset square around the writing area",
    )
    .toBe(false);
  // WebKit uses Option + Tab for buttons when full keyboard access is off.
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  const focused = page.locator(":focus").first();
  await expect(focused).toBeVisible();
  await page.screenshot({
    path: info.outputPath("87-hardware-navigation.png"),
  });
  expect(
    await focused.evaluate((el) => {
      if (
        !(el instanceof HTMLElement) ||
        el === document.body ||
        el.tagName === "TEXTAREA"
      )
        return false;
      const style = getComputedStyle(el);
      // The mirror checkbox draws an inset keyboard ring inside its hit target.
      const ring = getComputedStyle(el, "::before");
      const insetRing =
        ring.content !== "none" &&
        ring.content !== "normal" &&
        ring.visibility === "visible" &&
        ring.display !== "none" &&
        parseFloat(ring.opacity) > 0 &&
        parseFloat(ring.width) > 0 &&
        parseFloat(ring.height) > 0 &&
        ring.boxShadow !== "none";
      return (
        el.matches(":focus-visible") &&
        ((style.outlineStyle !== "none" &&
          parseFloat(style.outlineWidth) > 0) ||
          style.boxShadow !== "none" ||
          insetRing)
      );
    }),
    "Tab must leave a visible focus indicator",
  ).toBe(true);
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a recording crosses attachment boundaries without changing bytes or restarting playback", async ({
  page,
  scenario,
  phone,
}) => {
  await thread(page, scenario);
  const name = "Voice notes.wav";
  const sample = silentAudio(attachmentChunkBytes * 19 + 1216);
  for (let offset = 44; offset < sample.length; offset += 113) {
    sample[offset] = (offset * 7) % 251;
  }
  await page
    .locator('input[type="file"]')
    .last()
    .setInputFiles({ name, mimeType: "audio/wav", buffer: sample });
  await expect(button(page, `Remove ${name}`)).toBeVisible();
  await button(page, "Send").click();
  await page.getByRole("article").getByText(name, { exact: true }).click();
  const audio = page.locator("audio");
  await expect
    .poll(() => audio.evaluate((el: HTMLAudioElement) => el.duration))
    .toBeCloseTo((sample.length - 44) / 16000, 2);
  await audio.evaluate((el: HTMLAudioElement) => {
    el.currentTime = 10;
  });
  const count = (key: string) => phone.commands.filter((v) => v === key).length;
  expect(count(c.download.name)).toBe(20);
  const auth = count(c.attachment.name);
  await button(page, "File menu").click();
  await text(page, "Refresh").click();
  await expect.poll(() => count(c.attachment.name)).toBeGreaterThan(auth);
  await expect
    .poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeCloseTo(10);
  await button(page, "File menu").click();
  await text(page, "Save a copy").click();
  await expect.poll(() => phone.exports.length).toBe(1);
  expect(phone.exports[0]?.equals(sample)).toBe(true);
  expect(count(c.download.name)).toBe(20);
});

test("refresh belongs to the attachment visit and Back restores the exact card and draft", async ({
  page,
  scenario,
  phone,
}) => {
  await signIn(page, scenario);
  await text(page, "campaign-files").click();
  const note = page.getByRole("button", { name: /^Open Campaign notes\.md/ });
  const draft = "Keep this note here while I check the file.";
  const opened = text(page, "This is a read-only attachment.");
  const notice = text(page, "Already up to date");
  await expect(note).toBeVisible();
  await field(page).fill(draft);
  await note.click();
  await expect(opened).toBeVisible();
  await button(page, "File menu").click();
  await text(page, "Refresh").click();
  await expect(notice).toBeVisible();
  await button(page, "Back").click();
  await expect(note).toBeFocused();
  expect(await notice.count()).toBe(0);
  await expect(note).toBeInViewport({ ratio: 1 });
  await expect(field(page)).toContainText(draft);
  await note.click();
  await expect(opened).toBeVisible();
  expect(await notice.count()).toBe(0);
  const hold = phone.delayNext(c.attachment.name);
  try {
    await button(page, "File menu").click();
    await text(page, "Refresh").click();
    await expect.poll(() => hold.received).toBe(true);
    await button(page, "Back").click();
    await expect(note).toBeFocused();
  } finally {
    hold.release();
  }
  await page.getByRole("button", { name: /^Open Outline\.wav/ }).click();
  await expect(page.locator("audio")).toHaveCount(1);
  await expect(notice).toHaveCount(0);
  await button(page, "Back").click();
  await expect(
    page.getByRole("button", { name: /^Open Outline\.wav/ }),
  ).toBeFocused();
  await expect(field(page)).toContainText(draft);
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a small image keeps a full touch target after its preview loads", async ({
  phone,
  page,
  scenario,
}) => {
  await thread(page, scenario);
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 2;
    canvas.getContext("2d")?.fillRect(0, 0, 4, 2);
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  });
  const id = randomUUID();
  await scenario.guest(c.upload.name, {
    id,
    name: "photo.png",
    size: Buffer.from(data, "base64").length,
    offset: 0,
    data,
  });
  await scenario.guest(c.createThread.name, {
    parentThreadId: scenario.threadId,
    body: `Check the marked image\n\n![photo.png](attachment://${id})`,
  });
  const target = button(page, "Open photo.png");
  const image = target.locator("img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(4);
  for (const scale of [1, 2]) {
    await phone.fontScale(scale);
    expect(
      await target.evaluate((el) => {
        const hit = parseFloat(
          getComputedStyle(el).getPropertyValue("--m-hit"),
        );
        const { width, height } = el.getBoundingClientRect();
        return width >= hit && height >= hit;
      }),
    ).toBe(true);
  }
  await target.tap({ position: { x: 10, y: 10 } });
  await expect(target).not.toBeVisible();
  await button(page, "Back").tap();
  await expect(image).toBeVisible();
});

test("the right copy reopens when filenames share a prefix and other attachments disappear", async ({
  page,
  scenario,
  phone,
}) => {
  const owner = scenario.owner;
  const upload = async (city: string) => {
    const name = `June campaign notes and reports for multiple regions - ${city}.md`;
    const bytes = Buffer.from(`# Details for ${city}`);
    const id = randomUUID();
    await owner(c.upload.name, {
      id,
      name,
      size: bytes.length,
      offset: 0,
      data: bytes.toString("base64"),
    });
    return { name, id, link: `[${name}](attachment://${id})` };
  };
  const seoul = await upload("Seoul");
  const busan = await upload("Busan");
  const old = await upload("Cancelled");
  const unavailable = `[Hidden charge code](attachment://${randomUUID()})`;
  const id = randomUUID();
  const update = (body: string) =>
    owner(c.editThread.name, { threadId: id, body });
  await owner(c.createThread.name, {
    id,
    channelId: scenario.channelId,
    body: old.link,
  });
  await update("Superseded.");
  await update(
    [seoul.link, unavailable, busan.link, old.link, busan.link].join("\n\n"),
  );
  await page.setViewportSize({ width: 320, height: 710 });
  await signIn(page, scenario);
  await text(page, "discussion").click();
  const post = page.locator(`[data-post="${id}"]`);
  const feedback = post.locator(".m-attachment-state");
  await expect(feedback).toHaveText([
    "Attachment unavailable",
    "Attachment deleted",
  ]);
  await expect(post).not.toContainText("Hidden charge code");
  await expect(post).not.toContainText("Cancelled");
  await phone.fontScale(1.5);
  await expect(page.locator("html")).toHaveCSS("font-size", "24px");
  const options = post.locator("[data-post-file]");
  await expect(options).toHaveCount(3);
  await expect(options.nth(2)).toHaveAccessibleName(
    new RegExp(`^Open ${busan.name}`),
  );
  await expect(options.locator(".m-file-parts span:last-child")).toHaveText([
    "Seoul.md",
    "Busan.md",
    "Busan.md",
  ]);
  expect(
    await post
      .locator(".m-file-parts span:last-child")
      .evaluateAll((labels) =>
        labels.every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
  ).toBe(true);
  for (const status of await feedback.all()) {
    expect(await status.evaluate((el: HTMLElement) => el.tabIndex)).toBe(-1);
    await status.tap();
    await expect(page.locator(".m-channel-stream")).toBeVisible();
  }
  await options.nth(2).click();
  await expect(text(page, "Details for Busan")).toBeVisible();
  await button(page, "Back").click();
  await expect(options.nth(2)).toBeFocused();
  await expect(post.locator("[data-attachment-return]")).toHaveCount(1);
  await options.nth(0).click();
  await expect(text(page, "Details for Seoul")).toBeVisible();
  await update([unavailable, busan.link].join("\n\n"));
  await button(page, "Back").click();
  await expect(options).toHaveCount(1);
  await expect(post.locator("[data-attachment-return]")).toHaveCount(0);
  await expect(options).not.toBeFocused();
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("sharing, editing, nested replies and deliberate deletion update the other reader", async ({
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  await button(page, "Thread menu").click();
  await button(page, "Share to a channel or DM").click();
  await dialog(page).getByRole("searchbox").fill("Anna");
  await dialog(page)
    .getByRole("button", { name: /Anna Park/ })
    .last()
    .click();
  await dialog(page).locator("textarea").fill("Here is the original.");
  // The recipient can read the share before the sender receives a reply.
  // A user retry after losing that reply must preserve its server identity.
  const receipt = phone.delayNext(c.shareThread.name);
  const shared = async () =>
    c.listShares.output
      .parse(
        await scenario.guest(c.listShares.name, {
          threadId: scenario.threadId,
        }),
      )
      .filter((v) => v.body === "Here is the original.");
  await dialog(page)
    .getByRole("button", { name: "Share", exact: true })
    .click();
  await expect.poll(() => receipt.received).toBe(true);
  const first = await shared();
  expect(first).toHaveLength(1);
  receipt.reject = true;
  receipt.release();
  await expect(dialog(page).locator("textarea")).toHaveValue(
    "Here is the original.",
  );
  await expect(dialog(page).getByRole("alert")).toContainText(
    "Couldn't share this thread.",
  );
  await dialog(page)
    .getByRole("button", { name: "Share", exact: true })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await shared()).map((row) => row.id)).toEqual(
    first.map((row) => row.id),
  );
  const actions = () => button(page, "Message actions for Jinsu Choi").click();
  const separate = "I will check the totals after lunch.";
  await field(page).fill(separate);
  await actions();
  const replyMenu = dialog(page).locator(".m-message-menu .f-menu-row");
  await expect(replyMenu.first()).toHaveText("Edit");
  await expect(replyMenu.last()).toHaveText("Delete");
  await button(page, "Edit").click();
  await expect(dialog(page)).toHaveCount(0);
  const editMessage = page.getByRole("textbox", {
    name: "Edit message",
    exact: true,
  });
  await editMessage.fill("Keep the existing message.");
  await button(page, "Cancel").click();
  await expect(field(page)).toHaveText(separate);
  await actions();
  await button(page, "Edit").click();
  await editMessage.fill("Checked the numbers.");
  await button(page, "Save").click();
  await expect(posted(page, "Checked the numbers.")).toBeVisible();
  await expect(field(page)).toHaveText(separate);
  await text(
    page,
    "The table can stay above the fold if the labels wrap.",
  ).click();
  await field(page).fill("I agree with this suggestion.");
  await button(page, "Send").click();
  await expect(posted(page, "I agree with this suggestion.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("84-nested.png") });
  const nested = async () =>
    c.listReplies.output.parse(
      await scenario.guest(c.listReplies.name, { threadId: scenario.replyId }),
    ).threads;
  expect((await nested()).filter((v) => !v.deletedAt)).toHaveLength(1);
  await actions();
  await button(page, "Delete").click();
  await dialog(page)
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect
    .poll(async () => (await nested()).filter((v) => !v.deletedAt))
    .toHaveLength(0);
  expect(phone.commands).toContain("thread.update");
  expect(phone.commands).toContain("thread.share");
});

test("opening a reply notification preserves the parent and sends at the intended depth", async ({
  page,
  scenario,
  phone,
}, info) => {
  const { owner, guest, memberId, channelId } = scenario;
  const body = "Please confirm the publishing time.";
  const parent = c.createThread.output.parse(
    await owner(c.createThread.name, { channelId, id: randomUUID(), body }),
  );
  const needle = "Proposed publishing time";
  const target = c.createThread.output.parse(
    await guest(c.createThread.name, {
      channelId,
      id: randomUUID(),
      parentThreadId: parent.id,
      body: `${needle} is noon. [@Jinsu Choi](member://${memberId})`,
    }),
  );
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Activity" }).click();
  await page.getByText(needle, { exact: false }).first().click();
  await expect(
    page.getByRole("article").filter({ hasText: needle }),
  ).toBeVisible();
  const mention = page
    .getByRole("article")
    .filter({ hasText: needle })
    .locator("[data-member-mention-self]")
    .first();
  await expect(mention).toBeVisible();
  const textColor = await mention.evaluate(
    (el) => getComputedStyle(el.closest("p") ?? document.body).color,
  );
  await expect(mention).toHaveCSS("color", textColor);
  await expect(mention).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.screenshot({
    path: info.outputPath("89-notification-target.png"),
  });
  await expect(posted(page, body)).toBeVisible();
  const answer = "Noon works for me.";
  await field(page).fill(answer);
  await phone.lifecycle("pause");
  await guest(c.editThread.name, {
    threadId: target.id,
    body: `${needle} is noon in Seoul.`,
  });
  await phone.lifecycle("resume");
  await expect(posted(page, `${needle} is noon in Seoul.`)).toBeVisible();
  await expect(field(page)).toHaveText(answer);
  await button(page, "Send").click();
  await expect(posted(page, answer)).toBeVisible();
  const replies = async (threadId: string) =>
    c.listReplies.output.parse(await guest(c.listReplies.name, { threadId }))
      .threads;
  expect(
    (await replies(parent.id)).filter((v) => v.body === answer),
  ).toHaveLength(1);
  expect(await replies(target.id)).toHaveLength(0);
  expect(phone.commands).toContain(c.readNotes.name);
});

test("deleting the open topic returns to its channel without leaving a stale composer", async ({
  page,
  scenario,
  phone,
}, info) => {
  const body = "Retire the old release note";
  const topic = c.createThread.output.parse(
    await scenario.owner(c.createThread.name, {
      channelId: scenario.channelId,
      id: randomUUID(),
      body,
    }),
  );
  await signIn(page, scenario);
  await text(page, "discussion").click();
  await posted(page, body).click();
  await button(page, "Thread menu").click();
  await button(page, "Delete").click();
  await dialog(page)
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect
    .poll(() => phone.commands.includes(c.deleteThread.name))
    .toBe(true);
  await expect(dialog(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("90-after-delete.png") });
  await expect(button(page, "Conversation menu")).toBeVisible();
  await expect(posted(page, body)).toHaveCount(0);
  const listed = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId: scenario.channelId }),
  );
  expect(
    listed.threads.filter((t) => t.id === topic.id && !t.deletedAt),
  ).toHaveLength(0);
});

test("a failed delete stays with its message while the peer responds and the author keeps or retries it", async ({
  page,
  scenario,
  phone,
}, info) => {
  const first = "Use the September brief.";
  const other = "Archive the July brief.";
  const incoming = "We still need both references.";
  const make = async (body: string) =>
    c.createThread.output.parse(
      await scenario.owner(c.createThread.name, {
        channelId: scenario.channelId,
        id: randomUUID(),
        body,
      }),
    );
  const keep = await make(first);
  const remove = await make(other);
  await signIn(page, scenario);
  await text(page, "discussion").click();
  const article = (body: string) =>
    page
      .getByRole("article")
      .filter({ has: page.getByText(body, { exact: true }) });
  const failed = async (body: string) => {
    const card = article(body);
    await card
      .getByRole("button", { name: "Message actions for Jinsu Choi" })
      .click();
    await button(page, "Delete").click();
    const blocked = phone.delayNext(c.deleteThread.name, "request");
    await dialog(page)
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    try {
      await expect.poll(() => blocked.received).toBe(true);
      await expect(card).toHaveAttribute("aria-busy", "true");
    } finally {
      blocked.reject = true;
      blocked.release();
    }
    await expect(card.getByRole("alert")).toContainText(
      "Couldn't delete this thread.",
    );
  };
  await failed(first);
  await failed(other);
  await scenario.guest(c.createThread.name, {
    id: randomUUID(),
    channelId: scenario.channelId,
    body: incoming,
  });
  await expect(article(incoming)).toBeAttached();
  await expect(article(incoming).getByRole("alert")).toHaveCount(0);
  await article(first).getByRole("button", { name: "Cancel" }).click();
  await expect(article(first).getByRole("alert")).toHaveCount(0);
  await expect(article(other).getByRole("alert")).toBeVisible();
  await page.screenshot({
    path: info.outputPath("168-delete-after-peer-post.png"),
  });
  await article(other).getByRole("button", { name: "Try again" }).click();
  await expect(article(other)).toHaveCount(0);
  await expect(article(first)).toBeVisible();
  const visible = c.listThreads.output
    .parse(
      await scenario.guest(c.listThreads.name, {
        channelId: scenario.channelId,
      }),
    )
    .threads.filter((item) => !item.deletedAt)
    .map((item) => item.id);
  expect(visible).toContain(keep.id);
  expect(visible).not.toContain(remove.id);
  expect(
    phone.commands.filter((cmd) => cmd === c.deleteThread.name),
  ).toHaveLength(3);
});

test("marking a thread unread survives the return to the channel", async ({
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  await button(page, "Thread menu").click();
  await button(page, "Mark as unread").click();
  await expect(dialog(page)).toHaveCount(0);
  const unread = async () =>
    c.summary.output
      .parse(await scenario.owner(c.summary.name, {}))
      .unreadChannelIds.includes(scenario.channelId);
  await expect.poll(unread).toBe(true);
  await button(page, "Back").click();
  await expect(button(page, "Conversation menu")).toBeVisible();
  await page.screenshot({ path: info.outputPath("91-channel-unread.png") });
  const seen = phone.commands.filter((k) => k === c.markRead.name).length;
  // The channel cursor should not advance on its own while the phone is idle.
  await expect
    .poll(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return await unread();
      },
      { timeout: 3500 },
    )
    .toBe(true);
  expect(phone.commands.filter((k) => k === c.markRead.name)).toHaveLength(
    seen,
  );
});

test("only archived channels appear on the archived tab", async ({
  page,
  scenario,
  phone,
}, info) => {
  await signIn(page, scenario);
  await button(page, "Add a workspace channel").click();
  await text(page, "Browse channels").click();
  await expect(text(page, "discussion")).toBeVisible();
  await button(page, "Archived").click();
  await expect
    .poll(
      () =>
        phone.commands.filter((name) => name === c.listChannels.name).length,
    )
    .toBeGreaterThan(1);
  await page.screenshot({ path: info.outputPath("92-archived-empty.png") });
  await expect.soft(text(page, "discussion")).toHaveCount(0);
  await button(page, "Back").click();
  const name = "past-releases";
  const old = await scenario.owner(c.createChannel.name, { name });
  await scenario.owner(c.archiveChannel.name, { channelId: old.id });
  await button(page, "Add a workspace channel").click();
  await text(page, "Browse channels").click();
  await button(page, "Archived").click();
  await expect(text(page, name)).toBeVisible();
  await page.screenshot({ path: info.outputPath("93-archived-channel.png") });
  await expect.soft(text(page, "discussion")).toHaveCount(0);
  await button(page, "Active").click();
  await expect(text(page, "discussion")).toBeVisible();
  await expect(text(page, name)).toHaveCount(0);
});

test("a reply posted while the phone is suspended appears once on return with the draft intact", async ({
  page,
  scenario,
  phone,
}) => {
  await thread(page, scenario);
  await expect.poll(phone.online).toBe(true);
  const draft = "I can check the tablet layout.";
  await field(page).fill(draft);
  await phone.lifecycle("pause");
  await expect.poll(phone.online).toBe(false);
  const starts = phone.starts.length;
  const first = "The legal copy is approved.";
  const second = "There is a new footer.";
  const post = (body: string) =>
    scenario.guest(c.createThread.name, {
      id: randomUUID(),
      body,
      channelId: scenario.channelId,
      parentThreadId: scenario.threadId,
    });
  await post(first);
  await expect(posted(page, first)).toHaveCount(0);
  await phone.lifecycle("resume");
  await expect.poll(phone.online).toBe(true);
  await expect(posted(page, first)).toBeVisible();
  await post(second);
  await expect(posted(page, second)).toBeVisible();
  await expect(
    page.getByRole("article").filter({ hasText: first }),
  ).toHaveCount(1);
  await expect(field(page)).toHaveText(draft);
  expect(phone.starts).toHaveLength(starts + 1);
  expect(phone.starts.at(-1)).toBeGreaterThan(0);
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a live reply arriving during an outstanding history read is not lost", async ({
  page,
  scenario,
  phone,
}, info) => {
  await signIn(page, scenario);
  await text(page, "discussion").click();
  await expect.poll(phone.online).toBe(true);
  const initial = phone.events.length;
  const slow = phone.delayNext(c.listReplies.name);
  const body = "We have the final caption.";
  try {
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect.poll(() => slow.received).toBe(true);
    await scenario.guest(c.createThread.name, {
      id: randomUUID(),
      body,
      channelId: scenario.channelId,
      parentThreadId: scenario.threadId,
    });
    await expect
      .poll(() => phone.events.slice(initial))
      .toContain("thread.created");
    // Allow the coalescing window to close before returning the older snapshot.
    await page.waitForTimeout(660);
  } finally {
    slow.release();
  }
  try {
    await expect(posted(page, body)).toBeVisible();
    await expect(
      page.getByRole("article").filter({ hasText: body }),
    ).toHaveCount(1);
    await expect(text(page, "I’ll check the numbers.")).toBeVisible();
  } finally {
    await page.screenshot({ path: info.outputPath("92-live-reply.png") });
  }
});

test("two edits during a slow reply refresh converge without reopening the conversation", async ({
  page,
  scenario,
  phone,
}) => {
  const id = randomUUID();
  const message = "Waiting for a final date.";
  await scenario.guest(c.createThread.name, {
    id,
    parentThreadId: scenario.threadId,
    channelId: scenario.channelId,
    body: message,
  });
  await thread(page, scenario);
  await expect.poll(phone.online).toBe(true);
  await expect(posted(page, message)).toBeVisible();
  // Let the read receipt and its invalidations finish first. Editing a
  // reply already visible on the phone should not need a later event.
  await page.waitForTimeout(1450);
  const first = "Updated to 15 June.";
  const latest = "Confirmed for 17 June.";
  const edit = async (body: string) =>
    scenario.guest(c.editThread.name, { threadId: id, body });
  const slow = phone.delayNext(c.listReplies.name);
  try {
    await edit(first);
    await expect.poll(() => slow.received).toBe(true);
    const start = phone.events.length;
    await edit(latest);
    await expect
      .poll(() => phone.events.slice(start))
      .toContain("thread.updated");
    await page.waitForTimeout(650);
  } finally {
    slow.release();
  }
  await expect(posted(page, latest)).toBeVisible();
  await expect(posted(page, first)).toHaveCount(0);
  await expect(posted(page, message)).toHaveCount(0);
});

test("search opens an older reply in context without moving the answer into a new subthread", async ({
  page,
  scenario,
  phone,
}, info) => {
  const rootBody = "Confirm the migration plan";
  const seed = { channelId: scenario.channelId };
  const root = c.createThread.output.parse(
    await scenario.owner(c.createThread.name, {
      ...seed,
      id: randomUUID(),
      body: rootBody,
    }),
  );
  const target = "Zephyr";
  const child = c.createThread.output.parse(
    await scenario.guest(c.createThread.name, {
      ...seed,
      id: randomUUID(),
      parentThreadId: root.id,
      body: target,
    }),
  );
  for (let i = 1; i <= 46; i++) {
    await scenario.owner(c.createThread.name, {
      ...seed,
      id: randomUUID(),
      parentThreadId: root.id,
      body: `Deployment note ${i}`,
    });
  }
  await signIn(page, scenario);
  await button(page, "Search").click();
  const query = page.getByRole("searchbox").first();
  await query.fill(target);
  const result = page.getByRole("button").filter({ hasText: target }).first();
  await expect(result).toBeVisible();
  await result.click();
  await expect(posted(page, target)).toBeInViewport();
  await page.screenshot({ path: info.outputPath("93-reply-from-search.png") });
  await expect(posted(page, rootBody)).toBeAttached();
  const answer = "The migration is on track.";
  await field(page).fill(answer);
  await button(page, "Send").click();
  await expect(posted(page, answer)).toBeVisible();
  const replies = async (threadId: string) =>
    c.listReplies.output.parse(
      await scenario.guest(c.listReplies.name, { threadId }),
    ).threads;
  expect((await replies(root.id)).map((v) => v.body)).toContain(answer);
  expect(await replies(child.id)).toHaveLength(0);
  await button(page, "Back").click();
  await expect(query).toHaveValue(target);
  await expect(result).toBeVisible();
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    1,
  );
});

// Exercise the time between tapping Send and the first response. A delayed
// write must never erase a second draft, even after a retry.
for (const interrupted of [false, true]) {
  test(`the next draft stays editable during a ${interrupted ? "failed" : "slow"} send`, async ({
    page,
    scenario,
    phone,
  }, info) => {
    await thread(page, scenario);
    const first = "I will check the June numbers.";
    const draft = "다음 단계도 확인할게요.";
    const hold = phone.delayNext(c.createThread.name, "request");
    const deliveryCount = async () =>
      c.listReplies.output
        .parse(
          await scenario.guest(c.listReplies.name, {
            threadId: scenario.threadId,
          }),
        )
        .threads.filter((item) => item.body === first).length;
    try {
      await field(page).fill(first);
      await button(page, "Send").click();
      await expect.poll(() => hold.received).toBe(true);
      await page.screenshot({ path: info.outputPath("110-sending.png") });
      await expect(field(page)).toHaveText("");
      await expect(field(page)).toBeFocused();
      const pending = page
        .locator(".m-compose-outbox")
        .getByText(first, { exact: true });
      await expect(pending).toHaveCount(1);
      await expect(posted(page, first)).toHaveCount(0);
      await field(page).fill(draft);
      expect(await deliveryCount()).toBe(0);
      hold.reject = interrupted;
      hold.release();
      if (interrupted) {
        const retry = button(page, "Try again");
        await expect(retry).toBeVisible();
        await expect(field(page)).toHaveText(draft);
        expect(await deliveryCount()).toBe(0);
        await page.screenshot({ path: info.outputPath("111-failed-send.png") });
        await retry.click();
      }
      await expect.poll(deliveryCount).toBe(1);
      await expect(pending).toHaveCount(0);
      await expect(
        page.getByRole("article").getByText(first, { exact: true }),
      ).toHaveCount(1);
      await expect(button(page, "Try again")).toHaveCount(0);
      expect(
        phone.commands.filter((n) => n === c.createThread.name),
      ).toHaveLength(interrupted ? 2 : 1);
      await expect(field(page)).toHaveText(draft);
      await button(page, "Back").click();
      await page
        .getByText("Kicking off the mobile pass", { exact: false })
        .first()
        .click();
      await expect(field(page)).toHaveText(draft);
      await expect(posted(page, first)).toHaveCount(1);
      expect(await deliveryCount()).toBe(1);
    } finally {
      hold.release();
    }
  });
}

test("a person mention keeps its name together and wraps only when it cannot fit", async ({
  page,
  scenario,
  phone,
}) => {
  const name = "Alexandria Montgomery-Fitzgerald";
  await scenario.guest(settingsCommands.profile.name, { name });
  const note = "Please confirm the launch budget";
  const body = `${note} [@Jinsu Choi](member://${scenario.memberId}) with [@${name}](member://${scenario.peerId}) before the meeting.`;
  const post = c.createThread.output.parse(
    await scenario.guest(c.createThread.name, {
      id: randomUUID(),
      channelId: scenario.channelId,
      body,
    }),
  );
  await signIn(page, scenario);
  await text(page, "discussion").click();
  const row = page.getByRole("article").filter({ hasText: note }).last();
  const self = row.locator("[data-member-mention-self]");
  const author = row.locator(`[data-member-mention="${scenario.peerId}"]`);
  await expect(self).toHaveText("@Jinsu Choi");
  await expect(author).toHaveText(`@${name}`);
  await page.evaluate(() => document.fonts.ready);
  const lines = (link: typeof self) =>
    link.evaluate((el) => {
      const area = el.closest("p")?.getBoundingClientRect();
      if (!area) throw Error("Missing message paragraph");
      const rects = Array.from(el.getClientRects());
      return {
        count: new Set(rects.map((r) => Math.round(r.top))).size,
        inside: rects.every(
          (r) => r.left >= area.left - 1 && r.right <= area.right + 1,
        ),
      };
    });
  await expect.poll(() => lines(self)).toEqual({ count: 1, inside: true });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "24px";
  });
  await expect.poll(async () => (await lines(author)).count).toBeGreaterThan(1);
  expect((await lines(author)).inside).toBe(true);
  await expect.poll(() => lines(self)).toEqual({ count: 1, inside: true });
  await page.setViewportSize({ width: 570, height: 760 });
  await expect.poll(() => lines(author)).toEqual({ count: 1, inside: true });
  await author.click();
  await expect(button(page, "Send a message")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  const result = c.getThread.output.parse(
    await scenario.owner(c.getThread.name, { threadId: post.id }),
  );
  expect(result.thread.body).toBe(body);
  expect(phone.commands).not.toContain(c.editThread.name);
});

test("a profile photo is visible after upload, replacement and removal without signing in again", async ({
  page,
  scenario,
  phone,
}, info) => {
  await signIn(page, scenario);
  const open = async () => {
    await page.locator(".ab-ws").click();
    await text(page, "Settings").click();
    await page.getByRole("button", { name: /^Edit profile,/ }).click();
    await expect(page.getByLabel("Upload photo")).toBeAttached();
  };
  const image = page.locator(".photo-edit .f-avatar img").last();
  const current = async () =>
    accountCommands.getSession.output.parse(
      await scenario.owner(accountCommands.getSession.name, {}),
    ).member.avatar;
  await open();
  const upload = async (color: string, previous?: string) => {
    const thumb = await page.evaluate((fillStyle) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const brush = canvas.getContext("2d");
      if (!brush) throw Error("No canvas");
      brush.fillStyle = fillStyle;
      brush.fillRect(0, 0, 64, 64);
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    }, color);
    await page.getByLabel("Upload photo").setInputFiles({
      name: "photo.png",
      mimeType: "image/png",
      buffer: Buffer.from(thumb, "base64"),
    });
    await expect
      .poll(current)
      .toMatch(/^\/api\/avatars\/[a-zA-Z0-9_-]+\?v=[0-9a-f]+$/);
    await expect(image).toBeVisible();
    if (previous) await expect(image).not.toHaveAttribute("src", previous);
    await expect
      .poll(() => image.evaluate((e: HTMLImageElement) => e.naturalWidth))
      .toBeGreaterThan(0);
    return (await image.getAttribute("src")) ?? "";
  };
  const first = await upload("#1a3ab1");
  const prior = await current();
  const second = await upload("#b13a1a", first);
  expect(second).not.toEqual(first);
  expect(await current()).not.toEqual(prior);
  await page.screenshot({ path: info.outputPath("112-photo.png") });
  await button(page, "Back").click();
  await button(page, "Back").click();
  await open();
  await expect(image).toHaveAttribute("src", second);
  await button(page, "Change photo").click();
  await text(page, "Remove photo").click();
  await expect.poll(current).toBeFalsy();
  await expect(image).toHaveCount(0);
  expect(phone.commands.filter((n) => n === "me.updateProfile")).toHaveLength(
    3,
  );
});

test("also sending one reply to the channel does not opt in the next reply", async ({
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  await field(page).fill(mirrored);
  const option = page.getByRole("checkbox", { name: /Also send/ });
  await expect(option).toHaveAttribute("aria-checked", "false");
  await option.click();
  await expect(option).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: /Send to thread and/ }).click();
  await expect(posted(page, mirrored)).toBeVisible();
  await field(page).fill(replyOnly);
  await page.screenshot({ path: info.outputPath("113-next-reply.png") });
  await expect.soft(option).toHaveAttribute("aria-checked", "false");
  await button(page, "Send").click();
  await expect(posted(page, replyOnly)).toBeVisible();
  await checkDestinations(scenario);
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    2,
  );
});

test("a reply switched to Issue stays in the thread even if the author previously opted into the channel", async ({
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  const body = "Check the final budget with the launch team.";
  await field(page).fill(body);
  const mirror = page.getByRole("checkbox", { name: /Also send/ });
  await mirror.click();
  await expect(mirror).toBeChecked();
  await button(page, "Issue").click();
  await expect(button(page, "Send as issue")).toBeEnabled();
  await button(page, "Issue").click();
  await expect(mirror).toBeChecked();
  await button(page, "Issue").click();
  await page.screenshot({ path: info.outputPath("issue-before-send.png") });
  await button(page, "Send as issue").click();
  const read = async () =>
    c.listReplies.output
      .parse(
        await scenario.guest(c.listReplies.name, {
          threadId: scenario.threadId,
        }),
      )
      .threads.filter((t) => t.body === body);
  await expect.poll(async () => (await read()).length).toBe(1);
  const [reply] = await read();
  if (!reply) throw Error("The other member cannot read the issue reply.");
  expect(reply.sendToChannel).toBe(false);
  const issue = issueCommands.get.output.parse(
    await scenario.guest(issueCommands.get.name, {
      threadId: reply.id,
      excludePrivateThreads: true,
    }),
  );
  expect(issue).toMatchObject({
    threadId: reply.id,
    projectId: scenario.projectId,
    status: "todo",
  });
  const list = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId: scenario.channelId }),
  );
  expect(list.threads.some((t) => t.id === reply.id)).toBe(false);
  await expect(posted(page, body)).toBeVisible();
  await page.screenshot({ path: info.outputPath("issue-in-thread.png") });
  await button(page, "Back").click();
  await expect(
    page.getByText("Kicking off the mobile pass", { exact: false }).first(),
  ).toBeVisible();
  await expect(posted(page, body)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("channel-after-issue.png") });
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    1,
  );
});

test("a system text change keeps the selected thread tab and its count clear of the fade", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  await page.setViewportSize({ width: 320, height: 640 });
  await phone.fontScale(2);
  const tabs = page.getByRole("tablist", { name: "Thread sections" });
  const replies = tabs.getByRole("tab", { name: /^Replies/ });
  const files = tabs.getByRole("tab", { name: /^Files/ });
  const visible = () =>
    tabs.evaluate((row) => {
      const surface = row.parentElement;
      const button = row.querySelector('[aria-selected="true"]');
      if (!surface || !button) return false;
      const bounds = row.getBoundingClientRect();
      const selected = button.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(row).paddingLeft) - 1;
      return (
        getComputedStyle(surface).backgroundColor ===
          getComputedStyle(row).backgroundColor &&
        getComputedStyle(surface).backgroundColor !== "rgba(0, 0, 0, 0)" &&
        selected.left >= bounds.left + pad &&
        selected.right <= bounds.right - pad
      );
    });
  await expect(tabs).toHaveAttribute("data-more-end", "");
  await expect.poll(visible).toBe(true);
  await replies.focus();
  await page.keyboard.press("End");
  await expect(files).toHaveAttribute("aria-selected", "true");
  await expect(tabs).toHaveAttribute("data-more-start", "");
  await expect.poll(visible).toBe(true);
  await phone.fontScale(1.5);
  await page.setViewportSize({ width: 412, height: 790 });
  await expect.poll(visible).toBe(true);
  await replies.click();
  await expect(replies).toHaveAttribute("aria-selected", "true");
  await expect.poll(visible).toBe(true);
});

test("a project file remains linked when a reply becomes an issue", async ({
  page,
  scenario,
  phone,
}) => {
  await thread(page, scenario);
  const subject = "Confirm the cost of the launch materials.";
  await field(page).fill(`${subject} `);
  await page.getByRole("checkbox", { name: /Also send/ }).check();
  await button(page, "Attach").tap();
  await text(page, "Link a project file").click();
  await text(page, "Campaign.pdf").click();
  await expect(field(page)).toContainText("Campaign.pdf");
  const file = field(page).locator('[data-kind="file"]');
  const expectLinkedFile = async () => {
    await expect(file).toHaveText("Campaign.pdf");
    const bounds = await file.evaluate((el) => {
      const icon = getComputedStyle(el, "::before");
      return {
        glyph:
          icon.content !== "none" &&
          icon.display !== "none" &&
          parseFloat(icon.width) > 0,
        boxes: el.getClientRects().length,
        lines: Math.round(
          el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
        ),
      };
    });
    expect(bounds).toEqual({ glyph: true, boxes: 1, lines: 1 });
  };
  await expectLinkedFile();
  await button(page, "Issue").click();
  await expectLinkedFile();
  await button(page, "Send as issue").click();

  const received = async () =>
    c.listReplies.output
      .parse(
        await scenario.guest(c.listReplies.name, {
          threadId: scenario.threadId,
        }),
      )
      .threads.filter((t) => t.body.includes(subject));
  await expect.poll(async () => (await received()).length).toBe(1);
  const [issue] = await received();
  expect(issue).toMatchObject({
    isIssue: true,
    sendToChannel: false,
    file_mentions: [
      { projectId: scenario.projectId, path: "assets/Campaign.pdf" },
    ],
  });
  const next = "I’ll check the invoice next.";
  await field(page).fill(next);
  await expect(field(page)).toBeFocused();
  await button(page, "Campaign.pdf").tap();
  await expect(page.locator(".m-pdf-paper canvas").first()).toBeVisible();
  await expect.poll(() => phone.mediaResponses.includes(200)).toBe(true);
  await button(page, "Back").tap();
  await expect(field(page)).toHaveText(next);
  expect(await received()).toHaveLength(1);
});

test("the failed issue owns the retry even while a different reply is being written", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  await page.setViewportSize({ width: 320, height: 475 });
  const subject = "Review the local budget notes.";
  await field(page).fill(subject);
  await button(page, "Issue").tap();
  const prefix =
    "JuneBudget2026Drop2FinalPresentation서울캠페인현장비용및지역별최종집행금액상세";
  const keep = `${prefix}검토요청.md`;
  const remove = `${prefix}검토완료.md`;
  await page
    .locator("input[type=file]")
    .last()
    .setInputFiles(
      [keep, remove].map((name) => ({
        name,
        mimeType: "text/markdown",
        buffer: Buffer.from("June report"),
      })),
    );
  for (const name of [keep, remove]) {
    const tile = page.getByRole("listitem", { name, exact: true });
    const label = tile.locator(".m-upload-text > span");
    await expect(label).toHaveText(name);
    await expect(tile.locator(".m-upload-ready")).toHaveText("Uploaded 11 B");
    await expect(tile.locator(".m-upload-ready svg")).toBeVisible();
    expect(
      await label.evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    ).toBe(true);
  }
  await button(page, `Remove ${remove}`).tap();
  await expect(button(page, `Remove ${keep}`)).toBeVisible();
  await expect(button(page, `Remove ${remove}`)).toHaveCount(0);
  expect(await scenario.rejectNextPost()).toBe("rejection-ready");
  await button(page, "Send as issue").tap();
  const pending = page
    .locator("[data-pending-id]")
    .filter({ hasText: subject });
  const retry = pending.getByRole("button", { name: "Try again" });
  await expect(retry).toHaveAccessibleDescription(
    /New issue in this thread.*Couldn't send/,
  );
  await expect(pending).toContainText(keep);
  const attempt = await pending.getAttribute("data-pending-id");
  const next = "Separate reply to follow.";
  await field(page).fill(next);
  await expect(button(page, "Issue")).toHaveAttribute("aria-pressed", "false");
  await retry.tap();
  await expect(pending).toHaveCount(0);
  await expect(field(page)).toHaveText(next);
  const received = c.listReplies.output
    .parse(
      await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
    )
    .threads.filter((t) => t.body.includes(subject));
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    id: attempt,
    isIssue: true,
    sendToChannel: false,
  });
  expect(received[0]?.body).toContain(keep);
  expect(received[0]?.body).not.toContain(remove);
  const card = page.getByRole("button", {
    name: `Open ${keep}, 11 B`,
    exact: true,
  });
  const label = card.locator(".m-file-description b");
  await expect(label).toHaveText(keep);
  await expect(label.locator("span:last-child")).toHaveText(/검토요청\.md$/);
  await card.tap();
  await expect(text(page, "June report")).toBeVisible();
  const title = page.locator(".ab-title b .ab-reader-name");
  await expect(title).toHaveText(keep);
  await expect(title.locator("span:last-child")).toHaveText(/검토요청\.md$/);
  await expect
    .poll(() =>
      title
        .locator("span:last-child")
        .evaluate((part) => part.scrollWidth <= part.clientWidth + 1),
    )
    .toBe(true);
  await button(page, "Back").tap();
  await expect(field(page)).toHaveText(next);
  await phone.fontScale(2.25);
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  await expect(card.locator(".m-file-full")).toHaveText(keep);
  expect(
    await label.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.clientHeight > parseFloat(getComputedStyle(el).lineHeight),
    ),
  ).toBe(true);
  await phone.fontScale(1);
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
  await expect(label.locator("span:last-child")).toHaveText(/검토요청\.md$/);
  await expect(field(page)).toHaveText(next);
  expect(
    phone.commands.filter((name) => name === c.createThread.name),
  ).toHaveLength(2);
});

test("matching failed replies keep their original destinations when retried out of order", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  const shared = "Confirm the June totals before Friday.";
  const nextDraft = "다음 메시지는 조금 있다가 작성할게요.";
  const fieldBox = field(page);
  const enter = async (issue: boolean) => {
    await fieldBox.fill(shared);
    const option = page.getByRole("checkbox", { name: /Also send to/ });
    if (issue) {
      await button(page, "Issue").click();
    } else {
      await option.check();
    }
    expect(await scenario.rejectNextPost()).toBe("rejection-ready");
    await page
      .getByRole("button", {
        name: issue ? /^Send as issue$/ : /^Send to thread and/,
      })
      .last()
      .click();
  };
  const threadMatches = async () =>
    c.listReplies.output
      .parse(
        await scenario.guest(c.listReplies.name, {
          threadId: scenario.threadId,
        }),
      )
      .threads.filter((t) => t.body === shared);
  const channelMatches = async () =>
    c.listThreads.output
      .parse(
        await scenario.guest(c.listThreads.name, {
          channelId: scenario.channelId,
        }),
      )
      .threads.filter((t) => t.body === shared);
  const pending = page.locator("[data-pending-id]").filter({ hasText: shared });
  const retries = pending.getByRole("button", { name: "Try again" });
  await enter(false);
  await expect(retries).toHaveCount(1);
  const channelId = await pending.getAttribute("data-pending-id");
  await enter(true);
  await expect(retries).toHaveCount(2);
  expect(await threadMatches()).toHaveLength(0);
  expect(await channelMatches()).toHaveLength(0);
  const issue = pending.filter({ hasText: "New issue in this thread" });
  await expect(issue).toHaveCount(1);
  expect(channelId).toBeTruthy();
  const issueId = await issue.getAttribute("data-pending-id");
  expect(issueId).toBeTruthy();
  expect(issueId).not.toBe(channelId);
  await fieldBox.fill(nextDraft);
  const retryIssue = issue.getByRole("button", { name: "Try again" });
  await expect(retryIssue).toHaveAccessibleDescription(
    /New issue in this thread/,
  );
  await retryIssue.tap();
  await expect.poll(threadMatches).toHaveLength(1);
  expect((await threadMatches())[0]).toMatchObject({
    id: issueId,
    isIssue: true,
    sendToChannel: false,
  });
  expect(await channelMatches()).toHaveLength(0);
  await expect(retries).toHaveCount(1);
  expect(await pending.getAttribute("data-pending-id")).toBe(channelId);
  await expect(retries).not.toHaveAccessibleDescription(/New issue/);
  await expect(fieldBox).toHaveText(nextDraft);
  await retries.tap();
  await expect(pending).toHaveCount(0);
  await expect.poll(threadMatches).toHaveLength(2);
  await expect.poll(channelMatches).toHaveLength(1);
  const all = await threadMatches();
  expect(
    all.filter((t) => t.id === channelId && t.sendToChannel && !t.isIssue),
  ).toHaveLength(1);
  expect(
    all.filter((t) => t.id === issueId && !t.sendToChannel && t.isIssue),
  ).toHaveLength(1);
  await expect(fieldBox).toHaveText(nextDraft);
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    4,
  );
});

test("a public database is readable on a phone without joining or acquiring write access", async ({
  page,
  scenario,
  phone,
}, info) => {
  await page.setViewportSize({ width: 402, height: 874 });
  const { membership, post: original } = await publicReader(scenario);
  await signIn(page, {
    ...scenario,
    email: scenario.peerEmail,
    password: scenario.peerPassword,
  });
  await page.getByRole("tab", { name: "Data" }).click();
  const warehouse = text(page, "Warehouse");
  await expect(warehouse).toBeVisible();
  await page.screenshot({ path: info.outputPath("134-database-reader.png") });
  await expect(page.getByText("Join on desktop to view")).toHaveCount(0);
  await warehouse.click();
  await text(page, "sales").click();
  const grid = page.locator(".dr-table .m-scroll");
  const firstPage = phone.delayNext("table.rows");
  try {
    await text(page, "orders").click();
    await expect.poll(() => firstPage.received).toBe(true);
    await expect(grid.locator('tbody[aria-busy="true"]')).toBeVisible();
    // Reproduce a browser snapping to the last header while only the
    // skeleton is present. No position has been saved for this table yet.
    await grid.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect
      .poll(() => grid.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
  } finally {
    firstPage.release();
  }
  await expect(text(page, "1001")).toBeVisible();
  await expect
    .poll(() => grid.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeGreaterThan(0);
  // The pinned key and the snap origin must agree after the first page
  // replaces the loading rows. Check the visible cells, not just the colgroup.
  await expect(grid).toHaveJSProperty("scrollLeft", 0);
  const cells = await grid
    .locator("tbody tr")
    .first()
    .locator("td")
    .evaluateAll((row) =>
      row.map((cell) => {
        const { left, right } = cell.getBoundingClientRect();
        return { left, right };
      }),
    );
  const [id, customer, , total] = cells;
  if (!id || !customer || !total) throw Error("Missing order fields");
  expect(customer.left).toBeCloseTo(id.right, 0);
  expect(total.right).toBeLessThanOrEqual(402);
  await grid.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect(grid).not.toHaveAttribute("data-more", "");
  const distance = await grid.evaluate((el) => {
    el.scrollLeft = 96;
    return el.scrollLeft;
  });
  expect(distance).toBeGreaterThan(0);
  // Tap the pinned cell without scrolling the hidden columns back into view.
  const key = await text(page, "1001").boundingBox();
  if (!key) throw Error("The pinned row key was not visible");
  await page.touchscreen.tap(key.x + key.width / 2, key.y + key.height / 2);
  await expect(
    page.locator(".dr-row").getByText("Anna Park", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("135-public-row.png") });
  await button(page, "Customers").click();
  const related = page.getByRole("region", { name: "Discussions" });
  await expect(related.getByRole("heading")).toContainText("Discussions");
  await expect(related.locator("h2 small")).toHaveText("1");
  const post = related.getByRole("button");
  await expect(post).toHaveCount(1);
  await expect(post).toContainText("Please check the delivery status.");
  await expect(post).toContainText("Jinsu Choi");
  await page.screenshot({ path: info.outputPath("public-customer.png") });
  await post.click();
  await expect(posted(page, "Please check the delivery status.")).toBeVisible();
  await expect(text(page, "You can't reply to this thread.")).toBeVisible();
  await expect(button(page, "Join channel")).toHaveCount(0);
  await expect(field(page)).toHaveCount(0);
  // An empty reaction strip would pull the tabs up by its negative hit inset.
  await expect(page.locator(".m-post[data-root] .m-reactions")).toHaveCount(0);
  const reaction = { threadId: original.id, emoji: "👍" };
  await scenario.owner(c.addReaction.name, reaction);
  await button(page, "Back").click();
  await post.click();
  await expect(button(page, "👍 1")).toBeVisible();
  await expect(button(page, "Add reaction")).toHaveCount(0);
  await expect(field(page)).toHaveCount(0);
  await scenario.owner(c.removeReaction.name, reaction);
  await button(page, "Back").click();
  await expect(post).toHaveCount(1);
  await button(page, "Back").click();
  await expect(button(page, "Copy id")).toBeVisible();
  await button(page, "Back").click();
  await expect(text(page, "1001")).toBeVisible();
  await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBe(distance);
  await text(page, "1002").click();
  const detail = page.locator(".dr-row");
  await expect(detail.getByText("Mina Kim", { exact: true })).toBeVisible();
  await expect(detail.getByText("Anna Park", { exact: true })).toHaveCount(0);
  await expect(
    detail.getByText(
      "Confirm delivery details and the full address before dispatch.",
    ),
  ).toBeVisible();
  expect((await membership())?.my_role).toBeNull();
  expect(phone.commands).not.toContain("rdb.join");
  expect(phone.commands).not.toContain("channel.join");
});

test("typing the first table comment does not create a discussion and a late receipt keeps the next draft", async ({
  page,
  scenario,
  phone,
}) => {
  const target = { rdb: scenario.database, schema: "sales", table: "orders" };
  const address = async () =>
    dataChannelCommands.get.output.parse(
      await scenario.owner(dataChannelCommands.get.name, target),
    );
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Data" }).click();
  for (const row of ["Warehouse", "sales", "orders"])
    await text(page, row).click();
  await expect(text(page, "1001")).toBeVisible();
  const open = page.getByRole("button", { name: /^Discussion(,|$)/ }).first();
  await open.click();
  await expect(text(page, "No comments yet")).toBeVisible();
  const message = "Can we deliver both orders on Friday?";
  const next = "I'll ask the drivers.";
  const editor = field(page);
  await expect(editor).toHaveAccessibleName("Comment on orders");
  await editor.fill(message);
  await expect(text(page, "Start the first thread.")).toBeHidden();
  await button(page, "Back").click();
  expect((await address()).channelId).toBeNull();
  expect(phone.commands).not.toContain(c.createThread.name);
  await open.click();
  await expect(editor).toHaveText(message);
  await editor.focus();
  const receipt = phone.delayNext(c.createThread.name);
  try {
    await button(page, "Send").tap();
    await expect.poll(() => receipt.received).toBe(true);
    await expect(editor).toBeEmpty();
    await editor.fill(next);
  } finally {
    receipt.release();
  }
  await expect(posted(page, message)).toBeVisible();
  await expect(editor).toHaveText(next);
  await expect(editor).toBeFocused();
  await button(page, "Back").click();
  await expect(open).toHaveAccessibleName(/1 thread/);
  await open.click();
  await expect(editor).toHaveText(next);
  await expect(
    page.getByRole("article").getByText(message, { exact: true }),
  ).toHaveCount(1);
  const { channelId, threadCount } = await address();
  expect(threadCount).toBe(1);
  if (!channelId) throw Error("No table discussion after sending.");
  const saved = c.listThreads.output.parse(
    await scenario.owner(c.listThreads.name, { channelId }),
  ).threads;
  expect(saved.map((t) => t.body)).toEqual([message]);
  expect(phone.commands.filter((k) => k === c.createThread.name)).toHaveLength(
    1,
  );
});

test("the first comment on a table in a private database mentions a database member without inviting other colleagues", async ({
  page,
  scenario,
  phone,
}) => {
  const { database: rdbId, owner, peerId, minaId } = scenario;
  const roster = async () =>
    rdbCommands.listMembers.output.parse(
      await owner(rdbCommands.listMembers.name, { rdbId }),
    ).members;
  await owner(rdbCommands.update.name, { rdbId, visibility: "private" });
  if ((await roster()).some((p) => p.id === minaId))
    await owner(rdbCommands.removeMember.name, { rdbId, memberId: minaId });
  if (!(await roster()).some((p) => p.id === peerId))
    await owner(rdbCommands.addMembers.name, { rdbId, memberIds: [peerId] });
  const initial = await roster();
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Data" }).click();
  for (const step of ["Warehouse", "sales", "orders"])
    await text(page, step).click();
  await page
    .getByRole("button", { name: /^Discussion(,|$)/ })
    .first()
    .click();
  await expect(text(page, "No comments yet")).toBeVisible();
  await field(page).fill("Could you review this @");
  const choices = page.getByRole("region", { name: "Mentions" });
  const peer = choices.getByRole("button", { name: /Anna Park/ });
  await expect(peer).toBeVisible();
  await expect(choices.getByText("Mina Kim")).toHaveCount(0);
  await peer.tap();
  await expect(field(page)).toContainText("Anna Park");
  const address = { rdb: rdbId, schema: "sales", table: "orders" };
  const read = async () =>
    dataChannelCommands.get.output.parse(
      await owner(dataChannelCommands.get.name, address),
    );
  expect((await read()).channelId).toBeNull();
  await button(page, "Send").tap();
  await expect.poll(async () => (await read()).threadCount).toBe(1);
  const { channelId } = await read();
  if (!channelId) throw Error("The table discussion was not created");
  const peerPosts = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId }),
  ).threads;
  expect(peerPosts).toHaveLength(1);
  expect(peerPosts[0]?.body).toContain(`member://${peerId}`);
  expect(peerPosts[0]?.isPrivate).toBe(false);
  expect(await roster()).toEqual(initial);
  expect(phone.commands).not.toContain(rdbCommands.addMembers.name);
  expect(phone.commands).not.toContain(rdbCommands.join.name);
});

test("loss of database visibility clears a linked entity and retry never joins the database", async ({
  page,
  phone,
  scenario,
}) => {
  const { membership, post } = await publicReader(scenario);
  await signIn(page, {
    ...scenario,
    email: scenario.peerEmail,
    password: scenario.peerPassword,
  });
  await page.getByRole("tab", { name: "Data" }).click();
  for (const row of ["Warehouse", "sales", "orders", "1001"])
    await text(page, row).click();
  await button(page, "Customers").click();
  const discussions = page.getByRole("region", { name: "Discussions" });
  await expect(discussions).toContainText(post.body);
  const change = async (visibility: "public" | "private") =>
    scenario.owner(rdbCommands.update.name, {
      rdbId: scenario.database,
      visibility,
    });
  await change("private");
  await expect(text(page, "Couldn't load this entity")).toBeVisible();
  await expect(text(page, "Anna Park")).toHaveCount(0);
  await expect(text(page, "1001")).toHaveCount(0);
  await expect(discussions).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /customers/i })).toHaveCount(
    0,
  );
  expect(await membership()).toBeUndefined();
  const count = () => phone.commands.filter((k) => k === getEntity.name).length;
  const prior = count();
  const retry = button(page, "Try again");
  const pending = phone.delayNext(getEntity.name);
  try {
    await retry.click();
    await expect.poll(() => pending.received).toBe(true);
    await expect(retry).toBeDisabled();
    await expect(text(page, "Anna Park")).toHaveCount(0);
    await expect(discussions).toHaveCount(0);
    expect(count()).toBe(prior + 1);
  } finally {
    pending.release();
  }
  await expect(retry).toBeEnabled();
  await change("public");
  await expect.poll(async () => (await membership())?.my_role).toBeNull();
  if (await retry.isVisible()) await retry.click();
  await expect(discussions).toContainText(post.body);
  await expect(field(page)).toHaveCount(0);
  expect(phone.commands).not.toContain("rdb.join");
  expect(phone.commands).not.toContain(c.joinChannel.name);
});

test("a storage outage during launch cannot restore a discarded reply or lose the following draft", async ({
  page,
  phone,
  scenario,
}) => {
  await thread(page, scenario);
  const older = "Check the Tuesday launch.";
  const body = "Please send the field notes, not the earlier copy.";
  const next = "I will follow up with accounting.";
  await field(page).fill(older);
  await button(page, "Back").click();
  await page.addInitScript(() => {
    if (sessionStorage.getItem("simulate-loss")) {
      Object.defineProperty(window, "indexedDB", {
        value: undefined,
        configurable: true,
      });
    }
  });
  async function reopen(unavailable: boolean) {
    await page.evaluate((offline) => {
      if (offline) sessionStorage.setItem("simulate-loss", "1");
      else sessionStorage.removeItem("simulate-loss");
    }, unavailable);
    await page.reload();
    await text(page, "discussion").click();
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect(text(page, "I’ll check the numbers.")).toBeVisible();
  }
  await reopen(true);
  const hold = phone.delayNext(c.createThread.name, "request");
  try {
    await field(page).fill(body);
    await button(page, "Send").click();
    await expect.poll(() => hold.received).toBe(true);
    hold.reject = true;
    hold.release();
    await expect(button(page, "Try again")).toBeVisible();
    await field(page).fill(next);
    await reopen(false);
    await expect(field(page)).toHaveText(next);
    await button(page, "Try again").click();
    await expect(posted(page, body)).toHaveCount(1);
    await expect(field(page)).toHaveText(next);
    const stored = c.listReplies.output.parse(
      await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
    );
    expect(stored.threads.filter((t) => t.body === body)).toHaveLength(1);
    expect(
      stored.threads.some((t) => t.body === older || t.body === next),
    ).toBe(false);
    await reopen(true);
    await field(page).fill("Drop the placeholder");
    await field(page).clear();
    await reopen(false);
    await expect(field(page)).toHaveText("");
    await expect(button(page, "Try again")).toHaveCount(0);
    expect(
      phone.commands.filter((n) => n === c.createThread.name),
    ).toHaveLength(2);
  } finally {
    hold.release();
  }
});

test("undo restores only the mirrored attachment after two different failed replies", async ({
  page,
  scenario,
  phone,
}) => {
  await thread(page, scenario);
  const caption = "Use the attached brief.";
  const filename = "Brief.md";
  const canceled = "Ignore this draft estimate.";
  const draft = "다음 검토도 이어갈게요.";
  const failed = async (body: string, mirror: boolean) => {
    const block = phone.delayNext(c.createThread.name, "request");
    try {
      await field(page).fill(body);
      if (mirror) {
        await page
          .locator('input[type="file"]')
          .last()
          .setInputFiles({
            name: filename,
            mimeType: "text/markdown",
            buffer: Buffer.from("# Decisions\n\nWednesday at noon."),
          });
        await expect(button(page, "Remove Brief.md")).toBeVisible();
        const option = page.getByRole("checkbox", { name: /Also send/ });
        await option.click();
        await page.getByRole("button", { name: /Send to thread and/ }).click();
      } else {
        await button(page, "Send").click();
      }
      await expect.poll(() => block.received).toBe(true);
      block.reject = true;
    } finally {
      block.release();
    }
    const row = page.locator("[data-pending-id]").filter({ hasText: body });
    await expect(row.getByRole("status")).toContainText("Couldn't send.");
    return row;
  };
  const first = await failed(caption, true);
  const second = await failed(canceled, false);
  const id = await first.getAttribute("data-pending-id");
  const other = await second.getAttribute("data-pending-id");
  expect(id).toBeTruthy();
  expect(other).toBeTruthy();
  expect(id).not.toBe(other);
  await field(page).fill(draft);
  await scenario.guest(c.addReaction.name, {
    threadId: scenario.threadId,
    emoji: "👍",
  });
  await first.getByRole("button", { name: "Delete" }).click();
  await second.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator("[data-discarded-id]")).toHaveCount(2);
  await page
    .locator(`[data-discarded-id="${id}"]`)
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(first).toHaveAttribute("data-pending-id", id ?? "");
  await expect(first).toContainText(filename);
  await expect(second).toHaveCount(0);
  await expect(field(page)).toHaveText(draft);
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    2,
  );
  await first.getByRole("button", { name: "Try again" }).click();
  await expect(first).toHaveCount(0);
  const asPeer = c.listReplies.output.parse(
    await scenario.guest(c.listReplies.name, { threadId: scenario.threadId }),
  ).threads;
  const [restored] = asPeer.filter((row) => row.id === id);
  expect(restored?.body).toContain("attachment://");
  expect(restored?.sendToChannel).toBe(true);
  expect(
    asPeer.some(
      (row) => row.id === other || row.body === draft || row.body === canceled,
    ),
  ).toBe(false);
  const projections = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId: scenario.channelId }),
  ).threads;
  expect(
    projections
      .filter((row) => row.body.includes(caption))
      .map((row) => row.id),
  ).toEqual([id]);
  await expect(page.locator("[data-discarded-id]")).toHaveCount(0, {
    timeout: 7000,
  });
  await expect(field(page)).toHaveText(draft);
  await posted(page, filename).click();
  await expect(text(page, "Wednesday at noon.")).toBeVisible();
  await button(page, "Back").click();
  await expect(field(page)).toHaveText(draft);
  expect(phone.commands.filter((n) => n === c.createThread.name)).toHaveLength(
    3,
  );
});

test("completing a saved discussion is personal and leaves the linked issue unchanged", async ({
  page,
  phone,
  scenario,
}) => {
  const { threadId, guest, owner } = scenario;
  const item = { threadId };
  const projectState = async () =>
    issueCommands.get.output.parse(await guest(issueCommands.get.name, item))
      .status;
  const mine = async (member: typeof owner, state: "saved" | "completed") =>
    c.later.output
      .parse(await member(c.later.name, { state, excludePrivateThreads: true }))
      .some((row) => row.id === threadId);
  const status = await projectState();
  await guest(c.save.name, item);
  await signIn(page, scenario);
  await button(page, "Later").click();
  await button(page, "Complete").click();
  await expect.poll(() => mine(owner, "completed")).toBe(true);
  expect(await mine(guest, "saved")).toBe(true);
  expect(await projectState()).toBe(status);
  await button(page, "Completed").click();
  await button(page, "Move back to saved").click();
  await expect.poll(() => mine(owner, "saved")).toBe(true);
  await button(page, "Back").click();
  await text(page, "discussion").click();
  await page
    .getByText("Kicking off the mobile pass", { exact: false })
    .first()
    .click();
  await expect(text(page, "I’ll check the numbers.")).toBeVisible();
  await button(page, "Thread menu").click();
  const actions = dialog(page);
  await expect(
    actions.getByRole("button", { name: "Remove from Later" }),
  ).toBeVisible();
  await expect(
    actions.getByRole("button", {
      name: /Mark (as )?completed|Move back to (saved|Later)/,
    }),
  ).toHaveCount(0);
  await actions.getByRole("button", { name: "Remove from Later" }).click();
  await expect.poll(() => mine(owner, "saved")).toBe(false);
  expect(await mine(guest, "saved")).toBe(true);
  expect(await projectState()).toBe(status);
  expect(phone.commands.filter((n) => n === c.complete.name)).toHaveLength(2);
  expect(phone.commands).not.toContain(issueCommands.update.name);
});

test("a delayed caption read follows its project video, never a different file", async ({
  page,
  phone,
  scenario,
}) => {
  const projectId = scenario.projectId;
  const path = "assets/intro.vtt";
  const tree = fileCommands.listTree.output.parse(
    await scenario.owner(fileCommands.listTree.name, { projectId }),
  );
  expect(tree.paths).toContain(path);
  const track = fileCommands.read.output.parse(
    await scenario.owner(fileCommands.read.name, { projectId, path }),
  );
  expect(track.encoding).toBe("utf8");
  expect(track.content).toContain("Northwind launch");
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await text(page, "Dashboard").click();
  await text(page, "assets").click();
  const held = phone.delayNext(fileCommands.read.name);
  try {
    await page.locator('[title="intro.mp4"]').first().click();
    await expect.poll(() => held.received).toBe(true);
    await button(page, "Back").click();
    await page.locator('[title="Outline.wav"]').first().click();
    await expect(page.locator("audio")).toHaveCount(1);
  } finally {
    held.release();
  }
  await expect(page.locator("track")).toHaveCount(0);
  await button(page, "Back").click();
  await page.locator('[title="intro.mp4"]').first().click();
  const subtitles = page.locator("video track");
  await expect(subtitles).toHaveCount(1);
  const content = await subtitles.evaluate(async (el: HTMLTrackElement) =>
    (await fetch(el.src)).text(),
  );
  expect(content).toBe(track.content);
});

test("captions hold the picture steady across gaps, wrapping and a system size change", async ({
  page,
  phone,
  scenario,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await text(page, "Dashboard").click();
  await text(page, "assets").click();
  await page.locator('[title="intro.mp4"]').first().click();
  const frame = page.locator(".fr-vframe");
  const video = frame.locator("video");
  const caption = frame.locator("p.fr-vcap");
  const toggle = button(page, "Captions");
  await expect(frame.locator("track")).toHaveCount(1);
  await button(page, "Play intro.mp4").click();
  await button(page, "Pause intro.mp4").click();
  const seek = async (seconds: number) => {
    await video.evaluate((el: HTMLVideoElement, seconds) => {
      el.currentTime = seconds;
    }, seconds);
  };
  await seek(0.25);
  await toggle.click();
  await expect(caption).toHaveText("Northwind launch");
  const geometry = () =>
    frame.evaluate((el) => {
      const picture = el.getBoundingClientRect();
      const controls = el.querySelector(".fr-vbar")?.getBoundingClientRect();
      return {
        top: picture.top,
        height: picture.height,
        controls: controls?.bottom,
        band: el.hasAttribute("data-band"),
        bottom: picture.bottom + parseFloat(getComputedStyle(el).marginBottom),
      };
    });
  await expect.poll(async () => (await geometry()).band).toBe(true);
  const short = await geometry();
  const firstSize = await caption.evaluate((el) =>
    parseFloat(getComputedStyle(el).fontSize),
  );
  await seek(1.05);
  await expect(caption).toHaveText("");
  await expect(caption).toBeHidden();
  expect(await geometry()).toEqual(short);
  await seek(1.7);
  await expect(caption).toContainText("서울 캠페인");
  await expect(caption).toBeVisible();
  expect(await geometry()).toEqual(short);
  async function checkBounds() {
    const picture = await geometry();
    const box = await caption.boundingBox();
    if (!box) throw new Error("No subtitle on the paused frame");
    expect(box.y).toBeGreaterThan(picture.top + picture.height);
    expect(box.y + box.height).toBeLessThanOrEqual(picture.bottom);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    return box.height;
  }
  const regular = await checkBounds();
  await phone.captionScale(1.5);
  await expect
    .poll(() =>
      caption.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    )
    .toBeCloseTo(firstSize * 1.5);
  await expect
    .poll(async () => (await geometry()).bottom)
    .toBeGreaterThan(short.bottom);
  expect(await checkBounds()).toBeGreaterThan(regular);
  await toggle.click();
  await expect(caption).toHaveCount(0);
  await expect.poll(async () => (await geometry()).band).toBe(false);
});

test("returning Home restores only row counts and a sent file opens from overflow", async ({
  page,
  scenario,
  phone,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  const saved = () =>
    page.evaluate(
      () =>
        new Promise<unknown[]>((resolve, reject) => {
          const connection = indexedDB.open("work-system-mobile-home", 1);
          connection.onsuccess = () => {
            const db = connection.result;
            if (!db.objectStoreNames.contains("rows")) {
              db.close();
              return reject(
                new Error("The row store has not been initialized."),
              );
            }
            const rows = db.transaction("rows").objectStore("rows").getAll();
            rows.onsuccess = () =>
              resolve(rows.result.map((row) => JSON.parse(row)));
            rows.onerror = () => reject(rows.error);
            db.close();
          };
          connection.onerror = () => reject(connection.error);
        }),
    );
  await signIn(page, scenario);
  await expect.poll(saved).toEqual([{ workspace: 4, projects: [3] }]);
  const hold = phone.delayNext(c.listChannels.name);
  try {
    await page.reload();
    await expect.poll(() => hold.received).toBe(true);
    const workspace = page.getByRole("region", { name: "Workspace channels" });
    const projects = page.getByRole("region", {
      name: "Projects",
      exact: true,
    });
    await expect(workspace.locator(".f-skel.icon")).toHaveCount(4);
    await expect(projects.locator(".f-skel.icon")).toHaveCount(4);
    await expect(text(page, "Dashboard")).toHaveCount(0);
    await expect(text(page, "discussion")).toHaveCount(0);
    await expect(button(page, "Sent")).toBeEnabled();
  } finally {
    hold.release();
  }
  await expect(text(page, "discussion")).toBeVisible();
  await button(page, "Sent").click();
  await button(page, "Conversation: All conversations").click();
  const project = page.getByRole("button", {
    name: "discussion Dashboard",
    exact: true,
  });
  await expect(project).toBeVisible();
  const campaign = button(page, "campaign-files");
  await expect(campaign).toBeVisible();
  await page.getByRole("searchbox").fill("Dashboard");
  await expect(project).toBeVisible();
  await expect(campaign).toHaveCount(0);
  await page.getByRole("searchbox").clear();
  await campaign.click();
  await expect(button(page, "Conversation: # campaign-files")).toBeVisible();
  const files = page.getByRole("button", {
    name: /3 files: Campaign\.pdf, Outline\.wav, Campaign notes\.md/,
  });
  await expect(files).toHaveCount(1);
  await expect(files.locator(".att-chip.more")).toHaveText("+1");
  await page.setViewportSize({ width: 320, height: 640 });
  const overflow = files.locator(".att-chip.more");
  await expect(overflow).toHaveText("+2");
  await overflow.click();
  await expect(text(page, "Campaign notes.md")).toBeVisible();
  await text(page, "Campaign notes.md").click();
  await expect(text(page, "This is a read-only attachment.")).toBeVisible();
  await button(page, "Back").click();
  await expect(text(page, "Outline.wav")).toBeVisible();
  await button(page, "Back").click();
  await expect(files).toHaveCount(1);
  await button(page, "Back").click();
  await page.locator(".ab-ws").click();
  await button(page, "Sign out").click();
  await dialog(page)
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await expect(page.getByPlaceholder("team.example.com")).toBeVisible();
  expect(await saved()).toEqual([]);
});

test("Earlier attributes raw public messages without mistaking blank lines for a new author", async ({
  page,
  scenario,
  phone,
}, info) => {
  const { owner, guest, channelId } = scenario;
  const send = (
    author: typeof owner,
    body: string,
    visibility: "public" | "private" = "public",
  ) =>
    author(c.createThread.name, {
      id: randomUUID(),
      channelId,
      body,
      visibility,
    });
  await send(guest, "One detail for the phone.\n\nKeep the title short.");
  await send(owner, "Not for the mobile reader.", "private");
  await send(owner, "저장하면 알려 주세요.");
  const title = "Where should this go next?";
  await send(guest, title);
  await signIn(page, scenario);
  await text(page, "discussion").click();
  await posted(page, title).click();
  await button(page, "Thread menu").click();
  await button(page, "View context").click();
  await expect(text(page, "Sent as written. No summary yet.")).toBeVisible();
  const list = page.getByRole("list", { name: "Earlier messages, as sent" });
  const first = list
    .locator(":scope > li")
    .filter({ hasText: "Keep the title short." });
  await expect(first).toContainText("Anna Park");
  await expect(first).toContainText("One detail for the phone.");
  await expect(first.locator("time")).toHaveAttribute(
    "datetime",
    /^\d{4}-\d{2}-/,
  );
  await expect(list.locator(":scope > li").last()).toContainText("Jinsu Choi");
  await expect(list.locator(":scope > li").last()).toContainText(
    "저장하면 알려 주세요.",
  );
  await expect(list).not.toContainText("Not for the mobile reader.");
  await expect(list).not.toContainText("posted_at=");
  await expect(list).not.toContainText(title);
  await page.screenshot({
    path: info.outputPath("earlier-public-sources.png"),
  });
  await button(page, "Back").click();
  await expect(posted(page, title)).toBeVisible();
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a reader can type after returning from context and keep an earlier reply in view", async ({
  page,
  scenario,
  phone,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await thread(page, scenario);
  const input = field(page);
  const scroll = page.locator(".m-timeline > .m-scroll");
  const end = () =>
    scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const earlier = text(page, "I’ll check the numbers.");
  await expect(earlier).toBeInViewport();
  await input.fill("Let me check the chart.");
  await button(page, "Thread menu").click();
  await button(page, "View context").click();
  await expect(
    page.getByRole("tab", { name: "Earlier", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Body", exact: true }).click();
  await expect(
    page.getByText("Kicking off the mobile pass", { exact: false }).first(),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("member://");
  await page.getByRole("tab", { name: "Replies", exact: true }).click();
  await expect(text(page, "Sent as written. No summary yet.")).toBeVisible();
  await button(page, "Back").click();
  await expect(input).toHaveText("Let me check the chart.");
  await input.click();
  await page.setViewportSize({ width: 412, height: 518 });
  await expect.poll(end).toBeLessThan(3);
  await input.fill("The next person is @");
  await expect(page.getByLabel("Mentions").getByText("Mina Kim")).toBeVisible();
  await input.fill("Please check the caption.\nI’ll add another source.");
  await expect(page.getByLabel("Mentions")).not.toBeVisible();
  await expect.poll(end).toBeLessThan(3);
  await expect(earlier).toBeInViewport({ ratio: 1 });
  await scroll.evaluate((el) => el.scrollTo(0, 0));
  await expect.poll(end).toBeGreaterThan(70);
  const note = "I can share the link now.";
  await scenario.guest(c.createThread.name, {
    id: randomUUID(),
    channelId: scenario.channelId,
    parentThreadId: scenario.threadId,
    body: note,
  });
  const latest = button(page, "New replies");
  await expect(latest).toBeVisible();
  const jump = await latest.evaluate((el) => {
    const { left, right, top, bottom, height } = el.getBoundingClientRect();
    const draft = el.closest(".m-page")?.querySelector(".m-compose-card");
    const at = (y: number) =>
      el.contains(document.elementFromPoint((left + right) / 2, y));
    return {
      target: Math.round(height + 8),
      before: at(top - 3),
      after: at(bottom + 3),
      gap: Math.round((draft?.getBoundingClientRect().top ?? 0) - bottom),
    };
  });
  expect([44, 48]).toContain(jump.target);
  expect(jump).toMatchObject({ before: true, after: true, gap: 12 });
  expect(await scroll.evaluate((el) => el.scrollTop)).toBeLessThan(2);
  await button(page, "New replies").click();
  await expect(text(page, note)).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveJSProperty(
    "innerText",
    "Please check the caption.\nI’ll add another source.",
  );
  expect(phone.commands).not.toContain(c.createThread.name);
});

for (const kind of ["data", "mixed"] as const) {
  test(`a ${kind} pull drops a database while the reviewer is writing`, async ({
    page,
    scenario,
    phone,
  }) => {
    const { owner, guest, database, threadId } = scenario;
    const db = { rdbId: database };
    const current = rdbCommands.list.output
      .parse(await guest(rdbCommands.list.name, {}))
      .rdbs.find((v) => v.id === database);
    if (current?.my_role) await guest(rdbCommands.leave.name, db);
    await owner(rdbCommands.update.name, { ...db, visibility: "public" });
    const race = await startIssueRace(scenario, kind);
    const priority = "low";
    await expect(
      owner(issueCommands.update.name, {
        threadId,
        status: race.status,
        priority,
        issueOnly: true,
      }),
    ).rejects.toThrow(/409/);
    await race.verifyRefused({ priority });
    await owner(issueCommands.update.name, {
      threadId,
      priority,
      issueOnly: true,
    });
    const pullRequestId = await race.verifyExplicitSave({ priority });
    if (!pullRequestId) throw Error("Missing linked discussion");
    await signIn(page, {
      ...scenario,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await text(page, "discussion").click();
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    const title = "Update the June campaign";
    await posted(page, title).click();
    const changes = page.locator('[data-slot="data-changes"]');
    await expect(changes).toContainText("Warehouse");
    await expect(changes.locator(".pd-card .pd-name")).toHaveText("orders");
    await expect(page.locator(".m-pr-lines")).toHaveCount(1);
    await expect(page.locator(".m-pr-title")).toHaveText(title);
    expect(phone.commands).toContain(dataPullCommands.get.name);
    const note = "I need to check the source first.";
    await field(page).fill(note);
    const prior = phone.delayNext(dataPullCommands.get.name);
    try {
      await owner(c.addReaction.name, { threadId: pullRequestId, emoji: "👍" });
      await phone.lifecycle("pause");
      await phone.lifecycle("resume");
      await expect.poll(() => prior.received).toBe(true);
      await owner(rdbCommands.update.name, { ...db, visibility: "private" });
      await expect(changes).not.toContainText("Warehouse");
    } finally {
      prior.release();
    }
    await expect(changes).toContainText(
      "Changes in a database you can't access",
    );
    await expect(changes).not.toContainText(/Warehouse|orders|sales/);
    await expect(field(page)).toHaveText(note);
    const hidden = dataPullCommands.get.output.parse(
      await guest(dataPullCommands.get.name, {
        pullRequestId,
        includeReviewState: true,
      }),
    );
    expect(hidden.databases).toEqual([{ access: "restricted" }]);
    await owner(rdbCommands.update.name, { ...db, visibility: "public" });
    await expect(changes).toContainText("Warehouse");
    await expect(field(page)).toHaveText(note);
    expect(phone.commands).not.toContain(c.createThread.name);
    expect(scenario.issueResponses).toEqual([409, 200]);
  });
}

test("returning from a sorted record keeps the measured column and horizontal scroll position", async ({
  page,
  scenario,
  phone,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Data" }).click();
  for (const name of ["Warehouse", "sales", "orders"])
    await text(page, name).click();
  const table = page.getByRole("table", { name: "orders rows" });
  const start = table.locator("tbody button").first();
  const notes = table.locator("thead th").last();
  const measure = () =>
    notes.evaluate((el) => {
      const { left, width } = el.getBoundingClientRect();
      return [Math.round(left), Math.round(width)] as const;
    });
  await expect(start).toBeVisible();
  // Only the initial page contains long notes. Descending puts nulls first.
  await button(page, "Sort rows").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^notes(?: |$)/ })
    .click();
  await expect(notes).toHaveAttribute("aria-sort", "ascending");
  await notes.getByRole("button").tap();
  await expect(notes).toHaveAttribute("aria-sort", "descending");
  await expect(notes.getByRole("button")).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(start).toBeEnabled();
  const before = await measure();
  expect(before[0] + before[1]).toBeLessThanOrEqual(413);
  const key = await start.getAttribute("aria-label");
  // Locator.tap scrolls the underlying cell into view even though it is
  // already pinned. Tap the visible key exactly where a finger would land.
  const target = await start.boundingBox();
  if (!target) throw Error("The pinned row is not visible.");
  await page.touchscreen.tap(
    target.x + target.width / 2,
    target.y + target.height / 2,
  );
  await expect(button(page, "Copy id")).toBeVisible();
  await button(page, "Back").click();
  await expect(start).toHaveAttribute("aria-label", key ?? "");
  await expect.poll(measure).toEqual(before);
  await button(page, "Reset view").click();
  await expect(start).toHaveAccessibleName("Row 1. id, 1001. Open details");
  await expect
    .poll(async () => (await measure())[0])
    .toBeGreaterThan(before[0]);
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("a row has one details action across touch, keyboard navigation and paging", async ({
  page,
  scenario,
  phone,
}) => {
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Data" }).click();
  for (const name of ["Warehouse", "sales", "orders"])
    await text(page, name).click();
  const table = page.getByRole("table", { name: "orders rows" });
  const actions = table.locator("tbody button");
  await expect(actions).toHaveCount(50);
  const first = button(page, "Row 1. id, 1001. Open details");
  await expect(first).toBeVisible();
  await expect(first).toHaveAttribute("tabindex", "0");
  await expect(
    table.getByRole("columnheader", { name: /customer/ }),
  ).toHaveCount(1);
  const customer = table.getByRole("cell", { name: "Mina Kim", exact: true });
  await customer.tap();
  await expect(
    text(
      page,
      "Confirm delivery details and the full address before dispatch.",
    ),
  ).toBeVisible();
  await button(page, "Back").click();
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(actions.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(actions.last()).toBeFocused();
  await expect(actions.last()).toHaveAccessibleName(/Row 50\..*1050/);
  await button(page, "Show 12 more").click();
  await expect(actions).toHaveCount(62);
  await actions.last().focus();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(page, "Customers")).toBeVisible();
  await expect(text(page, "1001")).toBeVisible();
  expect(phone.commands).not.toContain(c.createThread.name);
});

test("editing a summary keeps the links and the reply draft across a missed save and a new reply", async ({
  page,
  scenario,
  phone,
}) => {
  const { guest, threadId, peerId, memberId, projectId, channelId } = scenario;
  const part = "preceding";
  const initial = `[@Alex](member://${memberId}) [@Alex](member://${peerId}) checked [README.md](/projects/${projectId}/files/README.md).`;
  const later = "The campaign is ready.";
  const original = async () =>
    c.getThread.output.parse(await guest(c.getThread.name, { threadId })).thread
      .body;
  const read = async () =>
    contextCommands.getThread.output.parse(
      await guest(contextCommands.getThread.name, {
        threadId,
        parts: [part],
        summariesOnly: true,
        excludePrivateThreads: true,
      }),
    ).summaries.preceding;
  const body = await original();
  await guest(contextCommands.editThread.name, {
    threadId,
    part,
    summary: initial,
  });
  await thread(page, scenario);
  await field(page).fill(later);
  await button(page, "Thread menu").click();
  await button(page, "View context").click();
  await expect(text(page, "README.md")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("member://");
  await page.getByRole("tab", { name: "Body", exact: true }).click();
  await expect(
    page.getByText("Kicking off the mobile pass", { exact: false }).first(),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Earlier", exact: true }).click();
  await button(page, "Edit").click();
  const editor = page.getByRole("textbox", { name: "Edit Earlier" });
  await expect(editor).toBeVisible();
  await expect(editor).not.toContainText("member://");
  await expect(editor.locator('[data-kind="person"]')).toHaveCount(2);
  await expect(editor.locator('[data-kind="file"]')).toHaveCount(1);
  await button(page, "Cancel").click();
  await expect(editor).toHaveCount(0);
  await button(page, "Edit").click();
  await expect(editor).toBeFocused();
  const sentence = " Verified both destinations.";

  await page.keyboard.insertText(sentence);
  const save = phone.delayNext(contextCommands.editThread.name, "request");
  try {
    await button(page, "Save").click();
    await expect.poll(() => save.received).toBe(true);
    await guest(c.createThread.name, {
      id: randomUUID(),
      channelId,
      parentThreadId: threadId,
      body: "One more line arrived during the save.",
    });
    expect((await read())?.summary).toBe(initial);
  } finally {
    save.reject = true;
    save.release();
  }
  const error = page
    .getByRole("alert")
    .filter({ hasText: "Couldn't save the summary." });
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(error).toContainText(
    "Your text is kept. Tap Save to try again.",
  );
  const switchNote = "Save or cancel to switch sections.";
  await expect(
    page.getByRole("tablist", { name: "Thread context" }),
  ).toHaveAccessibleDescription(switchNote);
  const otherTab = page.getByRole("tab", { name: "Body", exact: true });
  await expect(otherTab).toBeDisabled();
  await expect(otherTab).toHaveAccessibleDescription(switchNote);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText(sentence.trim());
  await button(page, "Save").click();
  await expect
    .poll(read)
    .toMatchObject({ summary: initial + sentence, editedBy: memberId });
  await button(page, "Reset").click();
  await expect(text(page, "Reset the Earlier summary?")).toBeVisible();
  await expect(dialog(page)).toContainText("Your edits will be discarded.");
  await dialog(page)
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await read())?.summary).toBe(initial + sentence);
  await button(page, "Reset").click();
  await dialog(page)
    .getByRole("button", { name: "Reset", exact: true })
    .click();
  await expect.poll(async () => (await read())?.editedBy).toBeNull();
  expect(await original()).toBe(body);
  expect(
    phone.commands.filter((n) => n === contextCommands.editThread.name),
  ).toHaveLength(3);
  await button(page, "Back").click();
  await expect(field(page)).toHaveJSProperty("innerText", later);
  await expect(
    text(page, "One more line arrived during the save."),
  ).toBeVisible();
});

test("a committed summary reset retries only the failed reconstruction", async ({
  page,
  scenario,
  phone,
}) => {
  const { guest, threadId } = scenario;
  const part = "preceding";
  const edit = contextCommands.editThread;
  const get = contextCommands.getThread;
  const summary = "Please review the customer list.";
  await guest(edit.name, { threadId, part, summary });
  const read = async () =>
    get.output.parse(
      await guest(get.name, {
        threadId,
        parts: [part],
        summariesOnly: true,
        excludePrivateThreads: true,
      }),
    ).summaries.preceding;
  await thread(page, scenario);
  await button(page, "Thread menu").click();
  await button(page, "View context").click();
  await expect(text(page, summary)).toBeVisible();
  await button(page, "Reset").click();
  const prompt = dialog(page);
  await expect(prompt).toContainText("The edits will be discarded.");
  await expect(prompt).not.toContainText("Your edits");
  await expect(
    prompt.getByRole("button", { name: "Reset", exact: true }),
  ).toBeVisible();
  const nextRead = phone.delayNext(get.name, "request");
  try {
    await prompt.getByRole("button", { name: "Reset", exact: true }).click();
    await expect.poll(async () => (await read())?.editedBy).toBeNull();
    await expect.poll(() => nextRead.received).toBe(true);
  } finally {
    nextRead.reject = true;
    nextRead.release();
  }
  const panel = page.locator("#m-thread-panel");
  await expect(
    panel.getByRole("button", { name: "Try again", exact: true }),
  ).toBeVisible();
  await expect(panel).not.toContainText(summary);
  const count = () =>
    phone.commands.filter((name) => name === edit.name).length;
  expect(count()).toBe(1);
  await button(page, "Try again").click();
  await expect(panel).toContainText("Sent as written. No summary yet.");
  await expect(button(page, "Reset")).toHaveCount(0);
  expect(count()).toBe(1);
  await button(page, "Back").click();
  await expect(text(page, "I’ll check the numbers.")).toBeVisible();
});

test("a member returns to an archived channel and recovers a draft when the owner reopens it", async ({
  page,
  phone,
  scenario,
}) => {
  const name = "pop-up-sale";
  const { id: channelId } = c.createChannel.output.parse(
    await scenario.owner(c.createChannel.name, { name }),
  );
  await scenario.guest(c.joinChannel.name, { channelId });
  const posts = async () =>
    c.listThreads.output.parse(
      await scenario.owner(c.listThreads.name, { channelId }),
    ).threads;
  await address(page, scenario.origin);
  await page.getByLabel("Email", { exact: true }).fill(scenario.peerEmail);
  await page
    .getByLabel("Password", { exact: true })
    .fill(scenario.peerPassword);
  await button(page, "Sign in").click();
  await text(page, name).click();
  const draft = "다음 행사 일정을 정리해 둘게요.";
  await field(page).fill(draft);
  await expect.poll(phone.online).toBe(true);
  await phone.lifecycle("pause");
  await expect.poll(phone.online).toBe(false);
  await scenario.owner(c.archiveChannel.name, { channelId });
  await phone.lifecycle("resume");
  await expect(
    text(page, "This channel is archived. You can still read it."),
  ).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  await expect(button(page, "Send")).toHaveCount(0);
  expect(await posts()).toHaveLength(0);
  await expect.poll(phone.online).toBe(true);
  await scenario.owner(c.unarchiveChannel.name, { channelId });
  await expect(field(page)).toHaveText(draft);
  await button(page, "Send").click();
  await expect
    .poll(posts)
    .toMatchObject([{ authorId: scenario.peerId, body: draft }]);
  await expect(field(page)).toHaveText("");
});

test("a delayed reset cannot erase a newer edit from another member", async ({
  page,
  scenario,
  phone,
}) => {
  const { guest, threadId, peerId } = scenario;
  const { editThread: edit, getThread: get } = contextCommands;
  const part = "preceding";
  const first = "Please check with the supplier.";
  const latest = "Friday is confirmed. 금요일 마감입니다.";
  await guest(edit.name, { threadId, part, summary: first });
  const read = async () =>
    get.output.parse(
      await guest(get.name, {
        threadId,
        parts: [part],
        summariesOnly: true,
        excludePrivateThreads: true,
      }),
    ).summaries.preceding;
  await thread(page, scenario);
  const draft = "Keep this reply until the quote arrives.";
  await field(page).fill(draft);
  await button(page, "Thread menu").click();
  await button(page, "View context").click();
  await expect(text(page, first)).toBeVisible();
  await button(page, "Reset").click();
  const hold = phone.delayNext(edit.name, "request");
  try {
    await dialog(page)
      .getByRole("button", { name: "Reset", exact: true })
      .click();
    await expect.poll(() => hold.received).toBe(true);
    await guest(edit.name, { threadId, part, summary: latest });
    expect(await read()).toMatchObject({ summary: latest, editedBy: peerId });
  } finally {
    hold.release();
  }
  await expect(
    page.getByRole("alert").filter({ hasText: "Couldn't reset the summary." }),
  ).toBeVisible();
  await expect(text(page, latest)).toBeVisible();
  expect(await read()).toMatchObject({ summary: latest, editedBy: peerId });
  expect(phone.commands.filter((cmd) => cmd === edit.name)).toHaveLength(1);
  await button(page, "Back").click();
  await expect(field(page)).toHaveJSProperty("innerText", draft);
});

test("the owner adds a colleague to general and archives it without losing the colleague’s post", async ({
  page,
  scenario,
  phone,
}) => {
  const channels = c.listChannels.output.parse(
    await scenario.owner(c.listChannels.name, {}),
  );
  const general = channels.find(
    (ch) => ch.isDefault && ch.type === "workspace",
  );
  if (!general) throw Error("Missing the default workspace channel.");
  const channelId = general.id;
  const read = async () =>
    c.getChannel.output.parse(
      await scenario.guest(c.getChannel.name, { channelId }),
    );
  expect(await read()).toMatchObject({ joined: false, canManage: false });
  await signIn(page, scenario);
  const workspace = page.getByRole("region", { name: "Workspace channels" });
  await workspace.getByText(general.name, { exact: true }).click();
  await button(page, "Conversation menu").click();
  await text(page, "Members").click();
  await button(page, "Add people").click();
  await page
    .getByRole("textbox", { name: "Add people", exact: true })
    .fill("Anna");
  await expect(text(page, "1 match")).toBeAttached();
  await text(page, "Anna Park").click();
  await button(page, "Add 1 person").click();
  await expect.poll(async () => (await read()).joined).toBe(true);
  const note = "The receipt is in the shared folder.";
  await scenario.guest(c.createThread.name, {
    id: randomUUID(),
    channelId,
    body: note,
  });
  await button(page, "Back").click();
  await expect(text(page, note)).toBeVisible();
  await button(page, "Conversation menu").click();
  await text(page, "Channel details").click();
  await expect(page.getByText(/can’t be left or archived/)).toHaveCount(0);
  await text(page, "Archive channel").click();
  await dialog(page)
    .getByRole("button", { name: "Archive", exact: true })
    .click();
  await expect.poll(async () => (await read()).archived).toBe(true);
  await expect(workspace.getByText(general.name, { exact: true })).toHaveCount(
    0,
  );
  await button(page, "Add a workspace channel").click();
  await text(page, "Browse channels").click();
  await button(page, "Archived").click();
  const archivedRoom = page.getByRole("button", {
    name: /^# general, archived/,
  });
  await expect(archivedRoom).toContainText(
    /Archived on [A-Z][a-z]{2} \d{1,2}, \d{4}/,
  );
  await archivedRoom.click();
  await expect(text(page, note)).toBeVisible();
  await expect(
    text(page, "This channel is archived. You can still read it."),
  ).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  await button(page, "Conversation menu").click();
  await expect(text(page, "Edit details")).toHaveCount(0);
  await text(page, "Unarchive channel").click();
  await dialog(page)
    .getByRole("button", { name: "Unarchive", exact: true })
    .click();
  await expect(field(page)).toBeVisible();
  expect(await read()).toMatchObject({ joined: true, archived: false });
  const list = c.listThreads.output.parse(
    await scenario.guest(c.listThreads.name, { channelId }),
  );
  expect(list.threads.filter((v) => v.body === note)).toHaveLength(1);
  expect(
    phone.commands.filter((name) => name === c.addMembers.name),
  ).toHaveLength(1);
});

test("a member leaves and rejoins the project default channel without joining the workspace default", async ({
  page,
  scenario,
  phone,
}) => {
  const channels = c.listChannels.output.parse(
    await scenario.guest(c.listChannels.name, {}),
  );
  const general = channels.find(
    (ch) => ch.isDefault && ch.projectId === scenario.projectId,
  );
  if (!general) throw Error("Missing the default project channel.");
  const channelId = general.id;
  const read = async () =>
    c.getChannel.output.parse(
      await scenario.guest(c.getChannel.name, { channelId }),
    );
  await scenario.guest(c.joinChannel.name, { channelId });
  await address(page, scenario.origin);
  await page.getByLabel("Email", { exact: true }).fill(scenario.peerEmail);
  await page
    .getByLabel("Password", { exact: true })
    .fill(scenario.peerPassword);
  await button(page, "Sign in").click();
  await text(page, general.name).click();
  await button(page, "Conversation menu").click();
  await text(page, "Channel details").click();
  await expect(text(page, "Archive channel")).toHaveCount(0);
  await expect(text(page, "Edit details")).toHaveCount(0);
  await text(page, "Leave channel").click();
  await dialog(page)
    .getByRole("button", { name: "Leave channel", exact: true })
    .click();
  await expect.poll(async () => (await read()).joined).toBe(false);
  await button(page, "Browse channels").click();
  const project = page.getByRole("region", { name: "Dashboard", exact: true });
  await project
    .getByRole("button", { name: `Join # ${general.name}`, exact: true })
    .click();
  await expect.poll(async () => (await read()).joined).toBe(true);
  await page
    .getByRole("status")
    .getByRole("button", { name: "Open", exact: true })
    .click();
  await expect(field(page)).toBeVisible();
  await expect(
    page.getByRole("status").getByRole("button", { name: "Open", exact: true }),
  ).toHaveCount(0);
  const joined = c.listChannels.output.parse(
    await scenario.guest(c.listChannels.name, { joinedOnly: true }),
  );
  expect(joined.some((v) => v.isDefault && v.type === "workspace")).toBe(false);
  expect(
    phone.commands.filter((name) => name === c.leaveChannel.name),
  ).toHaveLength(1);
  expect(
    phone.commands.filter((name) => name === c.joinChannel.name),
  ).toHaveLength(1);
});

test("a blocked Send never queues a reply and an unrelated upload cannot hide a failed attachment", async ({
  page,
  scenario,
  phone,
}, info) => {
  await thread(page, scenario);
  const note = "두 개의 자료를 첨부합니다.";
  const failedName = "Campaign brief.pdf";
  const uploadInput = page.locator('input[type="file"]').last();
  const send = button(page, "Send");
  const posts = () =>
    phone.commands.filter((n) => n === c.createThread.name).length;
  async function pressBlocked() {
    await expect(send).toHaveAttribute("aria-disabled", "true");
    const rect = await send.boundingBox();
    if (!rect) throw Error("The send action is offscreen.");
    await page.touchscreen.tap(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    );
  }
  await field(page).fill(note);
  const first = phone.delayNext(c.upload.name, "request");
  try {
    await uploadInput.setInputFiles({
      name: failedName,
      mimeType: "application/pdf",
      buffer: Buffer.from("First draft"),
    });
    await expect.poll(() => first.received).toBe(true);
    await pressBlocked();
    await expect(
      text(page, "Not sent. Tap Send after the upload."),
    ).toBeVisible();
    await expect(page.locator(".m-upload-text")).toContainText("Uploading");
    await expect(page.locator(".m-upload-ready")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("upload-pressed.png") });
    first.reject = true;
  } finally {
    first.release();
  }
  const error = page.locator(".m-upload-reason");
  const advice = text(page, "Not sent. Try again or remove, then tap Send.");
  await expect(error).toContainText("Couldn't upload");
  await expect(page.locator(".m-upload-ready")).toHaveCount(0);
  await expect(advice).toBeVisible();
  await uploadInput.setInputFiles({
    name: "Notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Ready"),
  });
  await expect(page.locator(".m-upload-list")).toContainText("7 B");
  await expect(advice).toBeVisible();
  await expect(error).toBeVisible();
  await expect(send).toHaveAccessibleDescription(/Campaign brief\.pdf/);
  await page.screenshot({ path: info.outputPath("one-failed.png") });
  expect(posts()).toBe(0);
  await button(page, "Try again, Campaign brief.pdf").click();
  await expect(error).toHaveCount(0);
  await expect(advice).toHaveCount(0);
  await expect(send).toBeEnabled();
  await expect(field(page)).toHaveJSProperty("innerText", note);
  expect(posts()).toBe(0);
  await send.tap();
  const get = async () =>
    c.listReplies.output
      .parse(
        await scenario.guest(c.listReplies.name, {
          threadId: scenario.threadId,
        }),
      )
      .threads.filter((post) => post.body.includes(note));
  await expect.poll(async () => (await get()).length).toBe(1);
  expect(posts()).toBe(1);
  const message = (await get())[0]?.body ?? "";
  expect(message.match(/attachment:\/\//g)).toHaveLength(2);
  expect(message).toMatch(/Campaign brief\.pdf[\s\S]*Notes\.md/);
});

test("Hangul search highlights retain PDF glyph positions across pages and rotation", async ({
  page,
  phone,
  scenario,
}) => {
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await text(page, "Dashboard").click();
  await text(page, "assets").click();
  await text(page, "안내서.pdf").click();
  await expect(page.locator(".m-pdf-paper canvas").first()).toBeVisible({
    timeout: 15000,
  });
  async function search(query: string, expected: string) {
    await page.getByRole("searchbox").fill(query);
    await expect(text(page, expected)).toBeVisible();
  }
  async function hit(n: number, width: number) {
    const active = page.locator(
      `.m-pdf-paper[aria-label="Page ${n}"] rect[data-current]`,
    );
    await expect(active).toHaveAttribute("x", "22");
    await expect
      .poll(async () => Number(await active.getAttribute("width")))
      .toBeCloseTo(width);
    await expect(active).toBeInViewport();
  }
  await button(page, "Find in PDF").click();
  await search("한", "1 of 3");
  await hit(2, 11);
  await button(page, "Next result").click();
  await expect(text(page, "2 of 3")).toBeVisible();
  await hit(2, 11);
  await button(page, "Next result").click();
  await hit(3, 11);
  await button(page, "Close find").click();
  await expect(page.locator("rect[data-find]")).toHaveCount(0);
  await button(page, "File menu").click();
  await text(page, "Rotate").click();
  await button(page, "Find in PDF").click();
  await search("한 변", "1 of 1");
  await hit(2, 25.52);
  await expect(page.locator("rect[data-current]")).toHaveAttribute(
    "transform",
    /rotate\(90\)/,
  );
  await button(page, "Close find").click();
  await button(page, "Back").click();
  await expect(text(page, "안내서.pdf")).toBeVisible();
  // The project media endpoint streams a single immutable PDF to the reader.
  // Changing the page, rotating or searching should not fetch the file again.
  expect(phone.mediaResponses).toEqual([200]);
});

test("opening a closed group and then creating one with the same people keeps their histories separate", async ({
  page,
  scenario,
  phone,
}) => {
  const open = c.listDirect.output.parse(
    await scenario.owner(c.listDirect.name, {}),
  );
  const original = open.find((room) => room.groupName === "Launch team");
  expect(original).toBeDefined();
  if (!original) throw Error("Missing Launch team");
  await scenario.owner(c.closeDirect.name, { channelId: original.id });
  await signIn(page, scenario);
  await page.getByRole("tab", { name: "DMs" }).click();
  await expect(text(page, "Anna Park")).toBeVisible();
  await expect(text(page, "Launch team")).toHaveCount(0);
  async function choose() {
    await button(page, "New message").click();
    const recipients = page.getByRole("textbox", { name: "To", exact: true });
    await recipients.focus();
    await recipients.press("Enter");
    await expect(recipients).not.toBeFocused();
    await text(page, "Mina Kim").click();
    await text(page, "Anna Park").click();
    await button(page, "Next").click();
    await expect(button(page, "Create new group")).toBeEnabled();
  }
  async function send(body: string) {
    await field(page).fill(body);
    await button(page, "Send").click();
    await expect(posted(page, body)).toBeVisible();
    await button(page, "Back").click();
    await expect(button(page, "New message")).toBeVisible();
  }
  await choose();
  await page.getByRole("button", { name: /^Open Launch team/ }).click();
  await send("Original group only");
  expect(phone.commands).not.toContain(c.createGroup.name);
  await choose();
  await expect(
    page.getByRole("button", { name: /^Open Launch team/ }),
  ).toBeVisible();
  const groupName = page.getByLabel("New group name");
  await groupName.fill("Release planning");
  await groupName.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(groupName).toBeFocused();
  await groupName.press("Enter");
  await expect(groupName).not.toBeFocused();
  await expect(groupName).toHaveValue("Release planning");
  expect(phone.commands).not.toContain(c.createGroup.name);
  await button(page, "Create new group").click();
  await expect(field(page)).toBeVisible();
  await expect(posted(page, "Original group only")).toHaveCount(0);
  await send("New group only");
  expect(phone.commands.filter((n) => n === c.createGroup.name)).toHaveLength(
    1,
  );
  const groups = c.listDirect.output.parse(
    await scenario.owner(c.listDirect.name, {
      memberIds: [scenario.peerId, scenario.minaId],
    }),
  );
  expect(groups).toHaveLength(2);
  const other = groups.find((room) => room.groupName === "Release planning");
  expect(other?.id).toBeTruthy();
  expect(other?.id).not.toBe(original.id);
  for (const [channelId, expected] of [
    [original.id, "Original group only"],
    [other?.id, "New group only"],
  ]) {
    const data = c.listThreads.output.parse(
      await scenario.guest(c.listThreads.name, { channelId }),
    );
    expect(data.threads.map((post) => post.body)).toEqual([expected]);
  }
  await choose();
  await expect(
    page.getByRole("button", { name: /^Open Launch team/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Open Release planning/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Open Launch team/ }).click();
  await expect(posted(page, "Original group only")).toBeVisible();
  await expect(posted(page, "New group only")).toHaveCount(0);
});

test("compact search retains the issue filter across people and channel results until cleared", async ({
  page,
  scenario,
  phone,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, scenario);
  await button(page, "Search").click();
  const query = page.getByRole("searchbox").first();
  await query.fill("dashboard");
  const filters = page.getByRole("region", { name: "Search filters" });
  await expect(filters).toHaveAttribute("data-layout", "default");
  const fits = () =>
    filters.evaluate((el) =>
      Array.from(el.querySelectorAll("button")).every((button) => {
        const r = button.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth + 0.5;
      }),
    );
  await expect.poll(fits).toBe(true);
  await filters.getByRole("button", { name: /^Type/ }).click();
  await dialog(page).getByText("Issues", { exact: true }).click();
  await expect(filters).toHaveAttribute("data-layout", "applied");
  await expect.poll(fits).toBe(true);
  const messages = page.getByRole("tab", { name: /^Messages/ });
  await messages.press("End");
  await expect(page.getByRole("tab", { name: /^People/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await query.fill("Anna");
  await expect(
    page.getByRole("button", { name: /Anna Park/ }).first(),
  ).toBeVisible();
  await page.getByRole("tab", { name: /^People/ }).press("ArrowLeft");
  await query.fill("discussion");
  const room = page
    .getByRole("button")
    .filter({ hasText: "discussion" })
    .first();
  await expect(room).toContainText("Dashboard");
  await expect(room.locator("mark").first()).toHaveText("discussion");
  await query.fill("Launch");
  const group = page
    .getByRole("button")
    .filter({ hasText: "Launch team" })
    .first();
  await expect(group).toContainText("Mina Kim");
  await group.click();
  await expect(field(page)).toBeVisible();
  await button(page, "Back").click();
  await expect(query).toHaveValue("Launch");
  await messages.click();
  await expect(
    filters.getByRole("button", { name: /Type.*Issues/ }),
  ).toBeVisible();
  await button(page, "Clear search filters").click();
  await expect(filters).toHaveAttribute("data-layout", "default");
  await expect(button(page, "Clear search filters")).toHaveCount(0);
  await query.fill("dashboard");
  await expect(
    page.locator(".f-result:not([aria-hidden])").first(),
  ).toBeVisible();
  expect(phone.commands).not.toContain(c.createGroup.name);
});

test("a new mention during read confirmation survives cancel and the actions stay legible", async ({
  page,
  phone,
  scenario,
}) => {
  await signIn(page, scenario);
  const count = async () =>
    c.summary.output.parse(await scenario.owner(c.summary.name, {}))
      .notifications;
  await page.getByRole("tab", { name: /Activity/ }).click();
  await page
    .getByRole("button", { name: /^Unread/ })
    .first()
    .click();
  await page.locator(".f-note-row.unread").first().waitFor();
  const open = button(page, "Mark all as read");
  const modal = dialog(page);
  const action = modal.getByRole("button", {
    name: "Mark all as read",
    exact: true,
  });
  const check = async () => {
    await expect(action).toBeEnabled();
    const body = modal.locator(".m-sheet-body");
    await expect
      .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);
    await expect(body).toHaveCSS("mask-image", "none");
    await expect(action).toBeInViewport({ ratio: 1 });
    expect(
      await action.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(48);
  };
  await open.click();
  await check();
  const previous = await count();
  await scenario.guest(c.createThread.name, {
    id: randomUUID(),
    channelId: scenario.channelId,
    body: `[@Jinsu Choi](member://${scenario.memberId}) Check the orders by city.`,
  });
  await expect.poll(count).toBeGreaterThan(previous);
  const added = await count();
  await modal.getByRole("button", { name: "Cancel" }).click();
  await expect(modal).toBeHidden();
  expect(await count()).toBe(added);
  await open.click();
  await page.setViewportSize({ width: 320, height: 564 });
  await page.locator("html").evaluate((el) => {
    el.style.fontSize = "30px";
  });
  await check();
  await action.click();
  await expect(modal).toBeHidden();
  await expect.poll(count).toBe(0);
  expect(
    phone.commands.filter((command) => command === c.readAll.name),
  ).toHaveLength(1);

  // Restore the larger viewport with the same text size. The status belongs
  // between the filter and tab bar until another member writes to us.
  const empty = text(page, "You’re all caught up");
  await expect(empty).toBeVisible();
  await page.setViewportSize({ width: 412, height: 915 });
  const gapDifference = () =>
    empty.evaluate((title) => {
      const body = title.closest(".m-scroll");
      const group = title.closest('[role="status"]');
      const first = group?.querySelector("svg");
      const last = group?.querySelector("button");
      if (!body || !first || !last) throw Error("Missing activity controls");
      const box = body.getBoundingClientRect();
      const above = first.getBoundingClientRect().top - box.top;
      const below = box.bottom - last.getBoundingClientRect().bottom;
      return Math.abs(above - below);
    });
  await expect.poll(gapDifference).toBeLessThanOrEqual(2);
  await scenario.guest(c.createThread.name, {
    id: randomUUID(),
    channelId: scenario.channelId,
    body: `[@Jinsu Choi](member://${scenario.memberId}) One more shipment.`,
  });
  await expect(page.locator(".f-note-row.unread").first()).toContainText(
    "One more shipment.",
  );
  await expect(empty).toHaveCount(0);
});
