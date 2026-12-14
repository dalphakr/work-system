import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type APIRequestContext,
  expect,
  type FrameLocator,
  type Locator,
  type Page,
} from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import {
  githubCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { git } from "../../local/src/lifetime";
import { test } from "./home-project-fixture";

const floatingSelector = '[data-slot="floating-tab-dialog"]';
const mainPaneSelector = `.ws-pane:not(${floatingSelector} *)`;

function guestIn(page: Page, container: string): FrameLocator {
  return page
    .frameLocator(`${container} iframe`)
    .first()
    .frameLocator('iframe[title="Plugin content"]');
}

/** Number of ranges the thread's highlight paints across every frame. */
async function highlightedRanges(page: Page, threadId: string) {
  const sizes = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame
          .evaluate(
            (name) => CSS.highlights.get(name)?.size ?? 0,
            `ws-file-comment-id-${threadId}`,
          )
          .catch(() => 0),
      ),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

async function moveCurrentTabToFloating(page: Page) {
  await page
    .locator('[data-slot="tab-header"] [aria-current="page"]')
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
  await expect(page.locator(floatingSelector)).toBeVisible();
}

/** A reload may restore the floating tab minimized. ⌘J opens it again. */
async function showFloating(page: Page) {
  const floating = page.locator(floatingSelector);
  await expect(async () => {
    if (!(await floating.isVisible()))
      await page.keyboard.press("ControlOrMeta+J");
    await expect(floating).toBeVisible({ timeout: 2000 });
  }).toPass();
  return floating;
}

async function commitFile(
  worktree: string,
  bare: string,
  path: string,
  content: string,
) {
  await writeFile(join(worktree, path), content);
  await git(worktree, "add", "--", path);
  await git(worktree, "commit", "-m", `Update ${path}`);
  await git(worktree, "push", bare, "main");
}

function commandClient(page: Page, workspaceURL: string) {
  return async function invoke<T>(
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
  };
}

// 07 CC-05: the Outdated mark belongs to the frame and its file origin, and a
// deleted thread loses its highlight and Drawer quote in every frame.
test("two refs of one file keep their own Outdated marks and a deleted thread clears its highlight", async ({
  page,
  project,
  workspaceURL,
  projectFlow: { repository },
}, info) => {
  await page.setViewportSize({ width: 1424, height: 900 });
  const invoke = commandClient(page, workspaceURL);
  const path = "outdated refs.md";
  const quote = "Launch checklist approved.";
  await commitFile(
    repository.worktree,
    repository.bare,
    path,
    `# Launch\n\n${quote} Ship on Friday.\n`,
  );
  const ref = await repository.ref("main");
  const address = { projectId: project.id, path };
  const { channelId } = await invoke(fileCommentCommands.ensure, address);
  const root = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote, prefix: "", suffix: "", line: 3 },
    body: "Confirm the launch checklist",
  });
  await commitFile(
    repository.worktree,
    repository.bare,
    path,
    "# Launch\n\nThe checklist moved to the wiki.\n",
  );
  const fileUrl = new URL(
    `/projects/FLOW/files/${encodeURIComponent(path)}`,
    workspaceURL,
  );
  fileUrl.searchParams.set("ref", await repository.ref("main"));
  const refUrl = new URL(fileUrl);
  refUrl.searchParams.set("ref", ref);

  await page.goto(refUrl.href);
  await expect.poll(() => highlightedRanges(page, root.id)).toBeGreaterThan(0);
  await moveCurrentTabToFloating(page);
  await page.goto(fileUrl.href);
  await expect(guestIn(page, mainPaneSelector).locator("body")).toContainText(
    "The checklist moved to the wiki.",
  );
  const floating = await showFloating(page);
  await expect(guestIn(page, floatingSelector).locator("body")).toContainText(
    quote,
  );
  // Only the ref frame finds the quote.
  await expect.poll(() => highlightedRanges(page, root.id)).toBeGreaterThan(0);

  const outdated = (scope: Locator) =>
    scope
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: root.body })
      .locator('[data-slot="thread-status"][data-variant="amber"]')
      .filter({ hasText: /^Outdated$/ });
  const quoteButton = (scope: Locator) =>
    scope.getByRole("button", { name: quote, exact: true });

  await page
    .locator(mainPaneSelector)
    .getByRole("button", { name: /^Comments\s*1$/ })
    .click();
  const drawer = page.locator('[data-slot="drawer-tab"]');
  await expect(outdated(drawer)).toBeVisible();
  await expect(quoteButton(drawer)).toBeDisabled();
  await page.screenshot({
    path: info.outputPath("01-main-frame-outdated.png"),
  });

  await floating.getByRole("button", { name: /^Comments\s*1$/ }).click();
  const floatingComments = floating.locator('[data-slot="drawer-tab"]');
  const refDrawer =
    (await floatingComments.count()) > 0 ? floatingComments : drawer;
  await expect(quoteButton(refDrawer)).toBeEnabled();
  await expect(outdated(refDrawer)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("02-ref-frame-current.png") });

  await invoke(conversationCommands.deleteThread, { threadId: root.id });
  await expect.poll(() => highlightedRanges(page, root.id)).toBe(0);
  await expect(quoteButton(refDrawer)).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(await highlightedRanges(page, root.id)).toBe(0);
  await page.screenshot({ path: info.outputPath("03-deleted-thread.png") });
});

