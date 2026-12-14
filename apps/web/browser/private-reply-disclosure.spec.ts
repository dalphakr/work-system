import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("Thread only groups just the current reader's private replies", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const room = await invoke(a.request, c.createChannel, {
      name: "release-drafts",
    });
    await invoke(b.request, c.joinChannel, { channelId: room.id });
    const root = await invoke(a.request, c.createThread, {
      channelId: room.id,
      body: "Publish the plan",
      visibility: "private",
    });
    for (const body of ["Draft details one", "Draft details two"])
      await invoke(a.request, c.createThread, {
        parentThreadId: root.id,
        visibility: "private",
        body,
      });
    const ap = await a.newPage();
    await ap.goto(`/#/thread/${root.id}`);
    await expect(
      ap.getByText("Draft details one", { exact: true }),
    ).toBeVisible();
    await invoke(a.request, c.publishThread, {
      threadId: root.id,
      scope: "thread_only",
    });
    await invoke(b.request, c.createThread, {
      parentThreadId: root.id,
      body: "Public clarification",
    });
    const bp = await b.newPage();
    await bp.goto(`/#/thread/${root.id}`);
    const av = ap.locator(`[data-conversation-thread="${root.id}"]`);
    const bv = bp.locator(`[data-conversation-thread="${root.id}"]`);
    const toggle = av.getByRole("button", { name: "2 private threads" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(
      av.getByText("Draft details one", { exact: true }),
    ).toHaveCount(0);
    await expect(
      bv.getByText("Public clarification", { exact: true }),
    ).toBeVisible();
    await expect(
      bv.getByRole("button", { name: /private threads?/i }),
    ).toHaveCount(0);
    await expect(
      bv.getByText("Draft details one", { exact: true }),
    ).toHaveCount(0);
    await ap.screenshot({ path: info.outputPath("owner-collapsed.png") });
    await bp.screenshot({ path: info.outputPath("reader-public-only.png") });
    await toggle.click();
    await expect(
      av.getByText("Draft details two", { exact: true }),
    ).toBeVisible();
    await expect(
      av.locator('[data-slot="thread-status"][data-variant="amber"]'),
    ).toHaveCount(2);
    await ap.screenshot({ path: info.outputPath("owner-expanded.png") });
    await toggle.press("Enter");
    await expect(
      av.getByText("Draft details two", { exact: true }),
    ).toHaveCount(0);
    await invoke(b.request, c.createThread, {
      parentThreadId: root.id,
      visibility: "private",
      body: "Member draft",
    });
    for (const [owner, privateCount, replies] of [
      [a, 2, 3],
      [b, 1, 2],
    ] as const) {
      const detail = await invoke(owner.request, c.getThread, {
        threadId: root.id,
      });
      expect(detail.visiblePrivateDirectReplies).toBe(privateCount);
      expect(detail.thread.replyCount).toBe(replies);
      const list = await invoke(owner.request, c.listReplies, {
        threadId: root.id,
      });
      expect(list.threads.length).toBe(replies);
    }
    await expect(
      bv.getByRole("button", { name: "1 private thread" }),
    ).toBeVisible();
    await expect(av.getByText("Member draft", { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
