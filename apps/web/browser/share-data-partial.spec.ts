import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

test("DC-10 keeps a valid channel selectable and sendable when a Table lookup is pending or denied", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const context = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const gate = Promise.withResolvers<void>();
  try {
    await invoke(context.request, accountCommands.createOwner, {
      workspaceName: "Share tests",
      name: "Owner",
      email: "owner@example.test",
      password: randomUUID(),
    });
    await invoke(context.request, modelCommands.set, {
      modelId: "integration-model",
      alias: "Integration",
      baseUrl: modelProvider.url,
      apiKey: modelProvider.key,
    });
    await invoke(context.request, c.setSendKey, { sendKey: "enter" });
    await sql`create schema sales`;
    await sql`create table sales.orders(id int primary key)`;
    const room = await invoke(context.request, c.createChannel, {
      name: "Discussion",
    });
    const channel = await invoke(context.request, c.createChannel, {
      name: "Sales team",
    });
    const source = await invoke(context.request, c.createThread, {
      channelId: room.id,
      body: "Shared note",
    });

    const page = await context.newPage();
    const sends: unknown[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/api/commands/thread.share"))
        sends.push(req.postDataJSON());
    });
    let mode: "pending" | "ready" | "denied" = "pending";
    const intercepted: number[] = [];
    await page.route("**/api/commands/table.list", async (route) => {
      if (
        route.request().postDataJSON().schema !== "sales" ||
        mode === "ready"
      ) {
        await route.continue();
        return;
      }
      const status = mode === "pending" ? 503 : 403;
      if (status === 503) await gate.promise;
      intercepted.push(status);
      await route.fulfill({
        status,
        json: {
          error: {
            code: status === 403 ? "forbidden" : "unavailable",
            message: "Table list unavailable",
          },
        },
      });
    });
    await page.goto(`/#/channel/${room.id}`);
    await page
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: source.body })
      .getByRole("button", { name: /^Share,/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "Share thread" });
    const target = dialog.getByRole("option", {
      name: channel.name,
      exact: true,
    });
    const send = dialog.getByRole("button", { name: "Send", exact: true });
    const table = dialog.getByRole("option", {
      name: "Workspace > sales > orders",
      exact: true,
    });
    const note = dialog.getByRole("textbox", { name: "Add a message" });
    const pendingRequest = page.waitForRequest(
      (req) =>
        req.url().endsWith("/table.list") &&
        req.postDataJSON().schema === "sales",
    );
    await dialog.getByPlaceholder("Search places to share").fill("sales");
    await pendingRequest;
    await target.click();
    await expect(target).toHaveAttribute("data-checked", "true");
    await expect(send).toBeEnabled();
    gate.resolve();
    const partialError = dialog.getByText(
      "Some data destinations couldn't be loaded.",
    );
    await expect(partialError).toBeVisible();
    await expect(target).toHaveAttribute("data-checked", "true");
    await expect(send).toBeEnabled();
    await expect(table).toHaveCount(0);

    mode = "ready";
    await dialog.getByRole("button", { name: "Try again", exact: true }).click();
    await table.click();
    await expect(table).toHaveAttribute("data-checked", "true");
    await note.fill("Forwarded");
    mode = "denied";
    // An ordinary event refreshes the open dialog's previously successful query.
    await invoke(context.request, c.createThread, {
      channelId: room.id,
      body: "Refresh the active feed",
    });
    await expect(partialError).toBeVisible();
    await expect(table).toHaveCount(0);
    await expect(send).toBeDisabled();
    const bounds = await send.boundingBox();
    if (!bounds) throw new Error("Send button is missing");
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await note.press("Enter");
    expect(sends).toEqual([]);

    await target.click();
    const response = page.waitForResponse((res) =>
      res.url().endsWith("/api/commands/thread.share"),
    );
    await send.click();
    const posted = await response;
    expect(posted.status()).toBe(200);
    const shared = c.shareThread.output.parse(await posted.json());
    await expect(dialog).toHaveCount(0);
    expect(sends).toEqual([
      {
        threadId: source.id,
        channelId: channel.id,
        shareId: shared.id,
        body: "Forwarded",
      },
    ]);
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify({ intercepted, sends }, null, 2),
    );
  } finally {
    gate.resolve();
    await context.close();
    await sql.end();
  }
});
