import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import {
  issueCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { searchCommands } from "@work-system/protocol/search";
import { androidDriver, press } from "./catalog";
import { browserHost } from "./host";
import { login } from "./login";
import { type Scenario, test } from "./samples";

const field = (page: Page) =>
  page.locator(".m-writing[contenteditable=true]").last();
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();
const discussion = (page: Page) =>
  page.getByText("discussion", { exact: true }).first().click();
const article = (page: Page, text: string) =>
  page.locator("article[data-post]").filter({ hasText: text }).first();

async function privateDelivery(
  s: Scenario,
  restart: () => Promise<Page>,
  first: Page,
) {
  const body = "비공개 예산 revision";
  const pending = "Next public task";
  await login(first, s.origin, s.password, s.email);
  await discussion(first);
  await field(first).fill(body);
  await button(first, "Private").click();
  await expect(button(first, "Private")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await s.rejectNextPost()).toBe("rejection-ready");
  await button(first, "Send privately").click();
  await expect(first.locator("[data-pending-id]")).toContainText("Private");
  await expect(button(first, "Try again, private message")).toBeVisible();
  const id = await first
    .locator("[data-pending-id]")
    .getAttribute("data-pending-id");
  await field(first).fill(pending);
  await expect(button(first, "Private")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const page = await restart();
  await discussion(page);
  await expect(field(page)).toHaveText(pending);
  await expect(page.locator("[data-pending-id]")).toHaveAttribute(
    "data-pending-id",
    id ?? "",
  );
  await button(page, "Try again, private message").click();
  await expect(article(page, body)).toContainText("Private");
  await expect(field(page)).toHaveText(pending);
  const get = () => s.owner(c.getThread.name, { threadId: id });
  expect((await get()).thread).toMatchObject({
    isPrivate: true,
    body,
    sendToChannel: false,
  });
  await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
    /404/,
  );
  await article(page, body).getByText(body).click();
  await expect(page.getByText("Only you", { exact: true })).toBeVisible();
  const reply = "Only in the budget branch";
  await field(page).fill(reply);
  await expect(button(page, "Private")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Also send/ })).toHaveCount(
    0,
  );
  await button(page, "Send privately").click();
  await expect(article(page, reply)).toContainText("Private");
  const replies = c.listReplies.output.parse(
    await s.owner(c.listReplies.name, { threadId: id }),
  );
  expect(replies.threads).toMatchObject([
    { body: reply, isPrivate: true, sendToChannel: false },
  ]);
  expect((await get()).thread.replyCount).toBe(1);
  await expect(s.guest(c.listReplies.name, { threadId: id })).rejects.toThrow(
    /404/,
  );
  await button(page, "Back").click();
  await expect(field(page)).toHaveText(pending);
  await expect(article(page, reply)).toHaveCount(0);
  await page
    .getByText("Kicking off the mobile pass", { exact: false })
    .first()
    .click();
  await field(page).fill("Do not mirror");
  const mirror = page.getByRole("checkbox", { name: /Also send/ });
  await mirror.click();
  await button(page, "Private").click();
  await expect(mirror).toHaveCount(0);
  await expect(page.getByText("Only you can see this reply.")).toBeVisible();
  await button(page, "Private").click();
  await expect(mirror).toHaveAttribute("aria-checked", "false");
  await button(page, "Private").click();
  await button(page, "Send privately").click();
  await expect(article(page, "Do not mirror")).toBeVisible();
  const view = async (read: Scenario["owner"]) =>
    c.listReplies.output.parse(
      await read(c.listReplies.name, { threadId: s.threadId }),
    );
  expect(
    (await view(s.owner)).threads.filter((t) => t.body === "Do not mirror"),
  ).toMatchObject([{ isPrivate: true, sendToChannel: false }]);
  expect(
    (await view(s.guest)).threads.some((t) => t.body === "Do not mirror"),
  ).toBe(false);
  expect(
    (await s.owner(c.listThreads.name, { channelId: s.channelId })).threads.map(
      (t: { body: string }) => t.body,
    ),
  ).not.toContain("Do not mirror");
}

