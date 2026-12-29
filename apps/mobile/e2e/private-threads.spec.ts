import { randomUUID } from "node:crypto";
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
import { androidDriver } from "./catalog";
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
  await expect(button(first, "Try again")).toBeVisible();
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
  await button(page, "Try again").click();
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
    await button(page, "Status: To-do").click();
    await page.getByPlaceholder("Use the first line").fill("Legal review");
    await page
      .getByLabel("Assignee", { exact: true })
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
    await expect(link).toContainText("Private");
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
        .parse(await s.owner(c.followed.name, { excludeRunEvents: true }))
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