// 07 CC-05: a member who loses read access loses the highlight and the quote.
test("a member removed from the project loses comment highlights and Drawer quotes", async ({
  browser,
  page,
  project,
  workspaceURL,
  projectFlow: { github, repository },
}, info) => {
  const invoke = commandClient(page, workspaceURL);
  const path = "revoked access.md";
  const quote = "Budget review is open.";
  await commitFile(
    repository.worktree,
    repository.bare,
    path,
    `# Budget\n\n${quote} Add your notes.\n`,
  );
  const address = { projectId: project.id, path };
  const { channelId } = await invoke(fileCommentCommands.ensure, address);
  const root = await invoke(conversationCommands.createThread, {
    channelId,
    file: address,
    fileAnchor: { quote, prefix: "", suffix: "", line: 3 },
    body: "Share the budget notes",
  });
  const reviewer = await browser.newContext({ baseURL: workspaceURL });
  try {
    const invitation = await invoke(accountCommands.createInvite, {
      email: "access-reviewer@example.test",
    });
    if (!invitation.link) throw Error("Missing reviewer invitation");
    const reader = await invoke(
      accountCommands.acceptInvite,
      {
        name: "Access reviewer",
        token: new URL(invitation.link).pathname.split("/").at(-1),
        password: randomUUID(),
      },
      reviewer.request,
    );
    const auth = await invoke(githubCommands.authorize, {}, reviewer.request);
    const oauth = new URL(auth.url).searchParams;
    const challenge = oauth.get("code_challenge");
    if (!challenge) throw Error("Missing OAuth challenge");
    await invoke(
      githubCommands.connect,
      { state: oauth.get("state"), code: github.code("reviewer", challenge) },
      reviewer.request,
    );
    await invoke(managementCommands.addMembers, {
      projectId: project.id,
      memberIds: [reader.member.id],
    });
    const reviewerPage = await reviewer.newPage();
    await reviewerPage.setViewportSize({ width: 1424, height: 900 });
    await reviewerPage.goto(
      new URL(`/projects/FLOW/files/${encodeURIComponent(path)}`, workspaceURL)
        .href,
    );
    await expect
      .poll(() => highlightedRanges(reviewerPage, root.id))
      .toBeGreaterThan(0);
    await reviewerPage.getByRole("button", { name: /^Comments\s*1$/ }).click();
    const drawer = reviewerPage.locator('[data-slot="drawer-tab"]');
    await expect(
      drawer.getByRole("button", { name: quote, exact: true }),
    ).toBeVisible();
    await reviewerPage.screenshot({
      path: info.outputPath("01-reviewer-before-removal.png"),
    });

    await invoke(managementCommands.changeMember, {
      projectId: project.id,
      userId: reader.member.id,
      role: null,
    });
    await expect
      .poll(() => highlightedRanges(reviewerPage, root.id), { timeout: 15000 })
      .toBe(0);
    await expect(
      reviewerPage.getByRole("button", { name: quote, exact: true }),
    ).toHaveCount(0);
    await reviewerPage.waitForTimeout(1500);
    expect(await highlightedRanges(reviewerPage, root.id)).toBe(0);
    await reviewerPage.screenshot({
      path: info.outputPath("02-reviewer-after-removal.png"),
    });
  } finally {
    await reviewer.close();
  }
});

