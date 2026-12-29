import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Build the iPad Swift test host first.");

// The macOS transport fixture has no UIApplication. Supply only the pending
// address and confirmation response. Registration, authentication and all
// workspace commands still use the Swift host and isolated workspace.
async function handoff(page: Page, initial?: string) {
  let pending: string | null | true = initial ?? null;
  let reads = 0;
  let allow = true;
  const prompts: string[] = [];
  await page.exposeFunction(
    "addressRequest",
    (message: { action: string; origin: string }) => {
      if (message.action === "confirmAddress") {
        prompts.push(message.origin);
        return allow;
      }
      reads++;
      const value = pending;
      pending = null;
      return value;
    },
  );
  await page.addInitScript(() => {
    if (window !== window.top) return;
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        const host = Reflect.get(window, "webkit").messageHandlers.tablet;
        const send = host.postMessage;
        host.postMessage = (input: { action: string }) =>
          ["takeAddress", "confirmAddress"].includes(input.action)
            ? Reflect.get(window, "addressRequest")(input)
            : send(input);
      },
      { once: true },
    );
  });
  return {
    prompts,
    reads: () => reads,
    queue(value: string) {
      pending = value;
    },
    consent(value: boolean) {
      allow = value;
    },
    async open(value: string | null | true) {
      const before = reads;
      pending = value;
      await page.evaluate(() =>
        window.dispatchEvent(new Event("work-system:ipad-open-address")),
      );
      await expect.poll(() => reads).toBeGreaterThan(before);
    },
  };
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}
async function add(page: Page) {
  await button(page, "Workspace menu").tap();
  await page
    .getByRole("menuitem", { name: "Add workspace", exact: true })
    .tap();
}
async function credentials(page: Page, email: string, password: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await button(page, "Sign in").tap();
}
async function activeMember(page: Page, origin: string) {
  const result = await page.request.post(`${origin}/__ipad/registrations`, {
    data: {},
    headers: { origin },
  });
  const { active, registrations } = (await result.json()).value;
  return registrations.find((r: { id: string }) => r.id === active)?.memberId;
}

test("a cold link waits for Add, a warm handoff preserves drafts, and a signed-out link resumes at its target", async ({
  page,
  scenario,
}) => {
  page.setDefaultTimeout(12000);
  const thread = `${scenario.origin}/#/thread/${scenario.threadId}`;
  const link = await handoff(page, thread);
  const host = await tablet(page, undefined, process.env.PAD_ADDRESS_CLIENT);
  const input = page.getByLabel("Server address");
  const threadView = page.locator(
    `[data-conversation-thread="${scenario.threadId}"]:visible`,
  );
  const editor = threadView.locator(
    '[data-ipad-composer] .ProseMirror[contenteditable="true"]',
  );
  const issue = page
    .getByText("Redesign the client dashboard", { exact: false })
    .first();
  const draft = "Recheck the release notes after the handoff.";
  const problems: string[] = [];
  page.on("pageerror", (e) => {
    // WebKit places the requested origin in the error name. Report only the
    // local command, never an account link or its full URL.
    const route =
      /\/(?:api\/commands|__ipad)\/([a-zA-Z.]+)\s+due to access control checks/.exec(
        e.message,
      );
    problems.push(route ? `Blocked request to ${route[1]}` : e.name);
  });
  const delayedRead = Promise.withResolvers<void>();
  let sent = false;
  try {
    await expect(input).toHaveValue(scenario.origin);
    expect(link.reads()).toBe(1);
    expect(link.prompts).toHaveLength(0);
    link.consent(false);
    await button(page, "Continue").tap();
    await expect.poll(() => link.prompts.length).toBe(1);
    await expect(input).toHaveValue(scenario.origin);
    link.consent(true);
    await button(page, "Continue").tap();
    await credentials(page, scenario.email, scenario.password);
    await expect(threadView).toBeVisible({ timeout: 20000 });
    await expect(issue).toBeVisible();
    await editor.fill(draft);
    await link.open(true);
    await link.open(null);
    await expect(editor).toHaveText(draft);
    // Open a link while the previous document still has an automatic
    // receipt in flight. Deliver it to the real server, but delay its reply.
    await page.route(
      "**/api/commands/channel.markRead",
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        sent = true;
        await delayedRead.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const before = link.reads();
    await link.open(`${scenario.origin}/#/channel/${scenario.channelId}`);
    await expect(
      page.locator(
        `[data-conversation-channel="${scenario.channelId}"]:visible`,
      ),
    ).toBeVisible({ timeout: 16000 });
    await expect.poll(link.reads).toBe(before + 2);
    await expect(page.locator('[data-slot="tab"]:visible')).toHaveCount(2);
    await expect.poll(() => sent, { timeout: 12000 }).toBe(true);
    await link.open(`${scenario.origin}/threads/${scenario.threadId}`);
    await expect(editor).toHaveText(draft, { timeout: 16000 });
    delayedRead.resolve();
    const table = "/data/workspace/schemas/sales/tables/orders?row=1001";
    await link.open(scenario.origin + table);
    await expect(
      page.locator('[data-slot="table-screen"]:visible').first(),
    ).toContainText("Anna Park", { timeout: 18000 });
    expect(page.url()).toBe(host.origin + table);
    await button(page, "Account menu").first().tap();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).tap();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
      scenario.email,
    );
    await link.open(thread);
    await expect
      .poll(() => page.url())
      .toBe(`${host.origin}/#/thread/${scenario.threadId}`);
    await credentials(page, scenario.email, scenario.password);
    await expect(editor).toHaveText(draft, { timeout: 16000 });
    expect(await activeMember(page, host.origin)).toBe(scenario.memberId);
    expect(problems).toEqual([]);
    console.log(
      "Cold Add, declined consent, exact thread, current channel, retained draft, table row and sign-in continuation passed.",
    );
  } finally {
    delayedRead.resolve();
    await host.close();
  }
});

