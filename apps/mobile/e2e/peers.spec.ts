import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { expect, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { androidDriver, press } from "./catalog";
import { login } from "./login";
import { test } from "./samples";

const sender = process.env.MOBILE_ANDROID_SERIAL;
const receiver = process.env.MOBILE_PEER_SERIAL;
test.skip(
  !sender || !receiver,
  "Needs two different disposable Android emulators.",
);
type Phone = Awaited<ReturnType<typeof androidDriver>>;
const input = (p: Page) =>
  p.locator("[contenteditable=true][role=textbox]").last();
const send = (p: Page) =>
  p
    .getByRole("button", { name: /^Send(?:$| to thread)/ })
    .last()
    .click();
async function committed(stored: Promise<string>) {
  const state = await Promise.race([
    stored,
    delay(12500, "send-timeout", { ref: false }),
  ]);
  expect(state).toBe("delivery-stored");
}
const text = (p: Page, body: string) =>
  p.getByText(body, { exact: true }).first();
const value = (p: Page) => input(p).evaluate((n) => n.textContent ?? "");
// Retain only IME events and selection lengths on the isolated composer.
// No typed content is copied into the diagnostic log.
async function trackMention(p: Page) {
  await input(p).evaluate((el) => {
    const sequence: string[] = [];
    for (const type of [
      "focus",
      "blur",
      "compositionstart",
      "compositionupdate",
      "compositionend",
      "input",
      "keydown",
    ]) {
      el.addEventListener(type, (event) => {
        const name = event instanceof InputEvent ? event.inputType : event.type;
        sequence.push(`${name}(${el.textContent?.length ?? 0})`);
        if (sequence.length > 12) sequence.shift();
        el.setAttribute("data-keyboard-test", sequence.join(" "));
      });
    }
  });
}
// A query can disappear when the IME resizes, or be visible to touch but
// missing from the accessibility tree. Distinguish those states on failure.
async function mentionCandidate(p: Page, name: RegExp) {
  const candidate = p
    .getByRole("region", { name: "Mentions" })
    .getByRole("button", { name })
    .first();
  await expect
    .poll(async () => {
      if (await candidate.isVisible()) return "ready";
      return input(p).evaluate((el) => {
        const selection = window.getSelection();
        const menu = document.querySelector(".m-suggestions");
        return {
          active: el === document.activeElement,
          visible: document.visibilityState,
          events: el.getAttribute("data-keyboard-test"),
          selectionInside: el.contains(selection?.anchorNode ?? null),
          collapsed: selection?.isCollapsed,
          offset: selection?.anchorOffset,
          length: el.textContent?.length,
          menuHeight: menu?.clientHeight ?? null,
          options: menu?.querySelectorAll("button").length ?? null,
        };
      });
    })
    .toBe("ready");
  return candidate;
}
const app = "app.worksystem.mobile.debug";
function leave(phone: Phone) {
  phone.shell("input", "keyevent", "KEYCODE_HOME");
}
function foreground(phone: Phone) {
  return (
    phone
      .shell("dumpsys", "activity", "activities")
      .split("\n")
      .find(
        (line) =>
          line.includes("mResumedActivity") ||
          line.includes("topResumedActivity"),
      ) || ""
  );
}
async function resume(phone: Phone) {
  phone.shell(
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
    `${app}/app.worksystem.mobile.MainActivity`,
  );
  await expect.poll(() => foreground(phone)).toContain(app);
}
async function topic(p: Page) {
  await p.getByRole("button", { name: /^(?:# )?discussion(?:,|$)/ }).click();
  await p
    .getByText("Kicking off the mobile pass", { exact: false })
    .first()
    .click();
  await expect(text(p, "I’ll check the numbers.")).toBeVisible();
}
test("an attachment reaches a suspended second phone once even if the first phone loses the receipt", async ({
  scenario: s,
}, info) => {
  test.setTimeout(204000);
  if (!sender || !receiver || sender === receiver)
    throw Error("Use different disposable devices.");
  const phone = await androidDriver(sender, s.origin);
  let peer: Phone | undefined;
  let held: Awaited<ReturnType<typeof s.holdDelivery>> | undefined;
  try {
    peer = await androidDriver(receiver, s.origin);
    const a = phone.page,
      b = peer.page;
    await login(a, s.origin, s.password, s.email);
    await login(b, s.origin, s.peerPassword, s.peerEmail);
    await expect(
      a.getByRole("button", { name: /^# discussion/ }),
    ).toBeVisible();
    await writeFile(info.outputPath("03-home.png"), phone.grab());
    const offlineEdit = c.createThread.output.parse(
      await s.guest(c.createThread.name, {
        id: randomUUID(),
        channelId: s.channelId,
        parentThreadId: s.threadId,
        body: "One change to check later.",
      }),
    );
    await topic(a);
    await topic(b);
    const prefix = "Updated figures for";
    const note = "금액을 확인했어요. 다음 수정은 제가 할게요.";
    const doc = "Regional numbers.md";
    const evidence = "# Revenue\n\nBusan 42\nSeoul 39";
    const stored = async () =>
      c.listReplies.output.parse(
        await s.guest(c.listReplies.name, { threadId: s.threadId }),
      ).threads;
    const posts = async () =>
      (await stored()).filter((post) => post.body.includes(prefix));
    await input(b).click();
    await input(b).fill(note);
    await expect.poll(() => value(b)).toBe(note);
    await s.guest(c.addReaction.name, { threadId: s.replyId, emoji: "👀" });
    await expect.poll(() => value(b)).toBe(note);
    const backgroundPeer = peer;
    leave(backgroundPeer);
    await expect.poll(() => foreground(backgroundPeer)).toMatch(/launcher/i);
    console.log(
      "Both members reached the same thread. The member has a draft in the background.",
    );
    await trackMention(a);
    await input(a).click();
    await input(a).fill(`${prefix} @Anna`);
    await expect.poll(() => value(a)).toContain("@Anna");
    await mentionCandidate(a, /Anna Park/);
    await writeFile(info.outputPath("45-mentions.png"), phone.grab());
    await s.guest(c.editThread.name, {
      threadId: offlineEdit.id,
      body: "I just updated the mobile table.",
    });
    await expect(text(a, "I just updated the mobile table.")).toBeVisible();
    await expect.poll(() => value(a)).toBe(`${prefix} @Anna`);
    const anna = await mentionCandidate(a, /Anna Park/);
    // The thread tabs can line up with the name when the keyboard is open.
    // Check where the real tap lands before any scrolling by the driver.
    await expect
      .poll(() =>
        anna.evaluate((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        }),
      )
      .toBe(true);
    await press(phone, anna);
    await expect.poll(() => value(a)).toContain("Anna Park");
    await a
      .locator("input[type=file]")
      .last()
      .setInputFiles([
        {
          name: "Superseded.md",
          mimeType: "text/markdown",
          buffer: Buffer.from("Do not share"),
        },
        {
          name: doc,
          mimeType: "text/markdown",
          buffer: Buffer.from(evidence),
        },
      ]);
    const removed = a.getByRole("button", { name: /Remove.*Superseded/ });
    await press(phone, removed);
    await expect(removed).toHaveCount(0);
    await expect(
      a.getByRole("button", { name: /Remove.*Regional numbers/i }),
    ).toBeVisible();
    held = await s.holdDelivery();
    await press(phone, a.getByRole("button", { name: "Send", exact: true }));
    await committed(held.stored);
    const first = await posts();
    expect(first).toHaveLength(1);
    const record = first[0];
    if (!record) throw Error("Missing the acknowledged reply");
    expect(record.authorId).toBe(s.memberId);
    expect(record.body).not.toContain("Superseded");
    expect(record.body.match(/attachment:\/\//g)).toHaveLength(1);
    expect.soft(record.body).toContain(`member://${s.peerId}`);
    console.log(
      "The workspace committed the attachment while the sender still had no receipt.",
    );
    const followUp = "Do not send this second draft yet.";
    await input(a).fill(followUp);
    await expect.poll(() => value(a)).toBe(followUp);
    await resume(peer);
    await expect(b.getByText(doc, { exact: true })).toHaveCount(1);
    await expect.poll(() => value(b)).toBe(note);
    await writeFile(info.outputPath("member-composer.png"), peer.grab());
    await press(peer, b.getByRole("button", { name: "Send", exact: true }));
    await expect
      .poll(
        async () =>
          (await stored()).filter(
            (post) => post.authorId === s.peerId && post.body === note,
          ).length,
      )
      .toBe(1);
    console.log(
      "The second phone resumed with its draft, received the attachment and sent its reply.",
    );
    held.release(true);
    held = undefined;
    await expect(text(a, note)).toBeVisible();
    // Update the originating message in place before opening its attachment.
    await s.owner(c.editThread.name, {
      threadId: record.id,
      body: `Correction from the station.\n\n${record.body}`,
    });
    await expect(
      b.getByText("Correction from the station.", { exact: true }).first(),
    ).toBeVisible();
    const retry = a
      .getByRole("button", { name: "Try again", exact: true })
      .last();
    if (await retry.isVisible()) await retry.click();
    else if ((await value(a)).includes(prefix)) await send(a);
    await expect.poll(() => value(a), { timeout: 12000 }).toBe(followUp);
    expect((await stored()).some((row) => row.body === followUp)).toBe(false);
    // A tap with the IME still present must not be lost to blur and resize.
    await expect.poll(() => value(b)).toBe("");
    const open = b.getByText(doc, { exact: true }).first();
    await expect(
      b.getByRole("button", { name: /Regional numbers\.md/ }),
    ).toHaveCount(1);
    await press(peer, open);
    await expect(b.getByText("Revenue", { exact: true }).first()).toBeVisible();
    await expect(
      b.getByText("Busan 42", { exact: false }).first(),
    ).toBeVisible();
    const revision = "Please use the corrected footer.";
    const whileReading = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        parentThreadId: s.threadId,
        id: randomUUID(),
        body: revision,
      }),
    );
    await expect
      .poll(
        async () =>
          c.getThread.output.parse(
            await s.guest(c.getThread.name, { threadId: s.threadId }),
          ).firstUnreadReplyId,
      )
      .toBe(whileReading.id);
    await press(peer, b.getByRole("button", { name: "Back", exact: true }));
    await expect(text(b, revision)).toBeInViewport();
    await expect.poll(() => value(b)).toBe("");
    await expect(b.getByText(doc, { exact: true })).toHaveCount(1);
    await expect(text(a, note)).toBeVisible();
    expect((await posts()).map((p) => p.id)).toEqual([record.id]);
    await expect
      .poll(
        async () =>
          c.getThread.output.parse(
            await s.guest(c.getThread.name, { threadId: s.threadId }),
          ).firstUnreadReplyId ?? null,
        { timeout: 12000 },
      )
      .toBeNull();
    expect((await stored()).filter((p) => p.body === note)).toHaveLength(1);
    console.log(
      "Both revisions read back once, the other device opened the attachment and the server cleared unread.",
    );
  } finally {
    held?.release();
    await peer?.close();
    await phone.close();
  }
});

test("a member loses the send response in the background while the owner replies from the channel", async ({
  scenario: s,
}) => {
  test.setTimeout(200000);
  if (!sender || !receiver || sender === receiver)
    throw Error("Use different disposable devices.");
  const author = await androidDriver(receiver, s.origin);
  let reviewer: Phone | undefined;
  let held: Awaited<ReturnType<typeof s.holdDelivery>> | undefined;
  try {
    reviewer = await androidDriver(sender, s.origin);
    const a = author.page,
      b = reviewer.page;
    await login(a, s.origin, s.peerPassword, s.peerEmail);
    await login(b, s.origin, s.password, s.email);
    await topic(a);
    await b.getByRole("button", { name: /^(?:# )?discussion(?:,|$)/ }).click();
    const line = "Updated notes from the train";
    const reply = "검토한 파일을 다시 열었어요.";
    const name = "New forecast.md";
    const content = "Revised order totals";
    const thread = async () =>
      c.listReplies.output.parse(
        await s.owner(c.listReplies.name, { threadId: s.threadId }),
      ).threads;
    const records = async () =>
      (await thread()).filter((r) => r.body.includes(line));
    await input(a).click();
    await input(a).fill(line);
    await a
      .locator("input[type=file]")
      .last()
      .setInputFiles({
        name,
        mimeType: "text/markdown",
        buffer: Buffer.from(`# Forecast\n\n${content}`),
      });
    await expect(
      a.getByRole("button", { name: /Remove.*New forecast/ }),
    ).toBeVisible();
    leave(author);
    await expect.poll(() => foreground(author)).toMatch(/launcher/i);
    await b.getByRole("button", { name: "Back", exact: true }).click();
    await s.owner(c.addReaction.name, { threadId: s.replyId, emoji: "👍" });
    await resume(author);
    await expect.poll(() => value(a)).toContain(line);
    await expect(
      a.getByRole("button", { name: /Remove.*New forecast/ }),
    ).toBeVisible();
    await b.getByRole("button", { name: /^(?:# )?discussion(?:,|$)/ }).click();
    const mirror = a
      .getByRole("button", { name: "Send to channel", exact: true })
      .or(a.getByRole("checkbox", { name: /Also send/ }))
      .first();
    await press(author, mirror);
    await expect
      .poll(() =>
        mirror.evaluate((n) =>
          n instanceof HTMLInputElement
            ? n.checked
            : n.getAttribute("aria-pressed") === "true" ||
              n.getAttribute("aria-checked") === "true",
        ),
      )
      .toBe(true);
    console.log(
      "The foregrounded phone kept the file and selected the channel, and the other member reopened the channel.",
    );
    held = await s.holdDelivery();
    await press(author, a.getByRole("button", { name: /^Send to thread/ }));
    await committed(held.stored);
    const sent = await records();
    expect(sent).toHaveLength(1);
    const hit = sent[0];
    if (!hit) throw Error("No stored message");
    expect(hit.authorId).toBe(s.peerId);
    expect(hit.sendToChannel).toBe(true);
    expect(hit.body).toContain("attachment://");
    console.log(
      "The server has the member's reply, attachment and channel flag. The response remains pending.",
    );
    leave(author);
    await expect.poll(() => foreground(author)).toMatch(/launcher/i);
    held.release(true);
    held = undefined;
    await expect(b.getByText(name, { exact: true })).toHaveCount(1);
    await b.getByText(name, { exact: true }).click();
    await expect(text(b, content)).toBeVisible();
    console.log(
      "The other phone opened and read the attached Markdown from its channel copy.",
    );
    await b.getByRole("button", { name: "Back", exact: true }).click();
    await b
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect(b.getByText(name, { exact: true })).toHaveCount(1);
    await input(b).fill(reply);
    await press(reviewer, b.getByRole("button", { name: "Send", exact: true }));
    await expect
      .poll(
        async () =>
          (await thread()).filter(
            (r) => r.body === reply && r.authorId === s.memberId,
          ).length,
      )
      .toBe(1);
    await resume(author);
    await expect(text(a, reply)).toBeVisible();
    const retry = a
      .getByRole("button", { name: /^(Try again|Retry|Resend)$/ })
      .last();
    if (await retry.isVisible()) await retry.click();
    else if ((await value(a)).includes(line)) await send(a);
    await expect.poll(() => value(a), { timeout: 12000 }).toBe("");
    await expect(b.getByText(name, { exact: true })).toHaveCount(1);
    const feed = c.listThreads.output.parse(
      await s.owner(c.listThreads.name, { channelId: s.channelId }),
    ).threads;
    expect(feed.filter((p) => p.body.includes(line)).map((p) => p.id)).toEqual([
      hit.id,
    ]);
    expect(feed.some((p) => p.body === reply)).toBe(false);
    expect((await records()).map((p) => p.id)).toEqual([hit.id]);
    await expect
      .poll(
        async () =>
          c.getThread.output.parse(
            await s.guest(c.getThread.name, { threadId: s.threadId }),
          ).firstUnreadReplyId ?? null,
        { timeout: 12000 },
      )
      .toBeNull();
    console.log(
      "Both devices and the same project channel agree on one original and one thread-only answer after retry.",
    );
  } finally {
    held?.release();
    await reviewer?.close();
    await author.close();
  }
});

test("a mention opened from Activity keeps the destination and both devices' drafts through a document visit", async ({
  scenario: s,
}) => {
  if (!sender || !receiver || sender === receiver)
    throw Error("Use different disposable devices.");
  test.setTimeout(150000);
  const member = await androidDriver(sender, s.origin);
  let owner: Phone | undefined;
  try {
    owner = await androidDriver(receiver, s.origin);
    const a = member.page;
    const b = owner.page;
    const topicTitle = "Which release checklist should we use?";
    const parent = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        id: randomUUID(),
        channelId: s.channelId,
        body: topicTitle,
      }),
    );
    await login(a, s.origin, s.peerPassword, s.peerEmail);
    await login(b, s.origin, s.password, s.email);
    await a.getByRole("button", { name: /^# discussion/ }).click();
    await text(a, topicTitle).click();
    const incoming = "Please open the latest checklist";
    const title = "Weekly checklist.md";
    await b.getByRole("tab", { name: "Activity" }).click();
    await expect(b.getByRole("region", { name: "Activity" })).toBeVisible();
    const sleepingOwner = owner;
    leave(sleepingOwner);
    await expect.poll(() => foreground(sleepingOwner)).not.toContain(app);

    await expect(a.getByRole("textbox", { name: /^Reply/ })).toBeVisible();
    await trackMention(a);
    await press(member, input(a));
    await expect(input(a)).toBeFocused();
    await a.keyboard.insertText(incoming);
    await a.keyboard.insertText(" @Jinsu");
    await expect.poll(() => value(a)).toBe(`${incoming} @Jinsu`);
    const candidate = await mentionCandidate(a, /Jinsu Choi/);
    await press(member, candidate);
    await expect.poll(() => value(a)).toContain("Jinsu Choi");
    await a
      .locator("input[type=file]")
      .last()
      .setInputFiles({
        name: title,
        mimeType: "text/markdown",
        buffer: Buffer.from("# Review checklist\n\nConfirm the weekly totals."),
      });
    await expect(
      a.getByRole("button", { name: /Remove .*checklist/ }),
    ).toBeVisible();
    await press(member, a.getByRole("button", { name: "Send", exact: true }));
    const replies = async (threadId = parent.id) =>
      c.listReplies.output.parse(
        await s.owner(c.listReplies.name, { threadId }),
      ).threads;
    await expect.poll(async () => (await replies()).length).toBe(1);
    const [mention] = await replies();
    if (!mention) throw Error("Missing mention");
    expect(mention.body).toContain(`member://${s.memberId}`);
    expect(mention.body).toContain("attachment://");
    const localDraft = "Keep the annotated version for Monday.";
    await input(a).fill(localDraft);

    await resume(owner);
    const open = b.locator(".f-note-row").filter({ hasText: incoming }).first();
    await expect(open).toBeVisible({ timeout: 15000 });
    await press(owner, open);
    await expect(text(b, topicTitle)).toBeVisible();
    const reply = "최신 파일에서 확인했습니다.";
    await trackMention(b);
    await press(owner, input(b));
    await expect(input(b)).toBeFocused();
    await b.keyboard.insertText(reply);
    await b.keyboard.insertText(" @Anna");
    await expect.poll(() => value(b)).toBe(`${reply} @Anna`);
    await press(owner, await mentionCandidate(b, /Anna Park/));
    await expect.poll(() => value(b)).toContain("Anna Park");
    // Receive a live correction after composing the reply, before opening
    // the attachment. The reply still belongs to the original topic.
    const revised = "Please use the latest checklist for Monday";
    await s.guest(c.editThread.name, {
      threadId: mention.id,
      body: mention.body.replace(incoming, revised),
    });
    await expect(
      b.getByRole("article").filter({ hasText: revised }),
    ).toHaveCount(1);
    await expect.poll(() => value(b)).toContain("Anna Park");
    await press(
      owner,
      b.getByRole("button", { name: /Open Weekly checklist/ }),
    );
    await expect(text(b, "Confirm the weekly totals.")).toBeVisible();
    await s.guest(c.addReaction.name, { threadId: parent.id, emoji: "🎉" });
    await b.getByRole("button", { name: "Back", exact: true }).click();
    await expect.poll(() => value(b)).toContain(reply);
    await expect.poll(() => value(b)).toContain("Anna Park");
    await input(b).click();
    await press(owner, b.getByRole("button", { name: "Send", exact: true }));
    await expect(a.getByRole("article").filter({ hasText: reply })).toHaveCount(
      1,
    );
    await expect.poll(() => value(a)).toBe(localDraft);
    const stored = await replies();
    expect(stored).toHaveLength(2);
    expect(stored.find((t) => t.authorId === s.memberId)?.body).toContain(
      `member://${s.peerId}`,
    );
    expect(stored.some((t) => t.body.includes(localDraft))).toBeFalsy();
    expect(await replies(mention.id)).toHaveLength(0);
  } finally {
    await owner?.close();
    await member.close();
  }
});

test("a rejected project link keeps its ID when another phone replies during the next draft", async ({
  scenario: s,
}) => {
  test.setTimeout(185000);
  if (!sender || !receiver || sender === receiver)
    throw Error("Use two disposable devices.");
  const owner = await androidDriver(sender, s.origin);
  let member: Phone | undefined;
  try {
    member = await androidDriver(receiver, s.origin);
    const a = owner.page;
    const b = member.page;
    await login(a, s.origin, s.password, s.email);
    await login(b, s.origin, s.peerPassword, s.peerEmail);
    await topic(a);
    await topic(b);
    const marked = "Could you review this budget?";
    const followup = "제가 이어서 확인할게요.\n두 번째 초안입니다.";
    const fromMember = "Please include the regional totals.";
    const rows = async () =>
      c.listReplies.output.parse(
        await s.guest(c.listReplies.name, { threadId: s.threadId }),
      ).threads;
    const deliveries = async () =>
      (await rows()).filter((row) => row.body.includes(marked));
    await input(a).fill(`${marked} `);
    await press(owner, a.getByRole("button", { name: "Attach", exact: true }));
    await text(a, "Link a project file").click();
    const picker = a.getByRole("dialog").last();
    const filter = picker.getByRole("searchbox");
    await filter.fill("not-in-the-project");
    await expect(picker.getByText("No files found")).toBeVisible();
    await filter.fill("campaign.pdf");
    await picker
      .getByRole("button", { name: "Campaign.pdf, assets", exact: true })
      .click();
    await expect(input(a)).toContainText("Campaign.pdf");
    expect(await s.rejectNextPost()).toBe("rejection-ready");
    await press(owner, a.getByRole("button", { name: "Send", exact: true }));
    const pending = a.locator("[data-pending-id]").filter({ hasText: marked });
    const retry = pending.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    await expect(retry).toBeVisible();
    const id = await pending.getAttribute("data-pending-id");
    expect(id).toBeTruthy();
    expect(await deliveries()).toHaveLength(0);
    await input(a).fill(followup);
    // The editable uses <br> between lines. textContent drops those breaks.
    await expect(input(a)).toHaveJSProperty("innerText", followup);
    leave(owner);
    await input(b).fill(fromMember);
    await press(member, b.getByRole("button", { name: "Send", exact: true }));
    await expect
      .poll(async () => (await rows()).filter((row) => row.body === fromMember))
      .toHaveLength(1);
    await resume(owner);
    await expect(text(a, fromMember)).toBeVisible();
    await expect(input(a)).toHaveJSProperty("innerText", followup);
    await expect(retry).toBeVisible();
    expect(await deliveries()).toHaveLength(0);
    await retry.scrollIntoViewIfNeeded();
    await press(owner, retry);
    await expect.poll(deliveries).toHaveLength(1);
    const incoming = b.getByRole("article").filter({ hasText: marked });
    await expect(incoming).toHaveCount(1);
    await incoming.getByText("Campaign.pdf", { exact: true }).click();
    await expect(b.locator(".m-pdf-paper canvas").first()).toBeVisible();
    await expect(pending).toHaveCount(0);
    await expect(input(a)).toHaveJSProperty("innerText", followup);
    const final = await deliveries();
    expect(final.map((row) => row.id)).toEqual([id]);
    expect(final[0]?.file_mentions).toMatchObject([
      { path: "assets/Campaign.pdf" },
    ]);
    expect(
      (await rows()).some((row) => row.body.includes("두 번째 초안")),
    ).toBe(false);
    console.log(
      "The other phone opened the retried PDF once. The later Korean draft stayed local.",
    );
  } finally {
    await member?.close();
    await owner.close();
  }
});

test("a suspended recipient returns to an added default channel while a delayed post is archived", async ({
  scenario: s,
}) => {
  test.setTimeout(142000);
  if (!sender || !receiver || sender === receiver)
    throw Error("Use different disposable devices.");
  const owner = await androidDriver(sender, s.origin);
  let peer: Phone | undefined;
  let held: Awaited<ReturnType<typeof s.holdDelivery>> | undefined;
  const button = (p: Page, name: string) =>
    p.getByRole("button", { name, exact: true }).first();
  try {
    peer = await androidDriver(receiver, s.origin);
    const a = owner.page,
      b = peer.page;
    a.setDefaultTimeout(7000);
    b.setDefaultTimeout(7000);
    await login(a, s.origin, s.password, s.email);
    await login(b, s.origin, s.peerPassword, s.peerEmail);
    const rooms = c.listChannels.output.parse(
      await s.owner(c.listChannels.name, {}),
    );
    const room = rooms.find((v) => v.type === "workspace" && v.isDefault);
    if (!room) throw Error("No default workspace channel");
    const channelId = room.id;
    const read = async () =>
      c.getChannel.output.parse(
        await s.guest(c.getChannel.name, { channelId }),
      );
    const feed = async () =>
      c.listThreads.output.parse(
        await s.owner(c.listThreads.name, { channelId }),
      ).threads;
    const home = (p: Page) =>
      p
        .getByRole("region", { name: "Workspace channels" })
        .getByText(room.name, { exact: true });
    expect((await read()).joined).toBe(false);
    await expect(button(b, "Browse channels")).toBeVisible();
    leave(peer);
    const member = peer;
    await expect.poll(() => foreground(member)).toMatch(/launcher/i);
    await home(a).click();
    await button(a, "Conversation menu").click();
    await text(a, "Members").click();
    await button(a, "Add people").click();
    await a
      .getByRole("textbox", { name: "Add people", exact: true })
      .fill("Anna");
    await text(a, "Anna Park").click();
    await button(a, "Add 1 person").click();
    await expect.poll(async () => (await read()).joined).toBe(true);
    await button(a, "Back").click();
    await resume(peer);
    await home(b).click();
    const post = "서버에 보관된 합의 내용을 확인했어요.";
    const draft = "이번 회의 일정은 아직 미정입니다.";
    await input(b).fill(post);
    held = await s.holdDelivery();
    await press(peer, button(b, "Send"));
    await committed(held.stored);
    await input(b).fill(draft);
    await expect(text(a, post)).toBeVisible();
    await button(a, "Conversation menu").click();
    await text(a, "Archive channel").click();
    await button(a, "Archive").click();
    await expect.poll(async () => (await read()).archived).toBe(true);
    held.release(true);
    held = undefined;
    await expect(
      text(b, "This channel is archived. You can still read it."),
    ).toBeVisible();
    await expect(input(b)).toHaveCount(0);

    expect((await feed()).map((v) => v.body)).toEqual([post]);
    await button(a, "Add a workspace channel").click();
    await text(a, "Browse channels").click();
    await button(a, "Archived").click();
    await a.getByRole("button", { name: /^# general, archived/ }).click();
    // Only the manager has the recovery action. Cancelling it must leave
    // the second phone read-only with the same interrupted draft.
    const restore = a.getByRole("button", { name: "Unarchive", exact: true });
    await expect(restore).toBeVisible();
    await expect(
      b.getByRole("button", { name: "Unarchive", exact: true }),
    ).toHaveCount(0);
    await press(owner, restore);
    await a
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    expect((await read()).archived).toBe(true);
    await expect(input(b)).toHaveCount(0);
    await button(a, "Conversation menu").click();
    await text(a, "Unarchive channel").click();
    await a
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Unarchive", exact: true })
      .click();
    await expect.poll(async () => (await read()).archived).toBe(false);
    await expect(input(b)).toHaveJSProperty("innerText", draft);
    await expect(b.getByRole("article").filter({ hasText: post })).toHaveCount(
      1,
    );
    await expect(b.locator(".m-delivery-error")).toHaveCount(0);

    await press(peer, button(b, "Send"));
    await expect(text(a, draft)).toBeVisible();
    await expect
      .poll(async () => (await feed()).filter((v) => v.body === draft).length)
      .toBe(1);
    const messages = await feed();
    expect(messages.filter((v) => v.body === post)).toHaveLength(1);
    expect(messages.every((v) => v.authorId === s.peerId)).toBe(true);
    await button(b, "Conversation menu").click();
    await expect(text(b, "Archive channel")).toHaveCount(0);
    await text(b, "Leave channel").click();
    await b
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Leave channel", exact: true })
      .click();
    await expect.poll(async () => (await read()).joined).toBe(false);
    await expect(button(b, "Browse channels")).toBeVisible();
    expect(await feed()).toHaveLength(2);
    console.log(
      "Two phones: added while suspended, committed through lost receipt and archive, restored second unsent draft and left both posts in the default channel.",
    );
  } finally {
    held?.release();
    await peer?.close();
    await owner.close();
  }
});

test("a second phone keeps its draft in the original group when the same members start another", async ({
  scenario: s,
}, info) => {
  test.setTimeout(156000);
  if (!sender || !receiver || sender === receiver)
    throw Error("Use different disposable devices.");
  const owner = await androidDriver(sender, s.origin);
  let peer: Phone | undefined;
  const button = (p: Page, name: string) =>
    p.getByRole("button", { name, exact: true }).first();
  const tab = (p: Page) => p.getByRole("tab", { name: "DMs" }).click();
  const oldDraft = "원래 대화의 답변입니다.";
  const update = "Please use the new budget in this room.";
  const second = "Budget review";
  try {
    peer = await androidDriver(receiver, s.origin);
    const a = owner.page,
      b = peer.page;
    await login(a, s.origin, s.password, s.email);
    await login(b, s.origin, s.peerPassword, s.peerEmail);
    // Until its first message only the creator has the new group in their inbox.
    const originalNote = "Please review the original plan first.";
    await tab(a);
    await text(a, "Launch team").click();
    await input(a).fill(originalNote);
    await press(owner, button(a, "Send"));
    await expect(text(a, originalNote)).toBeVisible();
    await button(a, "Back").click();
    await tab(b);
    await text(b, "Launch team").click();
    await expect(text(b, originalNote)).toBeVisible();
    await input(b).fill(oldDraft);
    await expect.poll(() => value(b)).toBe(oldDraft);
    await button(a, "New message").click();
    await text(a, "Anna Park").click();
    await text(a, "Mina Kim").click();
    await button(a, "Next").click();
    const existing = a.getByRole("button", { name: /^Open Launch team/ });
    await expect(existing).toBeVisible();
    await writeFile(info.outputPath("group-choices.png"), owner.grab());
    await a.getByLabel("New group name").fill(second);
    await press(owner, button(a, "Create new group"));
    await input(a).fill(update);
    await press(owner, button(a, "Send"));
    await expect(text(a, update)).toBeVisible();
    const matches = async () =>
      c.listDirect.output.parse(
        await s.owner(c.listDirect.name, { memberIds: [s.peerId, s.minaId] }),
      );
    const opened = await matches();
    expect(opened).toHaveLength(2);
    const original = opened.find((v) => v.groupName === "Launch team");
    const added = opened.find((v) => v.groupName === second);
    if (!original || !added || original.id === added.id)
      throw Error("Group identities changed");
    const history = async (channelId: string) =>
      c.listThreads.output
        .parse(await s.guest(c.listThreads.name, { channelId }))
        .threads.map((post) => post.body);
    await expect.poll(() => history(added.id)).toEqual([update]);
    await expect.poll(() => value(b)).toBe(oldDraft);
    await expect(text(b, update)).toHaveCount(0);
    await button(b, "Back").click();
    await text(b, second).click();
    await expect(text(b, update)).toBeVisible();
    await expect.poll(() => value(b)).toBe("");
    await button(b, "Back").click();
    await text(b, "Launch team").click();
    await expect.poll(() => value(b)).toBe(oldDraft);
    await press(peer, button(b, "Send"));
    await expect
      .poll(async () => (await history(original.id)).sort())
      .toEqual([oldDraft, originalNote].sort());
    await expect(text(a, oldDraft)).toHaveCount(0);
    await button(a, "Back").click();
    await button(a, "New message").click();
    await text(a, "Mina Kim").click();
    await text(a, "Anna Park").click();
    await button(a, "Next").click();
    await expect(
      a.getByRole("button", { name: /^Open Budget review/ }),
    ).toBeVisible();
    await expect(existing).toBeVisible();
    await writeFile(info.outputPath("two-existing.png"), owner.grab());
    await existing.click();
    await expect(text(a, oldDraft)).toBeVisible();
    await expect(text(a, update)).toHaveCount(0);
    expect(await history(added.id)).toEqual([update]);
    expect(await matches()).toHaveLength(2);
  } catch (error) {
    await writeFile(info.outputPath("owner.png"), owner.grab());
    if (peer) await writeFile(info.outputPath("peer.png"), peer.grab());
    throw error;
  } finally {
    await peer?.close();
    await owner.close();
  }
});
