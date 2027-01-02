import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { cloudAgentCommands as agents } from "@work-system/protocol/cloud-agents";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { managementCommands } from "@work-system/protocol/projects";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { git } from "../../local/src/projects";
import { setupProjectPair } from "./project-pair";

// 01 C-22, T-07: a cloud Agent's thread in a folder channel shows on the
// project's main channel as an event line with the Agent badge after its alias.
// The line lines up with the thread rows and leaves room for a date divider
// drawn right above it (P-239 design review).
test("a cloud Agent's thread shows in the parent channel's event line with the Agent badge (01 C-22, T-07)", async ({
  browser,
  workspaceURL,
  modelProvider,
  projectFlow: { github, repository },
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await mkdir(join(repository.worktree, "docs"));
    await writeFile(join(repository.worktree, "docs", "guide.md"), "# Guide\n");
    await git(repository.worktree, "add", "docs/guide.md");
    await git(repository.worktree, "commit", "-m", "Add project docs");
    await git(repository.worktree, "push", repository.bare, "main");
    const { project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    // Cloud Agents are called only in public projects (04 9-17).
    await invoke(owner.request, managementCommands.update, {
      projectId: project.id,
      visibility: "public",
    });
    const docs = await invoke(owner.request, c.createChannel, {
      name: "docs-room",
      projectId: project.id,
      folderPath: "docs",
    });
    const issued = await invoke(owner.request, agents.create, {
      service: "chatgpt_dot",
      alias: "Dot",
    });
    const exchanged = await fetch(
      workspaceURL + "/api/commands/cloudAgent.connect",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: issued.connection.code }),
      },
    );
    expect(exchanged.status).toBe(200);
    const { credential } = await exchanged.json();
    const agentPost = async (body: string) => {
      const posted = await fetch(workspaceURL + "/api/commands/thread.create", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + credential,
        },
        body: JSON.stringify({ channelId: docs.id, body }),
      });
      expect(posted.status).toBe(200);
    };
    await agentPost("Docs summary from the agent");

    const page = await owner.newPage();
    await page.goto("/#/channel/" + project.channelId);
    const eventLine = (text: string) =>
      page
        .locator("a, [role=link]")
        .filter({ hasText: "posted a thread in" })
        .filter({ hasText: text });
    const line = eventLine("Docs summary from the agent");
    await expect(line).toHaveCount(1);
    await expect(line).toContainText("Dot");
    await expect(line.getByText("Agent", { exact: true })).toBeVisible();
    await expect(line).toContainText("# docs-room");
    const padding = (target: typeof line) =>
      target.evaluate((element) => {
        const style = getComputedStyle(element);
        return { top: style.paddingTop, left: style.paddingLeft };
      });
    // An event can open a day even if the main channel has no posts yet.
    const day = page.locator(
      '[data-slot="thread-list"] [data-slot="conversation-day"]',
    );
    await expect(day).toHaveCount(1);
    await expect(
      day.locator('[data-slot="date-divider"] button'),
    ).toBeInViewport();
    await expect(day.locator('[data-slot="separator"]')).toBeInViewport();
    await expect(
      line.locator('svg.lucide-hash[aria-hidden="true"]'),
    ).toBeVisible();
    expect(await padding(line)).toEqual({ top: "16px", left: "24px" });
    const shots = async (name: string) => {
      for (const width of [1424, 784]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: info.outputPath(name + "-" + width + ".png"),
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1424, height: 900 });
    };
    await shots("event-line-first");

    // After a thread row the line keeps the regular top padding.
    await invoke(owner.request, c.createThread, {
      channelId: project.channelId,
      body: "Owner note in general",
    });
    await agentPost("Second docs summary");
    const second = eventLine("Second docs summary");
    await expect(second).toHaveCount(1);
    await expect(day).toHaveCount(1);
    expect(await padding(second)).toEqual({ top: "4px", left: "24px" });
    await shots("event-line-after-thread");
  } finally {
    await owner.close();
    await peer.close();
  }
});
