import { join } from "node:path";
import { type APIRequestContext, expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  repositoryName,
  selectedPath,
} from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { test } from "./home-project-fixture";

// 07 CC-02, CC-03, PB-16: a File view can start a host comment on its own
// anchor ({plugin, data, label}) as well as on a text selection.
test("a plugin File composes file comments on its own anchor and on selected text", async ({
  page,
  project,
  workspaceURL,
  workspaceDataDir,
  projectFlow: { repository },
}, info) => {
  await page.setViewportSize({ width: 1424, height: 900 });
  const address = { projectId: project.id, path: selectedPath };
  async function invoke<T>(
    command: { name: string; output: { parse(input: unknown): T } },
    input: Record<string, unknown>,
    client: APIRequestContext = page.request,
  ) {
    const response = await client.post(
      new URL(`/api/commands/${command.name}`, workspaceURL).href,
      { data: input },
    );
    expect(response.status(), command.name).toBe(200);
    return command.output.parse(await response.json());
  }
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(workspaceDataDir, "device");
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const session = await invoke(accountCommands.getSession, {});
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    });
    if (!runtime.projects) throw Error("No bound device");
    await runtime.projects.command("local.connectFolder", {
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(repository.worktree)),
    });
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    await page.addInitScript((discovery) => {
      if (window !== window.top) return;
      Object.defineProperty(window, "workSystemLocal", {
        value: {
          discovery: async () => discovery,
          chooseFolder: async () => null,
        },
      });
    }, sidecar.discovery);
    // Registered before the package's own bridge so it answers the host's
    // selection request first once a test step sets pluginSelection.
    await page.addInitScript(() => {
      if (window === window.top) return;
      const state = window as unknown as {
        pluginSelection: unknown;
        anchorSelected: unknown[];
        composeReply: unknown;
      };
      state.anchorSelected = [];
      window.addEventListener("message", (event) => {
        const data = event.data;
        if (data?.jsonrpc !== "2.0") return;
        if (data.method === "work-system/notifications/anchor-selected")
          state.anchorSelected.push(data.params);
        if (data.id === "cc-compose") state.composeReply = data;
        if (
          data.method !== "work-system/comments.selection" ||
          !state.pluginSelection
        )
          return;
        event.stopImmediatePropagation();
        window.parent.postMessage(
          {
            jsonrpc: "2.0",
            id: data.id,
            result: { selection: state.pluginSelection },
          },
          "*",
        );
      });
    });

    const opened = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/commands/plugin.open") &&
        r.request().postDataJSON()?.entrypoint === "file",
    );
    await page.goto(
      new URL(
        `/projects/FLOW/files/${encodeURIComponent(selectedPath)}`,
        workspaceURL,
      ).href,
    );
    const view = pluginCommands.open.output.parse(await (await opened).json());
    expect(view.hostContext.file).toMatchObject({ canComment: true });
    const guest = page
      .frameLocator(".ws-pane iframe")
      .frameLocator('iframe[title="Plugin content"]');
    const body = guest.locator("body");
    const paragraph = guest.locator("p").first();
    await expect(paragraph).toBeVisible();
    const quote = ((await paragraph.textContent()) ?? "").trim();
    expect(quote.length).toBeGreaterThan(0);

    const label = "Release notes · first block";
    const anchor = {
      plugin: "markdown",
      data: { block: "first", version: 1 },
      label,
    };
    // Stand in for a package that offers its own anchor: answer the host's
    // selection request and send compose from a marked Comment button.
    await body.evaluate(
      (root, selection) => {
        const state = window as unknown as { pluginSelection: unknown };
        state.pluginSelection = selection;
        const button = document.createElement("button");
        button.textContent = "Comment on block";
        button.setAttribute("data-work-system-comment-compose", "");
        button.addEventListener("click", () => {
          window.parent.postMessage(
            {
              jsonrpc: "2.0",
              id: "cc-compose",
              method: "work-system/comments.compose",
              params: state.pluginSelection,
            },
            "*",
          );
        });
        root.prepend(button);
      },
      { anchor, quote: label },
    );

    const drawer = page.locator('[data-slot="drawer-tab"]');
    const composerQuote = drawer.locator('[data-slot="composer-quote"]');
    await test.step("compose on a plugin anchor from a Comment button", async () => {
      await guest.getByRole("button", { name: "Comment on block" }).click();
      await expect
        .poll(() =>
          body.evaluate(
            () => (window as unknown as { composeReply: unknown }).composeReply,
          ),
        )
        .toMatchObject({ result: {} });
      await expect(composerQuote).toHaveText(label);
      const composer = drawer.locator('[contenteditable="true"]').last();
      await expect(composer).toBeFocused();
      await page.screenshot({
        path: info.outputPath("01-plugin-anchor-draft.png"),
      });
      await composer.pressSequentially("Check the first block");
      const created = page.waitForResponse((r) =>
        r.url().endsWith("/api/commands/plugin.comments.create"),
      );
      await composer.press("Enter");
      expect((await created).status()).toBe(200);
      await expect(
        drawer
          .locator('[data-slot="file-comment-quote"]')
          .filter({ hasText: label }),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath("02-plugin-anchor-posted.png"),
      });
    });
    const info1 = await invoke(fileCommentCommands.get, address);
    const stored = info1.anchors.find(
      (row) => "plugin" in row.anchor && row.anchor.label === label,
    );
    expect(stored?.anchor).toEqual(anchor);

    await test.step("the quote of a plugin anchor returns to the File", async () => {
      await drawer.getByRole("button", { name: label, exact: true }).click();
      await expect
        .poll(() =>
          body.evaluate(
            () =>
              (window as unknown as { anchorSelected: unknown[] })
                .anchorSelected,
          ),
        )
        .toContainEqual({ threadId: stored?.threadId, anchor });
    });

    await test.step("⇧⌘M attaches the plugin's current anchor without a text selection", async () => {
      await page.keyboard.press("Escape");
      await body.evaluate(() => window.getSelection()?.removeAllRanges());
      await guest.getByRole("button", { name: "Comment on block" }).focus();
      await page.keyboard.press("ControlOrMeta+Shift+M");
      await expect(composerQuote).toHaveText(label);
      await page.screenshot({
        path: info.outputPath("03-shortcut-plugin-anchor.png"),
      });
      await composerQuote.getByRole("button", { name: "Remove quote" }).click();
      await expect(composerQuote).toHaveCount(0);
    });

    await test.step("⇧⌘M still attaches selected text as a text anchor", async () => {
      await guest.getByRole("button", { name: "Comment on block" }).focus();
      await body.evaluate(() => {
        (window as unknown as { pluginSelection: unknown }).pluginSelection =
          null;
        const target = document.querySelector("p");
        if (!target) throw Error("Missing paragraph");
        const range = document.createRange();
        range.selectNodeContents(target);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      });
      await page.keyboard.press("ControlOrMeta+Shift+M");
      await expect(composerQuote).toHaveText(quote);
      await page.screenshot({
        path: info.outputPath("04-shortcut-text-anchor.png"),
      });
    });

    const threads = await invoke(conversationCommands.listThreads, {
      channelId: info1.channelId,
    });
    expect(threads.threads.map((row) => row.body)).toContain(
      "Check the first block",
    );
  } finally {
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
  }
});
