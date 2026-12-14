import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { searchCommands } from "@work-system/protocol/search";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("SR-04, SR-13, SR-14: keep composition, word boundaries and the caret while results update", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const [channel] = await invoke(
      owner.request,
      conversationCommands.listChannels,
      {
        joinedOnly: true,
      },
    );
    for (const body of [
      "마케팅 회의 자료 정리",
      "회의 중 작성한 자료",
      "회의록 초안",
    ]) {
      await invoke(owner.request, conversationCommands.createThread, {
        channelId: channel.id,
        body,
      });
    }
    const page = await owner.newPage();
    const requests: string[] = [];
    page.on("request", (request) => {
      if (
        request.url().endsWith(`/api/commands/${searchCommands.threads.name}`)
      ) {
        requests.push(request.postDataJSON().query);
      }
    });
    await page.goto("/#/search");
    const input = page.getByRole("textbox", { name: "Search query" });
    const hits = page.locator('[data-slot="search-thread-result"]');
    const ime = await owner.newCDPSession(page);
    await input.focus();
    // Pause longer than the 200ms search delay without committing the IME.
    await ime.send("Input.imeSetComposition", {
      text: "회",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await page.waitForTimeout(450);
    expect(requests).toEqual([]);
    await ime.send("Input.imeSetComposition", {
      text: "회의",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await ime.send("Input.insertText", { text: "회의" });
    await expect(input).toHaveValue("회의");
    await expect(hits).toHaveCount(3);
    await ime.detach();

    // Commit another query while the last typed character is a separator.
    await input.fill("자료 ");
    await expect(hits).toHaveCount(2);
    await expect(input).toHaveValue("자료 ");
    await page.keyboard.insertText("회의");
    await expect.poll(() => requests.at(-1)).toBe("자료 회의");
    await expect(input).toHaveValue("자료 회의");
    await input.fill("회의 자료");
    await input.press("Home");
    await input.press("ArrowRight");
    await expect.poll(() => requests.at(-1)).toBe("회의 자료");
    await expect(hits).toHaveCount(2);
    await expect(input).toBeFocused();
    expect(
      await input.evaluate((el: HTMLInputElement) => el.selectionStart),
    ).toBe(1);

    await input.fill('"회의 자료"');
    await input.press("Enter");
    await expect(hits).toHaveCount(1);
    await expect(hits.first()).toContainText("마케팅");
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 870 });
      await expect(input).toHaveValue('"회의 자료"');
      await expect(hits.first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`search-${width}.png`) });
    }
    await page.getByRole("tab", { name: /^People/ }).click();
    await expect(page.getByRole("tab", { name: /^People/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page
      .getByRole("button", { name: "Back", exact: true })
      .first()
      .click();
    await expect(input).toHaveValue('"회의 자료"');
    await expect(hits).toHaveCount(1);
    await input.press("Escape");
    await expect(input).toHaveValue("");
    await expect(
      page.getByText('"회의 자료"', { exact: true }).first(),
    ).toBeVisible();
  } finally {
    await member.close();
    await owner.close();
  }
});

test("a decision found in search can go to Later before its details arrive", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const read = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const c = conversationCommands;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Friday",
    });
    await invoke(member.request, c.joinChannel, { channelId: channel.id });
    await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "행사 장소 검토, 야외 정원",
    });
    const choice = await invoke(owner.request, c.createThread, {
      channelId: channel.id,
      body: "행사 장소 확정, 2층 강당",
    });
    const state = async (viewer: typeof member) =>
      (await invoke(viewer.request, c.getThread, { threadId: choice.id }))
        .thread.savedState;
    const page = await member.newPage();
    await page.goto("/");
    await page
      .locator("aside")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const query = page.getByRole("textbox", { name: "Search query" });
    await query.fill("행사장소오타");
    await expect(page.getByText(/No results for/)).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(query).toBeFocused();
    await page.route(`**/api/commands/${c.getThread.name}`, async (route) => {
      if (route.request().postDataJSON()?.threadId === choice.id) {
        read.resolve();
        await resume.promise;
      }
      await route.continue();
    });
    let writes = 0;
    page.on("request", (r) => {
      if (r.url().endsWith(`/api/commands/${c.save.name}`)) writes++;
    });
    await query.fill("행사 장소");
    const results = page.locator('[data-slot="search-thread-result"]:visible');
    await expect(results).toHaveCount(2);
    const hit = results.filter({ hasText: "확정" });
    await read.promise;
    await hit.click({ button: "right" });
    await page.getByRole("menuitem", { name: /Save for later/ }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Checking saved" }),
    ).toBeVisible();
    expect(writes).toBe(0);
    resume.resolve();
    await expect.poll(() => state(member)).toBe("saved");
    expect(writes).toBe(1);
    expect(await state(owner)).toBeNull();
    await page.screenshot({ path: info.outputPath("saved-in-search.png") });
    await page
      .locator("aside")
      .getByText("Later", { exact: true })
      .first()
      .click();
    const later = page.locator(
      '[data-slot="feed-screen"][data-kind="later"]:visible',
    );
    const row = later.locator(`[data-thread-row-focus="${choice.id}"]`);
    await expect(row).toHaveCount(1);
    await row.hover();
    await row.getByRole("button", { name: "Mark as completed" }).click();
    await expect.poll(() => state(member)).toBe("completed");
    await later.getByRole("tab", { name: "Completed" }).click();
    await row.hover();
    await row.getByRole("button", { name: "Move to saved" }).click();
    await expect.poll(() => state(member)).toBe("saved");
    await later.getByRole("tab", { name: /^Saved/ }).click();
    await expect(row).toHaveCount(1);
    await page.reload();
    await expect(row).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("saved-after-return.png") });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /Remove from Later/ }).click();
    await expect.poll(() => state(member)).toBeNull();
    await expect(row).toHaveCount(0);
    expect(
      (await invoke(owner.request, c.getThread, { threadId: choice.id })).thread
        .body,
    ).toBe("행사 장소 확정, 2층 강당");
  } finally {
    resume.resolve();
    await member.close();
    await owner.close();
  }
});