test("a private retry after relaunch retains its audience and the next public draft", async ({
  page,
  scenario,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, scenario.origin);
  try {
    await privateDelivery(
      scenario,
      async () => {
        await page.reload();
        return page;
      },
      page,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("Android restores a private outbox from the same authenticated registration", async ({
  scenario,
}) => {
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  if (!serial?.startsWith("emulator-")) return test.skip();
  const app = "app.worksystem.mobile.debug";
  let phone = await androidDriver(serial, scenario.origin);
  try {
    await privateDelivery(
      scenario,
      async () => {
        phone.shell("am", "force-stop", app);
        await phone.close();
        phone = await androidDriver(serial, scenario.origin, () => {
          phone.shell(
            "am",
            "start",
            "-W",
            "-n",
            `${app}/app.worksystem.mobile.MainActivity`,
          );
        });
        return phone.page;
      },
      phone.page,
    );
  } finally {
    await phone.close();
  }
});

test("a private image, mention and nested follow-up stay scoped through separate publication steps", async ({
  scenario: s,
}) => {
  const { owner, guest, channelId, peerId } = s;
  const id = randomUUID();
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const before = await guest(c.summary.name, {});
  await owner(c.upload.name, {
    id,
    name: "forecast.png",
    data,
    offset: 0,
    size: Buffer.from(data, "base64").length,
  });
  const write = async (body: string, parentThreadId?: string) =>
    c.createThread.output.parse(
      await owner(c.createThread.name, {
        id: randomUUID(),
        channelId,
        parentThreadId,
        body,
        visibility: "private",
      }),
    );
  const root = await write(
    `ForecastCassowary [@Anna Park](member://${peerId})`,
  );
  const reply = await write(
    `ForecastCassowary figure ![forecast.png](attachment://${id})`,
    root.id,
  );
  const nested = await write("ForecastCassowary breakdown", reply.id);
  const search = async (read: Scenario["owner"]) =>
    searchCommands.threads.output
      .parse(
        await read(searchCommands.threads.name, { query: "ForecastCassowary" }),
      )
      .results.map((t) => t.id)
      .sort();
  const get = async (read: Scenario["owner"], threadId: string) =>
    c.getThread.output.parse(await read(c.getThread.name, { threadId }));
  expect(await search(owner)).toEqual([root.id, reply.id, nested.id].sort());
  expect(await search(guest)).toEqual([]);
  expect(await guest(c.summary.name, {})).toEqual(before);
  expect(await owner(c.download.name, { id, offset: 0 })).toMatchObject({
    data,
  });
  await expect(guest(c.download.name, { id, offset: 0 })).rejects.toThrow(
    /40[34]/,
  );
  await expect(
    guest(contextCommands.getThread.name, {
      threadId: reply.id,
      summariesOnly: true,
    }),
  ).rejects.toThrow(/404/);
  await expect(
    owner(c.shareThread.name, { threadId: root.id, channelId: s.directId }),
  ).rejects.toThrow();
  await expect(
    owner(c.publishThread.name, { threadId: reply.id }),
  ).rejects.toThrow(/parent/);
  await owner(c.save.name, { threadId: reply.id });
  expect(
    (await owner(c.later.name, {})).some(
      (v: { id: string }) => v.id === reply.id,
    ),
  ).toBe(true);
  expect(
    (await guest(c.later.name, {})).some(
      (v: { id: string }) => v.id === reply.id,
    ),
  ).toBe(false);
  expect((await get(owner, root.id)).privateReplyCount).toBe(2);
  await owner(c.publishThread.name, {
    threadId: root.id,
    scope: "thread_only",
    includeWorkLogs: false,
  });
  expect(await search(guest)).toEqual([root.id]);
  expect((await get(owner, root.id)).visiblePrivateDirectReplies).toBe(1);
  expect((await get(guest, root.id)).thread.replyCount).toBe(0);
  await expect(guest(c.attachmentOrigin.name, { id })).rejects.toThrow(/404/);
  expect(JSON.stringify(await guest(c.notifications.name, {}))).toContain(
    root.id,
  );
  await owner(c.publishThread.name, {
    threadId: reply.id,
    scope: "with_replies",
    includeWorkLogs: false,
  });
  expect(await search(guest)).toEqual([root.id, reply.id, nested.id].sort());
  expect((await get(guest, nested.id)).thread.isPrivate).toBe(false);
  expect(await guest(c.download.name, { id, offset: 0 })).toMatchObject({
    data,
  });
});

test("a member’s saved note disappears from search and the open thread when project access ends", async ({
  page,
  scenario: s,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    const projectId = s.projectId;
    await s.owner(projects.update.name, { projectId, visibility: "private" });
    const body = "OtterForecast planned budget";
    const { id: threadId } = c.createThread.output.parse(
      await s.guest(c.createThread.name, {
        channelId: s.channelId,
        body,
        visibility: "private",
      }),
    );
    await s.guest(c.save.name, { threadId });
    await expect(s.owner(c.getThread.name, { threadId })).rejects.toThrow(
      /404/,
    );
    await login(page, s.origin, s.peerPassword, s.peerEmail);
    await button(page, "Later").click();
    await expect(
      page.locator(".f-post").filter({ hasText: body }),
    ).toContainText("Private");
    await button(page, "Back").click();
    await button(page, "Search").click();
    await page.getByRole("searchbox").first().fill("OtterForecast");
    const hit = page.locator(".f-result").filter({ hasText: body });
    await expect(hit).toContainText("Private");
    await hit.click();
    await expect(article(page, body)).toBeVisible();
    await field(page).fill("Never send after access ends");
    await s.owner(projects.changeMember.name, {
      projectId,
      userId: s.peerId,
      role: null,
    });
    await expect(article(page, body)).toHaveCount(0, { timeout: 15000 });
    await expect(field(page)).toHaveCount(0);
    await expect(s.guest(c.getThread.name, { threadId })).rejects.toThrow(
      /40[34]/,
    );
    await button(page, "Back").click();
    await expect(hit).toHaveCount(0);
    expect(phone.commands).not.toContain(c.createThread.name);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("a DM stays public to its participants, with a separate author's note and a redacted link", async ({
  page,
  scenario: s,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    const channelId = s.directId;
    const { id } = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId,
        body: "Private budget estimate",
        visibility: "private",
      }),
    );
    const link = `[Private budget estimate](thread://${id})`;
    await s.owner(c.createThread.name, {
      channelId,
      body: `Shared forecast\n\n${link}`,
    });
    await login(page, s.origin, s.peerPassword, s.peerEmail);
    await page.getByRole("tab", { name: "DMs" }).click();
    await expect(page.getByText(/Private budget estimate/)).toHaveCount(0);
    await page.getByText("Jinsu Choi", { exact: true }).first().click();
    await expect(article(page, "Shared forecast")).toContainText(
      "Private conversation",
    );
    await expect(page.getByText(/Private budget estimate/)).toHaveCount(0);
    await field(page).fill("Ready to review.");
    await button(page, "Send").click();
    await expect(article(page, "Ready to review.")).toBeVisible();
    const list = async (read: Scenario["owner"]) =>
      c.listThreads.output.parse(await read(c.listThreads.name, { channelId }));
    expect((await list(s.owner)).threads.at(-1)).toMatchObject({
      body: "Ready to review.",
      isPrivate: false,
    });
    expect((await list(s.guest)).threads.some((row) => row.id === id)).toBe(
      false,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("first private file and table comments keep counts, image bytes and drafts in their own discussion", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    const text = (value: string) =>
      page.getByText(value, { exact: true }).first();
    await login(page, s.origin, s.password, s.email);
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await text("Dashboard").click();
    await text("README.md").click();
    const file = { projectId: s.projectId, path: "README.md" };
    const comments = page
      .getByRole("button", { name: /^Comments(,|$)/ })
      .first();
    await comments.click();
    await field(page).fill("Author file notes");
    await button(page, "Private").click();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await page.locator('input[type="file"]').last().setInputFiles({
      name: "Confidential.png",
      mimeType: "image/png",
      buffer: png,
    });
    await expect(button(page, "Send privately")).toHaveAttribute(
      "aria-disabled",
      "false",
    );
    await button(page, "Send privately").click();
    const note = article(page, "Author file notes");
    await expect(note).toContainText("Private");
    await expect(note.locator("img").last()).toBeVisible();
    const readFile = async (read: Scenario["owner"]) =>
      fileCommentCommands.get.output.parse(
        await read(fileCommentCommands.get.name, file),
      );
    expect((await readFile(s.guest)).threadCount).toBe(0);
    expect((await readFile(s.owner)).threadCount).toBe(1);
    await button(page, "Back").click();
    await expect(comments).toHaveAccessibleName(/1 thread/);
    await page.reload();
    await page.getByRole("tab", { name: "Data" }).click();
    for (const row of ["Warehouse", "sales", "orders"]) await text(row).click();
    const discussion = page
      .getByRole("button", { name: /^Discussion(,|$)/ })
      .first();
    await discussion.click();
    const table = { rdb: s.database, schema: "sales", table: "orders" };
    const readData = async (read: Scenario["owner"]) =>
      dataChannelCommands.get.output.parse(
        await read(dataChannelCommands.get.name, table),
      );
    await field(page).fill("Personal order note");
    await button(page, "Private").click();
    await button(page, "Back").click();
    expect((await readData(s.owner)).threadCount).toBe(0);
    await discussion.click();
    await expect(field(page)).toHaveText("Personal order note");
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const gate = phone.delayNext(c.createThread.name);
    try {
      await button(page, "Send privately").click();
      await expect.poll(() => gate.received).toBe(true);
      await field(page).fill("Public follow-up");
    } finally {
      gate.release();
    }
    await expect(article(page, "Personal order note")).toContainText("Private");
    await expect(field(page)).toHaveText("Public follow-up");
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect((await readData(s.owner)).threadCount).toBe(1);
    expect((await readData(s.guest)).threadCount).toBe(0);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("publication on another device cannot turn an inherited phone draft into a channel reply", async ({
  scenario: s,
  playwright,
  page,
  browser,
}) => {
  const author = await playwright.request.newContext();
  const reader = await playwright.request.newContext();
  const other = await browser.newPage({
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
  });
  const root = "Forecast to publish";
  const note = "Keep the adjustments personal";
  const { id: threadId } = c.createThread.output.parse(
    await s.owner(c.createThread.name, {
      channelId: s.channelId,
      body: root,
      visibility: "private",
    }),
  );
  const phone = await browserHost(page, author, s.origin);
  const peer = await browserHost(other, reader, s.origin);
  try {
    await login(page, s.origin, s.password, s.email);
    await login(other, s.origin, s.peerPassword, s.peerEmail);
    await discussion(page);
    await discussion(other);
    await expect(article(other, "Kicking off")).toBeVisible();
    await expect(article(other, root)).toHaveCount(0);
    await article(page, root).getByText(root).click();
    await field(page).fill(note);
    await expect(button(page, "Send privately")).toBeVisible();
    await s.owner(c.publishThread.name, {
      threadId,
      scope: "thread_only",
      includeWorkLogs: false,
    });
    await expect(article(other, root)).toBeVisible();
    await article(other, root).getByText(root).click();
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.reload();
    await discussion(page);
    await article(page, root).getByText(root).click();
    await expect(field(page)).toHaveText(note);
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    phone.loseResponse();
    await button(page, "Send privately").click();
    await expect(article(page, note)).toContainText("Private");
    await expect(page.locator("[data-pending-id]")).toHaveCount(0);
    await field(other).fill("What about March?");
    await button(other, "Send").click();
    await expect(article(page, "What about March?")).toBeVisible();
    await expect(article(other, note)).toHaveCount(0);
    const replies = async (read: Scenario["owner"]) =>
      c.listReplies.output.parse(await read(c.listReplies.name, { threadId }))
        .threads;
    expect((await replies(s.owner)).map((r) => r.body)).toEqual([
      note,
      "What about March?",
    ]);
    expect((await replies(s.guest)).map((r) => r.body)).toEqual([
      "What about March?",
    ]);
    await field(page).fill("Do not restore for another user");
    await button(page, "Private").click();
    await button(page, "Back").click();
    await button(page, "Back").click();
    await page.locator(".ab-ws").click();
    await button(page, "Sign out").click();
    await page
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await login(page, s.origin, s.peerPassword, s.peerEmail);
    await discussion(page);
    await article(page, root).getByText(root).click();
    await expect(field(page)).toBeEmpty();
    await expect(article(page, note)).toHaveCount(0);
    expect(phone.errors).toEqual([]);
    expect(peer.errors).toEqual([]);
  } finally {
    phone.close();
    peer.close();
    await other.close();
    await author.dispose();
    await reader.dispose();
  }
});

test("a private follow-up issue can name another assignee without granting access or mirroring", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await field(page).fill("Hold the next release until legal review.");
    await page.getByRole("checkbox", { name: /Also send/ }).click();
    await button(page, "Issue").click();
    await button(page, "Private").click();
    await page
      .locator(".m-compose")
      .getByRole("button", { name: "Status: To-do", exact: true })
      .click();
    await page.getByPlaceholder("Use the first line").fill("Legal review");
    await page
      .getByRole("combobox", { name: "Assignee", exact: true })
      .selectOption({ label: "Anna Park" });
    await button(page, "Done").click();
    const before = await s.guest(c.notifications.name, {});
    await button(page, "Send as private issue").click();
    const issues = page.getByRole("tab", { name: /^Issues 1/ });
    await expect(issues).toBeVisible();
    await issues.click();
    const link = page
      .locator(".m-thread-issue")
      .filter({ hasText: "Legal review" });
    await expect(page.locator(".private-issue")).toContainText("Private");
    const list = async (read: Scenario["owner"]) =>
      issueCommands.list.output.parse(
        await read(issueCommands.list.name, { ancestorId: s.threadId }),
      ).issues;
    const [item] = await list(s.owner);
    expect(item).toMatchObject({
      title: "Legal review",
      isPrivate: true,
      assigneeId: s.peerId,
    });
    expect(await list(s.guest)).toEqual([]);
    expect(await s.guest(c.notifications.name, {})).toEqual(before);
    if (!item) throw Error("Missing private issue");
    const { threadId } = item;
    await expect(s.guest(issueCommands.get.name, { threadId })).rejects.toThrow(
      /404/,
    );
    expect(
      (await s.owner(c.getThread.name, { threadId })).thread.sendToChannel,
    ).toBe(false);
    await link.click();
    await expect(page.locator("[data-root]")).toContainText("Private");
    await s.owner(c.publishThread.name, {
      threadId,
      scope: "thread_only",
      includeWorkLogs: false,
    });
    expect((await list(s.guest)).map((row) => row.threadId)).toContain(
      threadId,
    );
    expect(JSON.stringify(await s.guest(c.notifications.name, {}))).toContain(
      threadId,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("private actions, nested context and an edit interrupted by publication", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    const body = "Internal review summary";
    const { id: threadId } = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body,
        visibility: "private",
      }),
    );
    const reply = "Personal context and private follow-up";
    await s.owner(c.createThread.name, {
      parentThreadId: threadId,
      body: reply,
      visibility: "private",
    });
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    const menu = () =>
      article(page, body)
        .getByRole("button", { name: /Message actions/ })
        .click();
    await menu();
    await expect(
      page.getByRole("button", { name: /Share to a channel/ }),
    ).toBeDisabled();
    await button(page, "Save for later").click();
    const saved = async () =>
      c.later.output
        .parse(await s.owner(c.later.name, {}))
        .some((row) => row.id === threadId);
    await expect.poll(saved).toBe(true);
    await article(page, body).getByText(body).click();
    await page.getByRole("tab", { name: /^Shares/ }).click();
    await expect(
      page.getByText("Make this thread public to share it."),
    ).toBeVisible();
    await button(page, "Thread menu").click();
    await button(page, "View context").click();
    await page.getByRole("tab", { name: "Replies", exact: true }).click();
    await expect(page.getByText(reply, { exact: false }).first()).toBeVisible();
    await button(page, "Back").click();
    await button(page, "Back").click();
    await menu();
    await button(page, "Edit").click();
    await field(page).fill("Updated, still private");
    await button(page, "Save").click();
    await expect(article(page, "Updated, still private")).toContainText(
      "Private",
    );
    await article(page, "Updated, still private")
      .getByRole("button", { name: /Message actions/ })
      .click();
    await button(page, "Edit").click();
    await field(page).fill("Do not publish these changes");
    await s.owner(c.publishThread.name, {
      threadId,
      scope: "thread_only",
      includeWorkLogs: false,
    });
    await expect(
      page.getByRole("textbox", { name: "Edit message" }),
    ).toHaveCount(0);
    expect((await s.guest(c.getThread.name, { threadId })).thread.body).toBe(
      "Updated, still private",
    );
    await expect(article(page, reply)).toHaveCount(0);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("a public unread reply before a private tail advances only to its public cursor", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  const id = s.threadId;
  try {
    await s.owner(c.readThread.name, { threadId: id, excludeRunEvents: true });
    const count = async () =>
      c.followed.output
        .parse(
          await s.owner(c.followed.name, {
            excludeRunEvents: true,
            excludePrivateThreads: true,
          }),
        )
        .find((row) => row.id === id)?.unreadReplyCount;
    const received = "Please review the legal terms.";
    await s.guest(c.createThread.name, { parentThreadId: id, body: received });
    await s.owner(c.createThread.name, {
      parentThreadId: id,
      body: "Draft my review.",
      visibility: "private",
    });
    expect(await count()).toBe(1);
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await expect(article(page, received)).toBeInViewport();
    await expect.poll(count).toBe(0);
    const before = await s.guest(c.summary.name, {});
    await s.connectAgent();
    await field(page).fill("Keep this private");
    await button(page, "Private").click();
    await button(page, "Mention someone").click();
    const candidates = page.getByRole("region", { name: "Mentions" });
    await expect(
      candidates.getByRole("button", { name: /Anna Park/ }),
    ).toBeVisible();
    await expect(
      candidates.getByRole("button", { name: /Dot Agent/ }),
    ).toHaveCount(0);
    await candidates.getByRole("button", { name: /Anna Park/ }).click();
    await button(page, "Send privately").click();
    await expect(article(page, "Keep this private")).toBeVisible();
    const posted = c.listReplies.output
      .parse(await s.owner(c.listReplies.name, { threadId: id }))
      .threads.at(-1);
    expect(posted?.body).toContain(`member://${s.peerId}`);
    expect(posted?.isPrivate).toBe(true);
    expect(await s.guest(c.summary.name, {})).toEqual(before);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("private composer fits constrained screens and restores a failed attachment without moving the next draft", async ({
  page,
  scenario: s,
  playwright,
}, info) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(9000);
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    await page.setViewportSize({ width: 320, height: 298 });
    await field(page).fill("비용을 다시 확인해 주세요.");
    await button(page, "Private").click();
    await button(page, "Mention someone").click();
    const people = page.locator(".m-mention-people button");
    await expect(people.first()).toBeInViewport();
    await expect(field(page)).toBeInViewport();
    await expect(button(page, "Send privately")).toBeInViewport({ ratio: 1 });
    await people.nth(1).click();
    await expect(field(page)).toContainText("@");
    await page.setViewportSize({ width: 360, height: 465 });
    await phone.fontScale(1.5);
    await button(page, "Formatting").click();
    const send = button(page, "Send privately");
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        send.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            bounds = el.closest(".m-compose-card")?.getBoundingClientRect();
          return (
            !!bounds &&
            r.width >= 48 &&
            r.height >= 48 &&
            r.right <= bounds.right + 0.5 &&
            r.bottom <= bounds.bottom + 0.5
          );
        }),
      )
      .toBe(true);
    await page.screenshot({ path: info.outputPath("private-formatting.png") });
    await button(page, "Formatting").click();
    await field(page).fill("");
    const attachment = page.locator('input[type="file"]').last();
    await attachment.setInputFiles({
      name: "Forecast.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("week,cost\n1,90"),
    });
    await expect(send).toHaveAttribute("aria-disabled", "false");
    await s.rejectNextPost();
    await send.click();
    const failed = page.locator("[data-pending-id]");
    await expect(failed).toContainText("Forecast.csv");
    await field(page).fill("Separate message");
    await failed.getByRole("button", { name: "Delete" }).tap();
    await expect(field(page)).toBeFocused();
    await button(page, "Undo").tap();
    await expect(field(page)).toBeFocused();
    await expect(failed).toContainText("Private");
    await expect(failed).toContainText("Forecast.csv");
    await phone.fontScale(2);
    await expect(failed.locator(".private-post")).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        failed.locator(".private-post").evaluate((node) => {
          const box = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            ),
          );
        }),
      )
      .toBe(true);
    await expect(failed.locator(".m-pending-body")).toBeInViewport();
    await page.screenshot({
      path: info.outputPath("private-attachment-retry.png"),
    });
    await failed.getByRole("button", { name: /Try again/ }).tap();
    await expect(failed).toHaveCount(0);
    await expect(field(page)).toHaveText("Separate message");
    const rows = async (read: Scenario["owner"]) =>
      c.listReplies.output
        .parse(await read(c.listReplies.name, { threadId: s.threadId }))
        .threads.filter((row) => row.body.includes("Forecast.csv"));
    expect(await rows(s.owner)).toMatchObject([
      { isPrivate: true, sendToChannel: false },
    ]);
    expect(await rows(s.guest)).toHaveLength(0);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("the phone confirms a scope, folds only direct notes, and preserves an unsent private draft", async ({
  page,
  playwright,
  scenario: s,
}, info) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8000);
    const write = async (body: string, parentThreadId?: string) =>
      c.createThread.output.parse(
        await s.owner(c.createThread.name, {
          channelId: s.channelId,
          body,
          parentThreadId,
          visibility: "private",
        }),
      );
    const root = await write("Forecast for approval");
    const direct = await write("Manager adjustments", root.id);
    const nested = await write("Round the estimate", direct.id);
    const second = await write("Next month", root.id);
    const get = async (id: string) =>
      c.getThread.output.parse(
        await s.guest(c.getThread.name, { threadId: id }),
      );
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await article(page, root.body).getByText(root.body).click();
    await field(page).fill("Keep this draft to myself");
    await field(page).blur();
    const open = () => button(page, "Make public").click();
    const dialog = page.getByRole("dialog");
    const confirm = () =>
      dialog.getByRole("button", { name: "Make public", exact: true }).click();
    await open();
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    await expect(
      dialog.getByRole("radio", { name: /Thread and all replies \(3\)/ }),
    ).toBeEnabled();
    await expect(dialog).toContainText(
      "Drafts and unsent replies stay private.",
    );
    await page.screenshot({ path: info.outputPath("publication-scope.png") });
    await confirm();
    await expect(dialog).toHaveCount(0);
    await expect(button(page, "2 private threads")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(article(page, direct.body)).toHaveCount(0);
    await expect(field(page)).toHaveText("Keep this draft to myself");
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect((await get(root.id)).thread.replyCount).toBe(0);
    await expect(get(direct.id)).rejects.toThrow(/404/);
    await button(page, "2 private threads").click();
    await expect(article(page, direct.body)).toBeVisible();
    await expect(article(page, nested.body)).toHaveCount(0);
    await article(page, direct.body).getByText(direct.body).click();
    await open();
    await dialog.getByRole("radio", { name: /Thread and all replies/ }).check();
    await confirm();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => (await get(nested.id)).thread.body)
      .toBe(nested.body);
    await expect(get(second.id)).rejects.toThrow(/404/);
    expect((await get(root.id)).thread.replyCount).toBe(1);
    expect(
      phone.commands.filter((n) => n === c.publishThread.name),
    ).toHaveLength(2);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("private reactions, follow and deletion do not create a visible peer event or remove another draft", async ({
  page,
  playwright,
  scenario: s,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(7000);
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    const body = "Personal order for next week";
    const peer = await s.guest(c.summary.name, {});
    await field(page).fill(body);
    await button(page, "Private").click();
    await button(page, "Send privately").click();
    const note = article(page, body);
    const id = await note.getAttribute("data-post");
    const get = async () =>
      c.getThread.output.parse(
        await s.owner(c.getThread.name, { threadId: id }),
      ).thread;
    const actions = () =>
      note.getByRole("button", { name: /Message actions/ }).click();
    await field(page).fill("Second draft survives");
    await actions();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /React with/ })
      .first()
      .click();
    await expect
      .poll(async () => (await get()).reactions.some((r) => r.mine))
      .toBe(true);
    const followed = (await get()).isFollowing;
    await actions();
    await button(page, followed ? "Unfollow thread" : "Follow thread").click();
    await expect.poll(async () => (await get()).isFollowing).toBe(!followed);
    await actions();
    await button(page, "Delete").click();
    await page
      .getByRole("dialog")
      .last()
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(note).toHaveCount(0);
    await expect(field(page)).toHaveText("Second draft survives");
    expect(await s.guest(c.summary.name, {})).toEqual(peer);
    await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
      /404/,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("a 200 percent private failure expands on first tap and retries separately from the next locked draft", async ({
  scenario: s,
  page,
  playwright,
}, info) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8000);
    const body = "Individual feedback on the invoice";
    const { id: threadId } = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body,
        visibility: "private",
      }),
    );
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await article(page, body).getByText(body).click();
    await page.setViewportSize({ width: 320, height: 690 });
    await phone.fontScale(2);
    const failed =
      "Ask Finance to review the last line and adjust the shipping cost.";
    await field(page).fill(failed);
    await s.rejectNextPost();
    await button(page, "Send privately").tap();
    const pending = page.locator("[data-pending-id]");
    await expect(
      pending.getByRole("button", { name: /Try again/ }),
    ).toBeVisible();
    const id = await pending.getAttribute("data-pending-id");
    await field(page).fill("Next private draft");
    await page.setViewportSize({ width: 320, height: 405 });
    await expect(field(page)).toBeFocused();
    await pending.getByRole("button", { name: failed }).tap();
    await expect(field(page)).not.toBeFocused();
    await page.setViewportSize({ width: 320, height: 690 });
    const full = pending.locator(".m-pending-body");
    await expect(full).toHaveText(failed);
    await expect
      .poll(() =>
        full.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1,
        ),
      )
      .toBe(true);
    await expect(field(page)).toHaveText("Next private draft");
    await expect(
      pending.getByRole("button", { name: /Try again/ }),
    ).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: info.outputPath("expanded-private-retry.png"),
    });
    await pending.getByRole("button", { name: /Try again/ }).tap();
    await expect(article(page, failed)).toContainText("Private");
    await expect(field(page)).toHaveText("Next private draft");
    await expect(button(page, "Send privately")).toBeVisible();
    expect(
      c.listReplies.output.parse(
        await s.owner(c.listReplies.name, { threadId }),
      ).threads,
    ).toMatchObject([
      { id, body: failed, isPrivate: true, sendToChannel: false },
    ]);
    await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
      /404/,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("scope retries survive an interruption but a revised message needs fresh confirmation", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8500);
    const body = "Adjust the holiday allowance";
    const { id: threadId } = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body,
        visibility: "private",
      }),
    );
    const child = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        parentThreadId: threadId,
        body: "For the London team",
        visibility: "private",
      }),
    );
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await article(page, body).getByText(body).click();
    await expect(article(page, child.body)).toBeVisible();
    await article(page, child.body)
      .getByRole("button", { name: /Message actions/ })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: /Make public/ }),
    ).toBeDisabled();
    await expect(dialog).toContainText("Make the parent thread public first.");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const reject = (command: string) => {
      const gate = phone.delayNext(command, "request");
      gate.reject = true;
      gate.release();
    };
    const confirm = dialog.getByRole("button", {
      name: "Make public",
      exact: true,
    });
    const all = dialog.getByRole("radio", { name: /Thread and all replies/ });
    reject(c.getThread.name);
    await button(page, "Make public").click();
    await expect(dialog).toContainText("Couldn’t load the publication scope.");
    await dialog.getByRole("button", { name: "Try again" }).click();
    await all.check();
    reject(c.publishThread.name);
    await confirm.click();
    await expect(dialog).toContainText("Couldn’t make this thread public.");
    await expect(all).toBeChecked();
    await expect(s.guest(c.getThread.name, { threadId })).rejects.toThrow(
      /404/,
    );
    const revised = "Adjust the 2027 holiday allowance";
    await s.owner(c.editThread.name, { threadId, body: revised });
    await confirm.click();
    await expect(dialog).toContainText("This thread changed.");
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await button(page, "Make public").click();
    await expect(dialog).toContainText(revised);
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    // Another session changes a reply after the last detail read and
    // before this device's publication request reaches the server.
    await all.check();
    const concurrent = phone.delayNext(c.publishThread.name, "request");
    try {
      await confirm.click();
      await expect.poll(() => concurrent.received).toBe(true);
      await s.owner(c.editThread.name, {
        threadId: child.id,
        body: "Personal notes for payroll",
      });
    } finally {
      concurrent.release();
    }
    await expect(dialog).toContainText("This thread changed.");
    await expect(confirm).toBeDisabled();
    await expect(s.guest(c.getThread.name, { threadId })).rejects.toThrow(
      /404/,
    );
    await expect(
      s.guest(c.getThread.name, { threadId: child.id }),
    ).rejects.toThrow(/404/);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await button(page, "Make public").click();
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    const slow = phone.delayNext(c.publishThread.name, "request");
    try {
      await confirm.click();
      await expect.poll(() => slow.received).toBe(true);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Publishing…" }),
      ).toBeDisabled();
    } finally {
      slow.release();
    }
    await expect(dialog).toHaveCount(0);
    expect((await s.guest(c.getThread.name, { threadId })).thread.body).toBe(
      revised,
    );
    await expect(
      s.guest(c.getThread.name, { threadId: child.id }),
    ).rejects.toThrow(/404/);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("focused draft taps keep the intended channel, file and table private targets", async ({
  page,
  scenario: s,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8000);
    const text = (value: string) =>
      page.getByText(value, { exact: true }).first();
    const dialog = page.getByRole("dialog");
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    for (const target of ["# discussion", "README.md", "sales.orders"]) {
      if (target !== "# discussion") {
        await page.reload();
        const file = target === "README.md";
        await page
          .getByRole("tab", { name: file ? "Files" : "Data", exact: true })
          .click();
        for (const entry of file
          ? ["Dashboard", "README.md"]
          : ["Warehouse", "sales", "orders"])
          await text(entry).click();
        await page
          .getByRole("button", {
            name: file ? /^Comments(,|$)/ : /^Discussion(,|$)/,
          })
          .first()
          .click();
      }
      const message = `개인 확인 ${target.replace("# ", "")}`;
      await field(page).fill(message);
      await button(page, "Private").tap();
      await button(page, "Send privately").tap();
      const post = article(page, message);
      await expect(post).toContainText("Private");
      const id = await post.getAttribute("data-post");
      await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
        /404/,
      );
      await field(page).focus();
      await post.getByText(message).tap();
      await expect(page.locator("[data-root]")).toHaveAttribute(
        "data-post",
        id ?? "",
      );
      await expect(text("Only you")).toBeVisible();
      await button(page, "Back").click();
      await expect(field(page)).toHaveText("");
      await expect(page.locator(`[data-post="${id}"]`)).toHaveCount(1);
      const draft = `Keep the source draft for ${target}`;
      await field(page).fill(draft);
      await button(page, "Private").tap();
      await field(page).focus();
      if (target === "README.md") {
        await post.getByRole("button", { name: /Message actions/ }).tap();
        await expect(dialog).toContainText(message);
        await dialog
          .getByRole("button", { name: "Make public", exact: true })
          .tap();
      } else {
        await post.getByText(message).tap();
        await expect(page.locator("[data-root]")).toHaveAttribute(
          "data-post",
          id ?? "",
        );
        await field(page).fill("Private follow-up before confirmation");
        await expect(field(page)).toBeFocused();
        await button(page, "Make public").tap();
      }
      await expect(dialog).toHaveCount(1);
      await expect(dialog).toContainText(`Everyone who can view ${target}`);
      await expect(dialog.getByRole("radio")).toHaveCount(0);
      await button(page, "Cancel").tap();
      if (target !== "README.md") {
        await expect(field(page)).toHaveText(
          "Private follow-up before confirmation",
        );
        await button(page, "Back").click();
      }
      await expect(field(page)).toHaveText(draft);
      await expect(button(page, "Private")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
        /404/,
      );
    }
    expect(phone.commands).not.toContain(c.publishThread.name);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("fold disclosure preserves the focused public draft and sharing choice before a private switch", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8000);
    const draft = "Discuss this in the channel first";
    const hidden = "Private assumption to check";
    await s.owner(c.createThread.name, {
      body: hidden,
      parentThreadId: s.threadId,
      visibility: "private",
    });
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await page
      .getByText("Kicking off the mobile pass", { exact: false })
      .first()
      .click();
    const toggle = button(page, "1 private thread");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await field(page).fill(draft);
    const mirror = page.getByRole("checkbox", { name: /Also send/ });
    await mirror.tap();
    await field(page).focus();
    for (const state of [true, false, true]) {
      await toggle.tap();
      await expect(toggle).toHaveAttribute("aria-expanded", String(state));
      await expect(field(page)).toBeFocused();
      await expect(mirror).toHaveAttribute("aria-checked", "true");
      await expect(field(page)).toHaveText(draft);
      await expect(article(page, hidden)).toHaveCount(state ? 1 : 0);
    }
    await button(page, "Private").tap();
    await expect(mirror).toHaveCount(0);
    await toggle.tap();
    await button(page, "Send privately").tap();
    await expect(button(page, "2 private threads")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(article(page, draft)).toContainText("Private");
    const id = await article(page, draft).getAttribute("data-post");
    expect(
      (await s.owner(c.getThread.name, { threadId: id })).thread,
    ).toMatchObject({ isPrivate: true, sendToChannel: false });
    await expect(s.guest(c.getThread.name, { threadId: id })).rejects.toThrow(
      /404/,
    );
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("Android confirms the selected scope once and keeps the keyboard draft private through disclosure", async ({
  scenario: s,
}, info) => {
  const serial = process.env.MOBILE_ANDROID_SERIAL;
  if (!serial?.startsWith("emulator-")) return test.skip();
  const phone = await androidDriver(serial, s.origin);
  const page = phone.page;
  try {
    const root = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body: "Budget check before the team call",
        visibility: "private",
      }),
    );
    const note = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        body: "Confirm the levy with Finance",
        parentThreadId: root.id,
        visibility: "private",
      }),
    );
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await press(phone, article(page, root.body).getByText(root.body));
    const input = field(page);
    await press(phone, input);
    const draft = "Private second estimate";
    await input.fill(draft);
    const height = () => page.evaluate(() => innerHeight);
    const capture = async (name: string) => {
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await writeFile(info.outputPath(`${name}.png`), phone.grab());
    };
    await expect(input).toHaveText(draft);
    await expect.poll(async () => phone.keyboard(await height())).toBe(true);
    await capture("private-draft");
    await press(phone, button(page, "Make public"));
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    await expect(dialog).toContainText(
      "Drafts and unsent replies stay private.",
    );
    await expect.poll(height).toBe(phone.initialHeight);
    const footer = dialog.getByRole("button", {
      name: "Make public",
      exact: true,
    });
    await expect
      .poll(() =>
        footer.evaluate(
          (el) => innerHeight - el.getBoundingClientRect().bottom,
        ),
      )
      .toBeLessThan(68);
    // The Android keyboard animates outside the WebView. Wait until the
    // whole footer stays anchored with the keyboard dismissed, without
    // tapping an option to force a second layout.
    const settledBottom = await footer.evaluate(async (element) => {
      const started = performance.now();
      let stableSince = started;
      let previous = -1;
      while (performance.now() - started < 3000) {
        await new Promise(requestAnimationFrame);
        const bottom = element.getBoundingClientRect().bottom;
        if (bottom !== previous) {
          previous = bottom;
          stableSince = performance.now();
        }
        if (performance.now() - stableSince >= 360) return innerHeight - bottom;
      }
      return -1;
    });
    expect(settledBottom).toBeGreaterThanOrEqual(0);
    expect(settledBottom).toBeLessThan(68);
    await capture("private-scope");
    await press(
      phone,
      dialog.getByRole("radio", { name: /Thread and all replies/ }),
    );
    await expect(
      dialog.getByRole("radio", { name: /Thread and all replies/ }),
    ).toBeChecked();
    // An unrelated message arriving in the channel must not submit or
    // dismiss the decision above the local draft.
    await s.guest(c.createThread.name, {
      id: randomUUID(),
      channelId: s.channelId,
      body: "The supplier replied in the public channel.",
    });
    await expect(
      dialog.getByRole("radio", { name: /Thread and all replies/ }),
    ).toBeChecked();
    await capture("private-all");
    await press(
      phone,
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    );
    await expect(dialog).toHaveCount(0);
    await expect(input).toHaveText(draft);
    await expect(
      s.guest(c.getThread.name, { threadId: root.id }),
    ).rejects.toThrow(/404/);
    await press(phone, button(page, "Make public"));
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    await press(
      phone,
      dialog.getByRole("button", { name: "Make public", exact: true }),
    );
    await expect(dialog).toHaveCount(0);
    const folded = button(page, "1 private thread");
    await expect(folded).toHaveAttribute("aria-expanded", "false");
    await expect(input).toHaveText(draft);
    await expect(button(page, "Private")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await press(phone, input);
    await expect(input).toBeFocused();
    await expect.poll(async () => phone.keyboard(await height())).toBe(true);
    await capture("private-folded");
    await press(phone, folded);
    await expect(input).toBeFocused();
    await expect(input).toHaveText(draft);
    await expect(article(page, note.body)).toContainText("Private");
    await press(phone, button(page, "Send privately"));
    await expect(article(page, draft)).toContainText("Private");
    await expect(button(page, "2 private threads")).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Replies 2", exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await s.owner(c.getThread.name, { threadId: root.id })).thread
            .replyCount,
      )
      .toBe(2);
    await capture("private-replies");
    expect(
      (await s.guest(c.getThread.name, { threadId: root.id })).thread
        .replyCount,
    ).toBe(0);
    const replies = async (read: Scenario["owner"]) =>
      c.listReplies.output.parse(
        await read(c.listReplies.name, { threadId: root.id }),
      ).threads;
    expect(await replies(s.guest)).toHaveLength(0);
    expect(
      (await replies(s.owner)).filter((r) => r.body === draft),
    ).toMatchObject([{ isPrivate: true, sendToChannel: false }]);
    await press(phone, article(page, draft).getByText(draft));
    await expect(page.locator("[data-root]")).toContainText(draft);
    await expect(page.getByText("Only you", { exact: true })).toBeVisible();
  } finally {
    await phone.close();
  }
});

