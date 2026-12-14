import { expect } from "@playwright/test";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { failRead, gate } from "./loading-feedback";

for (const target of ["thread", "channel"] as const) {
  test(`a later ${target} context edit survives the first save and a failed second save`, async ({
    browser,
    workspaceURL,
    modelProvider,
  }) => {
    const owner = await browser.newContext({ baseURL: workspaceURL });
    const peer = await browser.newContext({ baseURL: workspaceURL });
    const holdFirst = gate();
    const started = gate();
    const holdFailure = gate();
    try {
      await setupAccounts(owner.request, peer.request, modelProvider);
      const room = await invoke(owner.request, c.createChannel, {
        name: "Context saves",
      });
      await invoke(peer.request, c.joinChannel, { channelId: room.id });
      const root = await invoke(owner.request, c.createThread, {
        channelId: room.id,
        body: "Release planning",
      });
      const reply = await invoke(owner.request, c.createThread, {
        channelId: room.id,
        parentThreadId: root.id,
        body: "Verify the draft",
      });
      if (target === "channel")
        await invoke(owner.request, contextCommands.editChannel, {
          channelId: room.id,
          summary: "Initial context",
        });
      const page = await owner.newPage();
      const sent: string[] = [];
      await page.route(
        `**/api/commands/${(target === "channel" ? contextCommands.editChannel : contextCommands.editThread).name}`,
        async (route) => {
          const input = route.request().postDataJSON();
          if (
            target === "channel"
              ? input.channelId !== room.id
              : input.threadId !== reply.id
          )
            return route.fallback();
          sent.push(input.summary);
          if (sent.length === 1) {
            started.release();
            await holdFirst.wait;
          }
          if (sent.length === 2) {
            await holdFailure.wait;
            return route.fulfill(failRead);
          }
          return route.continue();
        },
      );
      const channel = target === "channel";
      if (channel) {
        await page.goto(`/#/channel/${room.id}`);
        await page.getByRole("button", { name: "Channel actions" }).click();
        await page.getByRole("menuitem", { name: "Channel details" }).click();
      } else {
        await page.goto(`/#/thread/${root.id}`);
        const row = page.locator(`[data-thread-row-focus="${reply.id}"]`);
        await row
          .getByText("Verify the draft", { exact: true })
          .click({ button: "right" });
        await page.getByRole("menuitem", { name: "View context" }).click();
      }
      const dialog = channel
        ? page.locator('[data-slot="channel-details-dialog"]')
        : page.getByRole("dialog", { name: "Thread context" });
      const context = channel
        ? dialog.locator('[data-slot="channel-context"]')
        : dialog;
      await context.getByRole("button", { name: "Edit", exact: true }).click();
      const field = context.getByRole("textbox", {
        name: channel ? "Channel context" : "Earlier context",
      });
      const save = context.getByRole("button", { name: "Save", exact: true });
      const read = async () =>
        channel
          ? (
              await invoke(peer.request, contextCommands.getChannel, {
                channelId: room.id,
              })
            ).summary
          : (
              await invoke(peer.request, contextCommands.getThread, {
                threadId: reply.id,
                parts: ["preceding"],
              })
            ).summaries.preceding?.summary;
      await field.fill("First summary");
      await save.click();
      await started.wait;
      await field.fill("Second summary");
      holdFirst.release();
      await expect.poll(read).toBe("First summary");
      await expect(save).toBeEnabled();
      await expect(field).toHaveValue("Second summary");
      await save.click();
      await expect(save.locator('[data-slot="spinner"]')).toBeVisible();
      await expect(save).toBeDisabled();
      holdFailure.release();
      await expect(dialog.getByRole("alert")).toContainText(
        channel ? "Couldn't save the summary." : "Couldn't save changes.",
      );
      await expect(field).toHaveValue("Second summary");
      expect(await read()).toBe("First summary");
      await save.click();
      await expect(field).toHaveCount(0);
      await expect(
        context.getByText("Second summary", { exact: channel }),
      ).toBeVisible();
      expect(await read()).toBe("Second summary");
      expect(sent).toEqual([
        "First summary",
        "Second summary",
        "Second summary",
      ]);
    } finally {
      started.release();
      holdFirst.release();
      holdFailure.release();
      await owner.close();
      await peer.close();
    }
  });
}
