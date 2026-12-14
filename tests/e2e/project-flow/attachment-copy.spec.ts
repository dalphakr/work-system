import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { fileCommentCommands as comments } from "@work-system/protocol/file-comments";
import {
  fileCommands,
  githubCommands as github,
  grantCommands,
  managementCommands as projects,
} from "@work-system/protocol/projects";
import { listen } from "../../../apps/local/src/http.ts";
import { git } from "../../../apps/local/src/projects.ts";
import { Runtime } from "../../../apps/local/src/runtime.ts";
import { invoke, setupAccounts } from "../setup-accounts";
import { test } from "./fixture";
import { repositoryName } from "./repository";

test("an attachment opens separately from its download and copies into a project's working folder", async ({
  browser,
  projectFlow,
  workspaceURL,
  modelProvider,
}) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const { worktree } = projectFlow.repository;
  const originalDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(
    dirname(worktree),
    "attachment-device",
  );
  const runtime = new Runtime(workspaceURL);
  const { server, discovery } = await listen(workspaceURL, (name, input) =>
    runtime.command(name, input),
  );
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const owner = await invoke(a.request, account.getSession, {});
    const reader = await invoke(b.request, account.getSession, {});
    await invoke(a.request, github.setup, {
      ...projectFlow.github.config,
      callback: new URL("/github/callback", workspaceURL).href,
    });
    for (const [client, actor] of [
      [a, "author"],
      [b, "reviewer"],
    ] as const) {
      const auth = new URL(
        (await invoke(client.request, github.authorize, {})).url,
      );
      const state = auth.searchParams.get("state"),
        challenge = auth.searchParams.get("code_challenge");
      if (!state || !challenge) throw Error("Missing fixture authorization");
      await invoke(client.request, github.connect, {
        state,
        code: projectFlow.github.code(actor, challenge),
      });
    }
    const project = await invoke(
      a.request,
      { ...projects.create, output: projects.create.output.pick({ id: true }) },
      {
        repository: repositoryName,
        identifier: "DOC",
        name: "Attachment copies",
        visibility: "private",
        memberIds: [],
      },
    );
    const [general] = await invoke(a.request, c.listChannels, {
      joinedOnly: true,
    }).then((rows) => rows.filter((row) => row.isDefault && !row.projectId));
    if (!general) throw Error("Expected the general channel.");
    await invoke(b.request, c.joinChannel, { channelId: general.id });
    const uploadId = randomUUID();
    const filename = "proposal.md";
    const original = Buffer.from(
      "# Project proposal\n\nThe original is retained.\n",
    );
    await invoke(a.request, c.upload, {
      id: uploadId,
      name: filename,
      size: original.length,
      offset: 0,
      data: original.toString("base64"),
    });
    const post = await invoke(a.request, c.createThread, {
      channelId: general.id,
      body: `[${filename}](attachment://${uploadId})`,
    });
    const reply = await invoke(b.request, c.createThread, {
      parentThreadId: post.id,
      body: "Review of the original attachment.",
    });
    await runtime.parent({
      type: "bind",
      serverOrigin: workspaceURL,
      workspaceId: owner.workspace.id,
      accountId: owner.member.id,
      sessionCookie: (await a.cookies())
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    });
    const grant = await runtime.parent({
      type: "folder",
      path: worktree,
    });
    if (!("grantId" in grant)) throw Error("Expected a folder grant.");
    await runtime.command("local.connectFolder", {
      grantId: grant.grantId,
      projectId: project.id,
      method: "existing",
      repository: repositoryName,
      defaultBranch: "main",
    });
    await mkdir(join(worktree, "proposals"));
    await a.addInitScript(({ baseUrl, token }) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => ({ baseUrl, token }) },
      });
    }, discovery);
    const page = await a.newPage();
    await page.goto(`/#/thread/${post.id}`);
    const row = page.getByRole("button", {
      name: `Open ${filename}`,
      exact: true,
    });
    await expect(row).toBeVisible();
    await row.hover();
    const sourceFrame = page
      .locator("[data-frame]")
      .filter({ has: row })
      .last();
    const sourceId = await sourceFrame.getAttribute("data-frame");
    // A held press from the original post opens a Drawer before the main tab is split.
    const press = await row.boundingBox();
    if (!press) throw Error("Missing original attachment row");
    await page.mouse.move(
      press.x + press.width / 2,
      press.y + press.height / 2,
    );
    await page.mouse.down();
    const drawer = page.locator('[data-slot="drawer-tab"]:visible').last();
    try {
      await expect(
        drawer.getByRole("button", { name: "Open thread", exact: true }),
      ).toBeVisible();
    } finally {
      await page.mouse.up();
    }
    await page.screenshot({
      path: test.info().outputPath("attachment-drawer.png"),
    });
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await row.click();
    const openThread = page
      .getByRole("button", { name: "Open thread", exact: true })
      .last();
    await expect(openThread).toBeVisible();
    const frame = page
      .locator("[data-frame]")
      .filter({ has: openThread })
      .last();
    expect(await frame.getAttribute("data-frame")).not.toBe(sourceId);
    const left = await sourceFrame.boundingBox(),
      right = await frame.boundingBox();
    expect(left && right && right.x >= left.x + left.width - 1).toBe(true);
    await frame
      .getByRole("button", { name: "More", exact: true })
      .last()
      .click();
    await expect(
      page.getByRole("menuitem", { name: "Download", exact: true }),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Add to project…" }).click();
    const dialog = page.getByRole("dialog", { name: "Add to project" });
    await expect(dialog).toBeVisible();
    const projectPicker = dialog.getByRole("combobox", {
      name: "Project",
      exact: true,
    });
    const folderPicker = dialog.getByRole("combobox", {
      name: "Folder",
      exact: true,
    });
    await expect(
      projectPicker.getByRole("option", {
        name: "Attachment copies",
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(folderPicker).toHaveCount(0);
    await projectPicker.selectOption(project.id);
    await expect(
      folderPicker.getByRole("option", { name: "proposals", exact: true }),
    ).toHaveCount(1);
    await folderPicker.selectOption("proposals");
    await page.screenshot({
      path: test.info().outputPath("choose-project-folder.png"),
    });
    await dialog
      .getByRole("button", { name: "Add to project", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect(await readFile(join(worktree, "proposals", filename))).toEqual(
      original,
    );
    const address = { projectId: project.id, path: `proposals/${filename}` };
    expect(
      (await invoke(a.request, comments.get, address)).channelId,
    ).toBeNull();
    const ch = await invoke(a.request, comments.ensure, address);
    await invoke(a.request, c.createThread, {
      channelId: ch.channelId,
      body: "Review of the project copy.",
    });
    expect((await invoke(a.request, comments.get, address)).channelId).toBe(
      ch.channelId,
    );
    const denied = await b.request.post("/api/commands/fileChannel.get", {
      data: address,
    });
    expect([403, 404]).toContain(denied.status());
    expect(
      (await invoke(b.request, c.download, { id: uploadId, offset: 0 })).data,
    ).toBe(original.toString("base64"));
    expect(
      (
        await invoke(b.request, c.listReplies, { threadId: post.id })
      ).threads.map((r) => r.id),
    ).toEqual([reply.id]);
    // Share the ordinary project file through Git, then grant the second account project access.
    await git(worktree, "add", "--", address.path);
    await git(worktree, "commit", "-m", "Share attachment copy");
    await git(worktree, "push", "origin", "main");
    await invoke(a.request, projects.addMembers, {
      projectId: project.id,
      memberIds: [reader.member.id],
    });
    await invoke(b.request, grantCommands.accept, { projectId: project.id });
    expect((await invoke(b.request, comments.get, address)).channelId).toBe(
      ch.channelId,
    );
    expect((await invoke(b.request, fileCommands.read, address)).content).toBe(
      original.toString("utf8"),
    );
    expect(reader.member.id).not.toBe(owner.member.id);
    const origin = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/commands/attachment.getOrigin") &&
        response.request().postDataJSON().id === uploadId,
    );
    await openThread.click();
    expect(await (await origin).json()).toEqual({ threadId: post.id });
    await expect(
      page
        .getByText("Review of the original attachment.", { exact: true })
        .last(),
    ).toBeVisible();
  } finally {
    await a.close();
    await b.close();
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    await closed;
    await runtime.shutdown();
    if (originalDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = originalDir;
  }
});