test("an unexpected private data pull requires an explicit thread-only decision and stays on desktop", async ({
  page,
  scenario: s,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(8500);
    const body = "Check order definitions";
    const root = c.createThread.output.parse(
      await s.owner(c.createThread.name, {
        channelId: s.channelId,
        body,
        issue: { title: "Order definitions", assigneeId: s.peerId },
        visibility: "private",
      }),
    );
    const note = await s.owner(c.createThread.name, {
      parentThreadId: root.id,
      body: "Check gross amount",
      visibility: "private",
    });
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await article(page, body).getByText(body).click();
    await button(page, "Make public").click();
    const dialog = page.getByRole("dialog");
    const all = dialog.getByRole("radio", { name: /Thread and all replies/ });
    await all.check();
    await expect(dialog).toContainText("Anna Park will be notified.");
    const id = randomUUID();
    const title = "Include a data adjustment";
    await s.owner("projects.pull.createPrivate", {
      id,
      issueId: root.id,
      body: title,
      branch: "",
      draft: true,
      paths: [],
      data_targets: [randomUUID().replace(/-4([0-9a-f]{3})-/, "-7$1-")],
    });
    const confirm = dialog.getByRole("button", {
      name: "Make public",
      exact: true,
    });
    await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText(
      "private pull request",
    );
    await expect(all).toBeChecked();
    await expect(all).toBeDisabled();
    await expect(confirm).toBeDisabled();
    expect(phone.commands).not.toContain(c.publishThread.name);
    await expect(
      s.guest(c.getThread.name, { threadId: root.id }),
    ).rejects.toThrow(/404/);
    await dialog.getByRole("radio", { name: "Thread only" }).check();
    await expect(confirm).toBeEnabled();
    await button(page, "Cancel").click();
    await article(page, title).getByText(title).first().click();
    await expect(page.locator("[data-root]")).toContainText(
      "Private pull request",
    );
    await button(page, "Make public").click();
    await expect(dialog).toContainText("Continue on desktop");
    await expect(dialog).toContainText("Nothing has been published.");
    await expect(dialog).toContainText(
      root.issue?.identifier ?? "Missing issue",
    );
    await expect(confirm).toHaveCount(0);
    await button(page, "Done").click();
    await button(page, "Back").click();
    await button(page, "Make public").click();
    await expect(all).toBeDisabled();
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    expect(
      (await s.guest(c.getThread.name, { threadId: root.id })).thread
        .replyCount,
    ).toBe(0);
    for (const threadId of [note.id, id])
      await expect(s.guest(c.getThread.name, { threadId })).rejects.toThrow(
        /404/,
      );
    expect(
      phone.commands.filter((n) => n === c.publishThread.name),
    ).toHaveLength(1);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("synced Agent answers use the existing publication choice without starting a run", async ({
  page,
  scenario: s,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    page.setDefaultTimeout(7000);
    const threadId = randomUUID();
    const body = "Calculate next quarter estimates";
    await s.owner(c.syncPrivate.name, {
      id: threadId,
      channelId: s.channelId,
      revision: 1,
      body,
      kind: "thread",
    });
    const answer = randomUUID();
    await s.owner(c.syncPrivate.name, {
      id: answer,
      channelId: s.channelId,
      revision: 1,
      parentThreadId: threadId,
      aiThreadId: threadId,
      body: "Forecast is ready",
      kind: "answer",
      agentName: "Finance",
    });
    await login(page, s.origin, s.password, s.email);
    await discussion(page);
    await article(page, body).getByText(body).click();
    await button(page, "Make public").click();
    const dialog = page.getByRole("dialog");
    const logs = dialog.getByRole("checkbox", { name: /Include work logs/ });
    await expect(
      dialog.getByRole("radio", { name: "Thread only" }),
    ).toBeChecked();
    await expect(logs).toHaveCount(0);
    await dialog.getByRole("radio", { name: /Thread and all replies/ }).check();
    await expect(logs).toBeChecked();
    await logs.uncheck();
    await dialog
      .getByRole("button", { name: "Make public", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect(
      (await s.guest(c.getThread.name, { threadId: answer })).thread.isPrivate,
    ).toBe(false);
    expect(phone.commands.filter((n) => /^agentRun\./.test(n))).toEqual([
      "agentRun.list",
      "agentRun.list",
    ]);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});

test("revocation removes a private confirmation, the focused draft and the original without sending", async ({
  scenario: s,
  page,
  playwright,
}) => {
  const session = await playwright.request.newContext();
  const phone = await browserHost(page, session, s.origin);
  try {
    await s.owner(projects.update.name, {
      projectId: s.projectId,
      visibility: "private",
    });
    const body = "Review limited forecasts";
    const root = c.createThread.output.parse(
      await s.guest(c.createThread.name, {
        channelId: s.channelId,
        body,
        visibility: "private",
      }),
    );
    await login(page, s.origin, s.peerPassword, s.peerEmail);
    await discussion(page);
    await article(page, body).getByText(body).tap();
    await field(page).fill("Do not send this reply");
    await button(page, "Make public").tap();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toContainText(body);
    await expect(sheet).toContainText(
      "Drafts and unsent replies stay private.",
    );
    await s.owner(projects.changeMember.name, {
      projectId: s.projectId,
      userId: s.peerId,
      role: null,
    });
    await expect(sheet).toHaveCount(0, { timeout: 15000 });
    await expect(article(page, body)).toHaveCount(0);
    await expect(field(page)).toHaveCount(0);
    await expect(
      s.guest(c.getThread.name, { threadId: root.id }),
    ).rejects.toThrow(/40[34]/);
    expect(phone.commands).not.toContain(c.publishThread.name);
    expect(phone.commands).not.toContain(c.createThread.name);
    expect(phone.errors).toEqual([]);
  } finally {
    phone.close();
    await session.dispose();
  }
});