// 07 PB-11 and completion condition 11-10: open, contextMenu, comments.compose,
// picker.open, comments.open and ui/open-link share five requests per second
// in one frame.
test("one frame gets five open requests per second across compose and links", async ({
  page,
  project,
  workspaceURL,
  projectFlow: { repository },
}, info) => {
  await page.setViewportSize({ width: 1424, height: 900 });
  // The project fixture sets up the workspace and the FLOW project.
  expect(project.id).toBeTruthy();
  const first = "budget first.md";
  const second = "budget second.md";
  await commitFile(
    repository.worktree,
    repository.bare,
    first,
    "# First\n\nThe first frame.\n",
  );
  await commitFile(
    repository.worktree,
    repository.bare,
    second,
    "# Second\n\nThe second frame.\n",
  );
  // Registered before the package's bridge so it records replies and answers
  // the host's selection request with the plugin anchor a test step sets.
  await page.addInitScript(() => {
    if (window === window.top) return;
    const state = window as unknown as {
      pluginSelection: unknown;
      replies: Record<string, unknown>;
    };
    state.replies = {};
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.jsonrpc !== "2.0") return;
      if (typeof data.id === "string" && data.id.startsWith("pb-"))
        state.replies[data.id] = data;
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
  const fileUrl = (path: string) =>
    new URL(`/projects/FLOW/files/${encodeURIComponent(path)}`, workspaceURL)
      .href;
  await page.goto(fileUrl(second));
  await expect(guestIn(page, ".ws-pane").locator("body")).toContainText(
    "The second frame.",
  );
  await moveCurrentTabToFloating(page);
  await page.goto(fileUrl(first));
  const main = guestIn(page, mainPaneSelector).locator("body");
  await expect(main).toContainText("The first frame.");
  await showFloating(page);
  const other = guestIn(page, floatingSelector).locator("body");
  await expect(other).toContainText("The second frame.");
  for (const [body, prefix] of [
    [main, "pb-main"],
    [other, "pb-other"],
  ] as const)
    await body.evaluate((root, idPrefix) => {
      const state = window as unknown as {
        pluginSelection: unknown;
        sent: string[];
        send(method: string, params: unknown): void;
      };
      state.pluginSelection = {
        anchor: { plugin: "markdown", data: { block: 1 }, label: "Budget" },
        quote: "Budget",
      };
      state.sent = [];
      state.send = (method, params) => {
        const id = `${idPrefix}-${state.sent.length + 1}`;
        state.sent.push(id);
        window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
      };
      const link = () =>
        state.send("ui/open-link", {
          url: `https://example.com/${idPrefix}/${state.sent.length + 1}`,
        });
      const bar = document.createElement("div");
      bar.style.cssText = "display:flex;gap:4px;padding:4px";
      const button = (label: string, run: () => void, marker = false) => {
        const element = document.createElement("button");
        element.textContent = label;
        if (marker)
          element.setAttribute("data-work-system-comment-compose", "");
        element.addEventListener("click", run);
        bar.append(element);
      };
      button("Open link", link);
      button(
        "Comment",
        () => state.send("work-system/comments.compose", state.pluginSelection),
        true,
      );
      button("Open link later", () => setTimeout(link, 300));
      root.prepend(bar);
    }, prefix);

  async function outcomes(body: Locator) {
    return body.evaluate(() => {
      const state = window as unknown as {
        sent: string[];
        replies: Record<
          string,
          { result?: unknown; error?: { data?: { code?: string } } }
        >;
      };
      return state.sent.map((id) => {
        const reply = state.replies[id];
        if (!reply) return "pending";
        return reply.result ? "ok" : (reply.error?.data?.code ?? "error");
      });
    });
  }
  async function settled(body: Locator, count: number) {
    await expect
      .poll(async () => {
        const all = await outcomes(body);
        return all.length >= count && !all.includes("pending");
      })
      .toBe(true);
    return outcomes(body);
  }
  async function point(body: Locator, name: string) {
    const box = await body
      .getByRole("button", { name, exact: true })
      .boundingBox();
    if (!box) throw Error(`Missing ${name}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  const press = (at: { x: number; y: number }) => page.mouse.click(at.x, at.y);
  const banner = page
    .locator(mainPaneSelector)
    .getByRole("link", { name: "Open external link" });

  // The lockstep browser and host can take more than a second to finish
  // a burst under load. Keep the host's monotonic time fixed during each
  // burst while leaving real input, RPC and timers running.
  const advanceInputClock = (milliseconds: number) =>
    page.evaluate((advance) => {
      const time = performance.now() + advance;
      Object.defineProperty(performance, "now", {
        configurable: true,
        value: () => time,
      });
    }, milliseconds);
  await advanceInputClock(0);

  await test.step("compose and four links pass, the sixth request is forbidden", async () => {
    await press(await point(main, "Comment"));
    expect(await settled(main, 1)).toEqual(["ok"]);
    await expect(
      page.locator('[data-slot="drawer-tab"] [contenteditable="true"]').last(),
    ).toBeFocused();
    await main.getByRole("button", { name: "Open link", exact: true }).focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("Enter");
    expect(await settled(main, 6)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
      "forbidden",
    ]);
    await expect(banner).toHaveAttribute(
      "href",
      "https://example.com/pb-main/5",
    );
    await page.screenshot({ path: info.outputPath("01-sixth-forbidden.png") });
  });

  await test.step("another frame's first request still passes", async () => {
    await press(await point(other, "Open link"));
    expect(await settled(other, 1)).toEqual(["ok"]);
  });

  await test.step("a request after one second passes again", async () => {
    await advanceInputClock(1001);
    await press(await point(main, "Open link"));
    expect((await settled(main, 7)).at(-1)).toBe("ok");
  });

  await test.step("five links pass and comments.compose as the sixth is forbidden", async () => {
    await advanceInputClock(1001);
    const link = main.getByRole("button", { name: "Open link", exact: true });
    await link.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("Enter");
    await main.getByRole("button", { name: "Comment", exact: true }).click();
    expect((await settled(main, 13)).slice(7)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
      "forbidden",
    ]);
  });

  await test.step("a frame that lost focus is forbidden with budget left", async () => {
    await advanceInputClock(1501);
    await press(await point(main, "Open link later"));
    await page
      .locator('[data-slot="drawer-tab"] [contenteditable="true"]')
      .last()
      .focus();
    expect((await settled(main, 14)).at(-1)).toBe("forbidden");
  });

  await test.step("a link without a real input is forbidden", async () => {
    await advanceInputClock(1501);
    await main.evaluate(() =>
      (
        window as unknown as { send(method: string, params: unknown): void }
      ).send("ui/open-link", { url: "https://example.com/no-input" }),
    );
    expect((await settled(main, 15)).at(-1)).toBe("forbidden");
    await expect(banner).not.toHaveAttribute(
      "href",
      "https://example.com/no-input",
    );
  });
});