test("pasted links prefer the active or latest account and account tokens only reach their own forms", async ({
  page,
  scenario,
}) => {
  page.setDefaultTimeout(12000);
  const link = await handoff(page);
  const host = await tablet(page, undefined, process.env.PAD_ADDRESS_CLIENT);
  const input = page.getByLabel("Server address");
  const menu = button(page, "Workspace menu");
  const thread = `${scenario.origin}/#/thread/${scenario.threadId}`;
  const threadView = page.locator(
    `[data-conversation-thread="${scenario.threadId}"]:visible`,
  );
  try {
    await connect(page, scenario);
    await add(page);
    await connect(page, {
      origin: scenario.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await add(page);
    await input.fill(`worksystem://open?url=${encodeURIComponent(thread)}`);
    await button(page, "Continue").tap();
    await expect(threadView).toBeVisible({ timeout: 16000 });
    expect(await activeMember(page, host.origin)).toBe(scenario.peerId);

    // An anonymous login has no saved account. Prefer the last used member,
    // even though the owner still comes first in the workspace menu.
    await add(page);
    await input.fill(scenario.origin);
    await button(page, "Continue").tap();
    await expect(page.getByLabel("Email", { exact: true })).toBeEmpty();
    await link.open(thread);
    await expect(threadView).toBeVisible({ timeout: 16000 });
    expect(await activeMember(page, host.origin)).toBe(scenario.peerId);
    // A queued launch must still check access with the selected member,
    // even when the author also has a valid session on this iPad.
    const privateId = randomUUID();
    const body = "This note belongs to the owner only.";
    const created = await scenario.owner("thread.create", {
      channelId: scenario.channelId,
      id: privateId,
      body,
      visibility: "private",
    });
    expect(created).toMatchObject({
      id: privateId,
      isPrivate: true,
      authorId: scenario.memberId,
    });
    await expect(
      scenario.guest("thread.get", { threadId: privateId }),
    ).rejects.toThrow();
    link.queue(`${scenario.origin}/#/thread/${privateId}`);
    await page.reload();
    await expect(
      page
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible({ timeout: 16000 });
    await expect(page.locator("body")).not.toContainText(body);
    expect(await activeMember(page, host.origin)).toBe(scenario.peerId);
    console.log(
      "A second cold launch kept the peer and denied the owner's private thread.",
    );
    await link.open("http://127.0.0.1:1/#/thread/other");
    await expect(input).toHaveValue("http://127.0.0.1:1");
    await input.fill(scenario.origin);
    await button(page, "Continue").tap();
    await expect(page.getByLabel("Email", { exact: true })).toBeEmpty();
    expect(new URL(page.url()).hash).toBe("");
    await button(page, "Use a different server").tap();
    await page.getByText(scenario.email, { exact: true }).tap();
    await expect(menu).toBeVisible();
    expect(await activeMember(page, host.origin)).toBe(scenario.memberId);

    const inviteEmail = "handoff@example.test";
    const invitation = await scenario.owner("invitation.create", {
      email: inviteEmail,
    });
    const reset = await scenario.owner("auth.createPasswordReset", {
      memberId: scenario.peerId,
    });
    await link.open(invitation.link);
    await expect(
      page.getByRole("heading", { name: "Join Northwind" }),
    ).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
      inviteEmail,
    );
    await link.open(reset.link);
    await expect(
      page.getByRole("heading", { name: "Reset password" }),
    ).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
      scenario.peerEmail,
    );
    await page.getByLabel("New password", { exact: true }).fill(randomUUID());
    await button(page, "Reset password").tap();
    await expect(
      page.getByText("Password updated. Sign in with your new password."),
    ).toBeVisible();
    expect(link.prompts.every((origin) => origin === scenario.origin)).toBe(
      true,
    );
    console.log(
      "Active and most recent account, edited suggestion, invite and password reset stayed isolated.",
    );
  } finally {
    await host.close();
  }
});

test("a project link opens the built-in editor and a conflict blocks an incoming work link", async ({
  page,
  scenario,
  projectFlow,
}) => {
  page.setDefaultTimeout(12000);
  const link = await handoff(page);
  const dist = process.env.PAD_ADDRESS_CLIENT;
  const host = await tablet(page, projectFlow.repository.bare, dist);
  try {
    await connect(page, scenario);
    const asset = (
      await readdir(
        dist
          ? join(dist, "assets")
          : new URL("../dist/assets/", import.meta.url),
      )
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("Missing device commands.");
    await page.evaluate(
      async ({ asset, projectId, expectedMemberId, expectedWorkspaceId }) => {
        const api = await import(`/assets/${asset}`);
        await api.tabletCommand("local.connectFolder", {
          projectId,
          expectedMemberId,
          expectedWorkspaceId,
          method: "clone",
          grantId: "picker",
        });
      },
      {
        asset,
        projectId: scenario.projectId,
        expectedMemberId: scenario.memberId,
        expectedWorkspaceId: scenario.database,
      },
    );
    const path = "/projects/DSH/files/README.md#L1";
    await add(page);
    await page.getByLabel("Server address").fill(scenario.origin + path);
    await button(page, "Continue").tap();
    const doc = page
      .frameLocator("iframe:visible")
      .last()
      .frameLocator('iframe[title="Plugin content"]')
      .locator('.ProseMirror[contenteditable="true"]');
    await expect(doc).toContainText("Northwind", { timeout: 18000 });
    await expect.poll(() => page.url()).toBe(host.origin + path);
    const draft = "Keep the pending paragraph";
    const file = join(host.work, "Documents", "fixture", "README.md");
    await doc.locator("h1").first().tap();
    await page.keyboard.insertText(draft);
    await expect(doc).toContainText(draft);
    const newer = "# A later copy from Files\n";
    await writeFile(file, newer);
    const conflict = button(page, "Keep my changes");
    await expect(conflict).toBeVisible();
    const original = await doc.elementHandle();
    let changes = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/__ipad/choose")) changes++;
    });
    const target = `${scenario.origin}/#/thread/${scenario.threadId}`;
    const count = link.prompts.length;
    await link.open(target);
    await expect.poll(() => link.prompts.length).toBe(count + 1);
    // A subsequent empty event is consumed only when the first save attempt has settled.
    await link.open(null);
    await expect(conflict).toBeVisible();
    expect(await original.evaluate((el) => el.isConnected)).toBe(true);
    await expect(doc).toContainText(draft);
    expect(await readFile(file, "utf8")).toBe(newer);
    expect(changes).toBe(0);
    await conflict.tap();
    await expect.poll(() => readFile(file, "utf8")).toContain(draft);
    await expect(conflict).toHaveCount(0);
    await link.open(target);
    await expect(
      page.locator(`[data-conversation-thread="${scenario.threadId}"]:visible`),
    ).toBeVisible({ timeout: 16000 });
    expect(changes).toBe(1);
    expect(await readFile(file, "utf8")).toContain(draft);
    console.log(
      "File line, blocked handoff, both document versions and one explicit retry passed.",
    );
  } finally {
    await host.close();
  }
});
