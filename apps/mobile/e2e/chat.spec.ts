import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { test } from "../../web/browser/home-project-fixture";
import { browserHost } from "./host";

import { login } from "./login";

test("mobile uses the workspace protocol for posts, replies and reactions", async ({
  page,
  playwright,
  workspaceURL,
  project,
}, info) => {
  page.setDefaultTimeout(9500);
  const client = await playwright.request.newContext();
  const host = await browserHost(page, client, workspaceURL);
  const shot = async (name: string) =>
    page.screenshot({
      path: info.outputPath(`${name}.png`),
      animations: "disabled",
    });
  try {
    const owner = page.request;
    const post = async (name: string, data: object) => {
      const r = await owner.post(`${workspaceURL}/api/commands/${name}`, {
        data,
      });
      expect(r.status(), name).toBe(200);
      return r.json();
    };
    const { channelId } = await post("projects.get", {
      projectId: project.id,
    }).then(() => project);
    const channel = c.getChannel.output.parse(
      await post(c.getChannel.name, { channelId }),
    );
    const top = c.createThread.output.parse(
      await post(c.createThread.name, {
        channelId,
        id: randomUUID(),
        body: "Planning the June release\n\nReview the **budget** with the team.",
        visibility: "public",
      }),
    );
    await post(c.createThread.name, {
      parentThreadId: top.id,
      id: randomUUID(),
      body: "The summary is ready to share.",
    });
    await post(c.createThread.name, {
      channelId,
      id: randomUUID(),
      body: "Only I can see this planning note.",
      visibility: "private",
    });
    await shot("login");
    await login(page, workspaceURL, project.ownerPassword);
    await expect(page.getByText("Project flow", { exact: true })).toBeVisible();
    await shot("home");
    await page
      .getByRole("region", { name: "Project flow" })
      .getByRole("button", { name: `# ${channel.name}`, exact: false })
      .click();
    await expect(
      page.getByText("Planning the June release", { exact: false }).first(),
    ).toBeVisible();
    const ownPrivate = page.getByRole("article").filter({
      hasText: "Only I can see this planning note.",
    });
    await expect(
      ownPrivate.getByRole("img", { name: "Private, only you" }),
    ).toBeVisible();
    const actions = '[data-slot="thread-actions"]';
    const zero = ownPrivate.locator(actions).getByRole("button");
    await expect(zero).toHaveCount(3);
    await expect(zero.nth(0)).toHaveAccessibleName("Add reaction");
    await expect(zero.nth(1)).toHaveAccessibleName("Reply");
    await expect(zero.nth(2)).toHaveAccessibleName("Share, 0 shares");
    await expect(zero.nth(2)).toBeDisabled();
    await expect(page.locator(".m-day button").first()).toBeVisible();
    await shot("channel");
    const shared = page
      .getByRole("article")
      .filter({ hasText: "Planning the June release" });
    await shared
      .getByRole("button", { name: "Share, 0 shares", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Share thread" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "1 reply", exact: true }).click();
    await expect(
      page.getByText("The summary is ready to share."),
    ).toBeVisible();
    const direct = page
      .getByRole("article")
      .filter({ hasText: "The summary is ready to share." });
    await expect(direct.locator(actions).getByRole("button")).toHaveCount(3);
    await direct
      .getByRole("button", { name: "Add reaction", exact: true })
      .click();
    await page.getByPlaceholder("Search emoji").fill("thumbsup");
    await page.getByRole("button", { name: "👍", exact: true }).first().click();
    await expect(direct.locator('[data-slot="reaction-stack"]')).toHaveText(
      "👍",
    );
    await shot("thread");
    const editor = page.locator("[contenteditable=true][role=textbox]").last();
    await editor.fill("Hello from mobile");
    await shot("compose");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      page.getByText("Hello from mobile", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Add reaction", exact: true })
      .first()
      .click();
    await page.getByPlaceholder("Search emoji").fill("thumbsup");
    await page.getByRole("button", { name: "👍", exact: true }).first().click();
    await expect(
      page.getByRole("button", { name: "👍 1", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Thread menu" }).click();
    await shot("message-actions");
    await page.getByRole("button", { name: "Save for later" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await post(c.createThread.name, {
      channelId,
      id: randomUUID(),
      body: "Incoming over the event stream",
    });
    await expect(
      page.getByText("Incoming over the event stream"),
    ).toBeVisible();
    await editor.fill("Resend once after a lost response");
    host.loseResponse();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    // The event stream may reconcile a committed message before the failed
    // request returns. Retrying a visible failure must reuse its original ID.
    const again = page.getByRole("button", { name: "Try again", exact: true });
    const sent = page
      .getByRole("article")
      .getByText("Resend once after a lost response", { exact: true });
    await expect(again.or(sent).first()).toBeVisible();
    if (await again.isVisible()) await again.click();
    await expect(sent).toHaveCount(1);
    await expect(again).toHaveCount(0);
    await expect(editor).toHaveText("");
    const timeline = c.listThreads.output.parse(
      await post(c.listThreads.name, { channelId }),
    );
    expect(
      timeline.threads.filter(
        (row) => row.body === "Resend once after a lost response",
      ),
    ).toHaveLength(1);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await page.getByText("Project flow", { exact: true }).click();
    await page.getByText("release notes.md").click();
    await expect(page.getByText("Release notes.")).toBeVisible();
    await shot("markdown");
    expect(
      host.commands.every(
        (name) =>
          !name.match(
            /^(?:plugin|agent|data\.execute|projects\.files\.(?:write|delete))/,
          ),
      ),
    ).toBe(true);
    expect(host.errors).toEqual([]);
  } finally {
    if (!page.isClosed() && info.status !== info.expectedStatus)
      await shot("last").catch(() => {});
    if (host.errors.length) console.log("Browser errors", host.errors);
    host.close();
    await client.dispose();
  }
});
