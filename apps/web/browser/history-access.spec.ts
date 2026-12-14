import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as conversations } from "@work-system/protocol/conversations";
import { managementCommands as projects } from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "./home-project-fixture";

test("a reader loses the project thread in the open tab, restored history and Back, then regains read access", async ({
  browser,
  page,
  project,
  workspaceURL,
}, info) => {
  const member = await browser.newContext({ baseURL: workspaceURL });
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const releaseInitial = Promise.withResolvers<void>();
  const releaseRetry = Promise.withResolvers<void>();
  const releaseReentry = Promise.withResolvers<void>();
  try {
    const invite = await invoke(owner.request, account.createInvite, {
      email: "history-reader@example.test",
    });
    if (!invite.link) throw Error("Missing invitation");
    const identity = await invoke(member.request, account.acceptInvite, {
      name: "History reader",
      token: new URL(invite.link).pathname.split("/").at(-1),
      password: randomUUID(),
    });
    const visibility = (value: "private" | "public") =>
      invoke(owner.request, projects.update, {
        projectId: project.id,
        visibility: value,
      });
    await visibility("public");
    const title = "Read this project status before visibility changes";
    const post = await invoke(owner.request, conversations.createThread, {
      channelId: project.channelId,
      body: title,
    });
    const authorised = await invoke(member.request, conversations.getThread, {
      threadId: post.id,
    });
    expect(authorised.thread).toMatchObject({
      id: post.id,
      channelId: project.channelId,
      body: title,
    });
    const reader = await member.newPage();
    await reader.goto("/#/sent");
    await expect(
      reader.getByRole("button", { name: "Account menu" }),
    ).toBeVisible();
    const address = `#/thread/${post.id}`;
    const follow = async (hash: string) => {
      await reader.evaluate((target) => location.assign(target), hash);
      await expect
        .poll(() => reader.evaluate(() => history.state?.workspaceStep))
        .toBe(0);
    };
    const tab = reader.locator(".ws-top [data-slot=tab]");
    await follow(address);
    await expect(
      reader.getByRole("article").getByText(title, { exact: true }),
    ).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Join project", exact: true }),
    ).toBeVisible();
    await expect(tab.filter({ hasText: title })).toBeVisible();
    await follow("#/later");
    await expect(tab.filter({ hasText: "Later" })).toBeVisible();
    await follow(address);
    await expect(tab.filter({ hasText: title })).toBeVisible();

    // Keep a closed copy in addition to the current tab.
    await reader.keyboard.press("Control+Alt+t");
    const recent = reader
      .locator('[data-slot="new-tab-screen"]:visible')
      .getByRole("group", { name: "Recent", exact: true });
    await expect(
      recent.getByRole("option", { name: title, exact: true }),
    ).toBeVisible();
    await recent.getByRole("option", { name: title, exact: true }).click();
    await expect(tab.filter({ hasText: title })).toHaveCount(2);
    await reader.keyboard.press("Control+Alt+w");
    await expect(tab.filter({ hasText: title })).toHaveCount(1);

    await visibility("private");
    const notFound = reader.getByText(
      "This page doesn't exist or you don't have access.",
      { exact: true },
    );
    await expect(notFound).toBeVisible();
    await expect(tab.filter({ hasText: "Not found" })).toBeVisible();
    await expect(tab.filter({ hasText: title })).toHaveCount(0);
    // Interrupt only the permission request, keeping the product and both sessions live.
    // Wait for both the initial restore check and the first-socket events.ready recheck
    // to fail before unblocking, so events.ready does not resolve Try again mid-click.
    const check = "**/api/commands/navigation.checkLocations";
    const initialRequest = Promise.withResolvers<void>();
    let holdReady = true;
    let readySent = false;
    let firstAborted!: () => void;
    const firstAbort = new Promise<void>((resolve) => {
      firstAborted = resolve;
    });
    let readyAborted!: () => void;
    const readyAbort = new Promise<void>((resolve) => {
      readyAborted = resolve;
    });
    await reader.route(check, async (r) => {
      initialRequest.resolve();
      await releaseInitial.promise;
      await r.abort("internetdisconnected");
      if (readySent) readyAborted();
      else firstAborted();
    });
    await reader.routeWebSocket(/\/ws\?/, (ws) => {
      const server = ws.connectToServer();
      if (!holdReady) return;
      let chain = Promise.resolve();
      server.onMessage((message) => {
        chain = chain.then(async () => {
          if (
            holdReady &&
            typeof message === "string" &&
            message.includes('"events.ready"')
          ) {
            await firstAbort;
            readySent = true;
            holdReady = false;
          }
          ws.send(message);
        });
      });
    });
    await reader.reload();
    await initialRequest.promise;
    const checking = reader.getByRole("status").filter({
      hasText: "Checking access…",
    });
    const failure = reader.getByRole("alert").filter({
      hasText: "Couldn't verify access.",
    });
    const retry = reader.getByRole("button", {
      name: "Try again",
      exact: true,
    });
    await expect(checking).toBeVisible();
    await expect(
      tab.getByText("Checking access…", { exact: true }),
    ).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(notFound).toHaveCount(0);
    await expect(reader.getByText(title, { exact: true })).toHaveCount(0);
    await reader.screenshot({ path: info.outputPath("initial-check.png") });
    releaseInitial.resolve();
    await readyAbort;
    await expect(checking).toHaveCount(0);
    await expect(failure).toBeVisible();
    await expect(retry).toBeVisible();
    await expect(
      tab.getByText("Couldn't verify access.", { exact: true }),
    ).toBeVisible();
    await expect(notFound).toHaveCount(0);
    await expect(reader.getByText(title, { exact: true })).toHaveCount(0);
    const viewport = reader.viewportSize();
    if (!viewport) throw Error("Missing QA viewport");
    for (const width of [1424, 710, 480]) {
      await reader.setViewportSize({ width, height: viewport.height });
      const message = await failure
        .getByText("Couldn't verify access.", {
          exact: true,
        })
        .boundingBox();
      const button = await failure
        .getByRole("button", {
          name: "Try again",
        })
        .boundingBox();
      if (!message || !button) throw Error("Missing access failure controls");
      expect(button.y).toBeGreaterThanOrEqual(message.y + message.height);
      await reader.screenshot({ path: info.outputPath(`failed-${width}.png`) });
    }
    await reader.setViewportSize(viewport);
    await reader.unroute(check);
    await reader.route(check, async (route) => {
      await releaseRetry.promise;
      await route.continue();
    });
    const retried = reader.waitForResponse(
      (r) => r.url().endsWith("/navigation.checkLocations") && r.ok(),
    );
    await retry.click();
    await expect(checking).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(failure).toHaveCount(0);
    releaseRetry.resolve();
    await retried;
    await expect(notFound).toBeVisible();
    await expect(retry).toHaveCount(0);
    await reader.unroute(check);
    await reader.keyboard.press("Control+Alt+Shift+t");
    await expect(tab.filter({ hasText: "Not found" })).toHaveCount(2);
    await reader.keyboard.press("Control+Alt+w");
    await reader.keyboard.press("Control+Alt+t");
    await expect(recent).toBeVisible();
    await expect(
      recent.getByRole("option", { name: title, exact: true }),
    ).toHaveCount(0);
    await reader.keyboard.press("Control+Alt+w");
    await reader.keyboard.press("Control+Alt+y");
    const history = reader.getByRole("dialog", { name: "History" });
    await expect(history).toBeVisible();
    await expect(history.getByText(title, { exact: true })).toHaveCount(0);
    await expect(
      history.getByRole("button", { name: "Later", exact: true }),
    ).toBeVisible();
    await reader.keyboard.press("Escape");
    const back = reader.getByRole("button", { name: "Back", exact: true });
    await back.click();
    await expect(reader).toHaveURL(/#\/later$/);
    await back.click();
    await expect(reader).toHaveURL(/#\/sent$/);
    const forward = reader.getByRole("button", {
      name: "Forward",
      exact: true,
    });
    await forward.click();
    await expect(reader).toHaveURL(/#\/later$/);
    await expect(forward).toBeDisabled();
    await visibility("public");
    await follow(address);
    await expect(tab.filter({ hasText: title })).toBeVisible();
    await reader.route(check, async (route) => {
      await releaseReentry.promise;
      await route.continue();
    });
    await reader.reload();
    await expect(checking).toBeVisible();
    await expect(retry).toHaveCount(0);
    releaseReentry.resolve();
    await expect(
      reader.getByRole("article").getByText(title, { exact: true }),
    ).toBeVisible();
    await expect(checking).toHaveCount(0);
    await expect(failure).toHaveCount(0);
    await reader.unroute(check);
    // Seed the original device's account-scoped post store before its first server ACK.
    const draftId = randomUUID();
    const stored = JSON.stringify([identity.workspace.id, identity.member.id]);
    await reader.route("**/api/commands/thread.create", (route) =>
      route.abort("internetdisconnected"),
    );
    await reader.evaluate(
      async ({ stored, draftId, channelId }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(`work-system:conversations:${stored}`, 1);
          req.onupgradeneeded = () =>
            req.result.createObjectStore("posts", { keyPath: "id" });
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("posts", "readwrite");
            tx.objectStore("posts").put({
              id: draftId,
              channelId,
              body: "Only on this device",
              visibility: "private",
              sendToChannel: false,
              state: "pending",
              createdAt: new Date().toISOString(),
            });
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
          });
        } finally {
          db.close();
        }
        window.dispatchEvent(
          new CustomEvent("work-system:local-post-changed", { detail: stored }),
        );
      },
      { stored, draftId, channelId: project.channelId },
    );
    const checked: string[] = [];
    reader.on("request", (request) => {
      if (request.url().endsWith("/navigation.checkLocations"))
        checked.push(request.postData() ?? "");
    });
    const readMissing = reader.waitForResponse(
      (r) =>
        r.url().endsWith("/thread.get") &&
        r.request().postDataJSON()?.threadId === draftId &&
        r.status() === 404,
    );
    await follow(`#/thread/${draftId}`);
    await readMissing;
    await expect(tab.getByText("Thread", { exact: true })).toBeVisible();
    const restored = reader.waitForResponse(
      (r) => r.url().endsWith("/navigation.checkLocations") && r.ok(),
    );
    await reader.reload();
    await restored;
    await expect(tab.getByText("Thread", { exact: true })).toBeVisible();
    expect(checked.join(" ")).not.toContain(draftId);
  } finally {
    releaseInitial.resolve();
    releaseRetry.resolve();
    releaseReentry.resolve();
    await member.close();
    await owner.close();
  }
});
