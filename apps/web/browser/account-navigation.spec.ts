import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as conversations } from "@work-system/protocol/conversations";
import { test } from "../../../tests/e2e/workspace";
import { chooseOpenPlacement } from "./open-placement-menu";

const owner = {
  workspaceName: "Preview workspace",
  name: "Owner",
  email: "owner@example.test",
};
async function send(
  client: APIRequestContext,
  base: string,
  name: string,
  input: Record<string, unknown> = {},
): Promise<unknown> {
  const response = await client.post(`${base}/api/commands/${name}`, {
    data: input,
  });
  expect(response.status(), name).toBe(200);
  return response.json();
}
async function registerModel(
  page: Page,
  base: string,
  provider: { url: string; key: string },
) {
  await send(page.request, base, "workspace_model.set", {
    baseUrl: provider.url,
    modelId: "integration-model",
    alias: "Integration model",
    apiKey: provider.key,
  });
}
async function setMode(page: Page, mode: string) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
  const update = page.waitForResponse(
    (r) =>
      r.url().endsWith("/me.updatePreferences") &&
      r.request().method() === "POST",
  );
  await page
    .getByLabel("Open sidebar items", { exact: true })
    .selectOption(mode);
  expect((await update).status()).toBe(200);
  await expect(
    page.getByLabel("Open sidebar items", { exact: true }),
  ).toHaveValue(mode);
  await page.keyboard.press("Escape");
}
test("a restored session waits for the first model and an existing session opens a password reset link", async ({
  workspaceURL,
  page,
  browser,
  modelProvider,
}) => {
  const password = randomUUID();
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password,
  });
  await page.goto(workspaceURL);
  await expect(
    page.getByText("Add a workspace model", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText("Add a workspace model", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toHaveCount(0);
  await registerModel(page, workspaceURL, modelProvider);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Workspace menu" }),
  ).toBeVisible();
  const email = "member@example.test";
  const invite = account.createInvite.output.parse(
    await send(page.request, workspaceURL, "invitation.create", {
      email,
      role: "member",
    }),
  );
  if (!invite.link) throw new Error("Expected an invitation link");
  const device = await browser.newContext();
  try {
    const second = await device.newPage();
    const identity = account.acceptInvite.output.parse(
      await send(second.request, workspaceURL, "invitation.accept", {
        token: new URL(invite.link).pathname.split("/").pop(),
        name: "Member",
        password: randomUUID(),
      }),
    );
    const reset = settingsCommands.createReset.output.parse(
      await send(page.request, workspaceURL, "auth.createPasswordReset", {
        memberId: identity.member.id,
      }),
    );
    await second.goto(reset.link);
    await expect(
      second.getByRole("button", { name: "Reset password", exact: true }),
    ).toBeVisible();
    const next = randomUUID();
    await second.getByLabel("New password", { exact: true }).fill(next);
    await second
      .getByRole("button", { name: "Reset password", exact: true })
      .click();
    await second.getByLabel("Email", { exact: true }).fill(email);
    await second.getByLabel("Password", { exact: true }).fill(next);
    await second.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      second.getByRole("button", { name: "Workspace menu" }),
    ).toBeVisible();
    await second.reload();
    await expect(
      second.getByRole("button", { name: "Workspace menu" }),
    ).toBeVisible();
    const me = account.getSession.output.parse(
      await send(second.request, workspaceURL, "me.get"),
    );
    expect(me.member.id).toBe(identity.member.id);
  } finally {
    await device.close();
  }
});

test("sidebar preview reuses, survives reload and pins on writing or double-click", async ({
  workspaceURL,
  page,
  modelProvider,
}) => {
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password: randomUUID(),
  });
  await registerModel(page, workspaceURL, modelProvider);
  await send(page.request, workspaceURL, "channel.create", {
    name: "Planning",
  });
  await page.goto(workspaceURL);
  const nav = page.getByRole("navigation", { name: "Home", exact: true });
  const general = nav.getByRole("button", { name: "general", exact: true }),
    planning = nav.getByRole("button", { name: "Planning", exact: true });
  const tabs = page.locator(".ws-top [data-slot=tab]");
  await general.click();
  await planning.click();
  await expect(tabs).toHaveCount(1);
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(1);
  await expect(
    page.locator(".ws-pane [contenteditable=true]").first(),
  ).toBeVisible();
  await page
    .locator(".ws-pane [contenteditable=true]")
    .first()
    .fill("A draft stays with this tab");
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(0);
  await general.dblclick();
  await expect(tabs).toHaveCount(2);
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(0);
  await planning.click();
  await expect(
    page.locator(".ws-pane [contenteditable=true]").first(),
  ).toContainText("A draft stays with this tab");
});

test("sidebar mode is stored per account and command-click leaves the active frame in place", async ({
  workspaceURL,
  page,
  browser,
  modelProvider,
}) => {
  const password = randomUUID();
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password,
  });
  await registerModel(page, workspaceURL, modelProvider);
  const a = conversations.createChannel.output.parse(
    await send(page.request, workspaceURL, "channel.create", {
      name: "Planning",
    }),
  );
  await page.goto(workspaceURL);
  const nav = page.getByRole("navigation", { name: "Home", exact: true });
  const general = nav.getByRole("button", { name: "general", exact: true }),
    planning = nav.getByRole("button", { name: "Planning", exact: true }),
    tabs = page.locator(".ws-top [data-slot=tab]");
  await general.click();
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(1);
  await setMode(page, "current_tab");
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(0);
  await planning.click();
  await expect(tabs).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`${a.id}$`));
  await general.click({ modifiers: ["Meta"] });
  await expect(tabs).toHaveCount(2);
  await expect(page).toHaveURL(new RegExp(`${a.id}$`));
  await setMode(page, "tab_per_item");
  await general.click();
  await planning.click();
  await expect(tabs).toHaveCount(2);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`${a.id}$`));
  await general.click();
  await expect(tabs).toHaveCount(2);
  const otherDevice = await browser.newContext();
  try {
    const second = await otherDevice.newPage();
    await send(second.request, workspaceURL, "auth.signIn", {
      email: owner.email,
      password,
    });
    await second.goto(workspaceURL);
    await second.getByRole("button", { name: "Account menu" }).click();
    await second.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
    await expect(
      second.getByLabel("Open sidebar items", { exact: true }),
    ).toHaveValue("tab_per_item");
    await setMode(page, "preview");
    await expect(
      second.getByLabel("Open sidebar items", { exact: true }),
    ).toHaveValue("preview");
  } finally {
    await otherDevice.close();
  }
  await expect
    .poll(async () => {
      const data = await send(page.request, workspaceURL, "me.get");
      return JSON.stringify(data).includes('"sidebarOpenMode":"preview"');
    })
    .toBe(true);
});

test("a native banner click marks the real notification read and reveals its reply", async ({
  workspaceURL,
  page,
  browser,
  modelProvider,
}) => {
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password: randomUUID(),
  });
  await registerModel(page, workspaceURL, modelProvider);
  const rooms = conversations.listChannels.output.parse(
    await send(page.request, workspaceURL, "channel.list", {
      joinedOnly: true,
    }),
  );
  const general = rooms.find((r) => r.isDefault);
  if (!general) throw new Error("Expected the default channel");
  const root = conversations.createThread.output.parse(
    await send(page.request, workspaceURL, "thread.create", {
      channelId: general.id,
      body: "Banner target",
    }),
  );
  const email = "reply@example.test",
    invite = account.createInvite.output.parse(
      await send(page.request, workspaceURL, "invitation.create", {
        email,
        role: "member",
      }),
    );
  if (!invite.link) throw new Error("Missing invitation link");
  const other = await browser.newContext();
  try {
    await send(other.request, workspaceURL, "invitation.accept", {
      name: "Reply author",
      email,
      token: new URL(invite.link).pathname.split("/").pop(),
      password: randomUUID(),
    });
    await send(other.request, workspaceURL, "channel.join", {
      channelId: general.id,
    });
    await page.addInitScript(() => {
      let handler: ((id: string) => Promise<void>) | undefined;
      Object.defineProperty(window, "workSystemNotifications", {
        value: {
          start: async () => "granted",
          stop: async () => {},
          badge: async (count: number) => {
            document.body.dataset.badge = String(count);
          },
          remove: async (ids: string[]) => {
            document.body.dataset.removed = ids.join(",");
          },
          deliver: async (note: { id: string }) => {
            document.body.dataset.banner = note.id;
          },
          onActivate: (next: (id: string) => Promise<void>) => {
            handler = next;
            return () => {
              handler = undefined;
            };
          },
        },
      });
      window.addEventListener("qa:activate", () => {
        const id = document.body.dataset.banner;
        if (id) void handler?.(id);
      });
    });
    const baseline = page.waitForResponse(
      (r) =>
        r.url().endsWith("/notification.list") &&
        r.request().method() === "POST",
    );
    await page.goto(workspaceURL);
    await baseline;
    const reply = conversations.createThread.output.parse(
      await send(other.request, workspaceURL, "thread.create", {
        parentThreadId: root.id,
        body: "New reply from another member",
      }),
    );
    await expect(page.locator("body")).toHaveAttribute("data-banner", /.+/);
    const noteId = await page.locator("body").getAttribute("data-banner");
    if (!noteId) throw new Error("Missing banner ID");
    await page.evaluate(() => window.dispatchEvent(new Event("qa:activate")));
    const right = page.locator(".ws-pane").nth(1);
    await expect(
      right.getByText(root.body, { exact: true }).first(),
    ).toBeVisible();
    await expect(right.locator("[data-notification-highlight]")).toContainText(
      reply.body,
    );
    await expect
      .poll(
        async () =>
          conversations.getNotice.output.parse(
            await send(page.request, workspaceURL, "notification.get", {
              id: noteId,
            }),
          ).read,
      )
      .toBe(true);
    await expect(page.locator("body")).toHaveAttribute(
      "data-removed",
      new RegExp(noteId),
    );
    await expect(page.locator("body")).toHaveAttribute("data-badge", "0");
  } finally {
    await other.close();
  }
});

test("registered flow two screens open from Home, and new-tab search stays in its frame", async ({
  workspaceURL,
  page,
  modelProvider,
}) => {
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password: randomUUID(),
  });
  await registerModel(page, workspaceURL, modelProvider);
  await page.goto(workspaceURL);
  for (const name of ["Threads", "Sent", "Later", "Reviews"]) {
    await page
      .locator("aside")
      .getByRole("button", { name, exact: true })
      .click();
    await expect(
      page.locator(".ws-pane").getByText(name, { exact: true }).first(),
    ).toBeVisible();
    await expect(page.locator(".ws-top [data-slot=tab]")).toHaveCount(1);
  }
  // 05 NT-20: Notifications is a sidebar list that leaves the tabs alone.
  const notifications = page
    .locator("aside")
    .getByRole("button", { name: /^Notifications/ });
  await notifications.click();
  await expect(notifications).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator("aside [data-slot=notifications-menu]"),
  ).toBeVisible();
  await expect(page.locator(".ws-top [data-slot=tab]")).toHaveCount(1);
  await notifications.click();
  await expect(notifications).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.locator("aside [data-slot=notifications-menu]"),
  ).toHaveCount(0);
  await page.keyboard.press("Meta+Shift+i");
  await expect(
    page.locator("aside [data-slot=notifications-menu]"),
  ).toBeFocused();
  await page
    .locator("[data-slot=app-list]")
    .getByRole("button", { name: /^Home/ })
    .click();
  await expect(
    page.locator("aside [data-slot=notifications-menu]"),
  ).toHaveCount(0);
  await page.keyboard.press("Meta+k");
  await expect(
    page.getByPlaceholder("Search threads, channels, people, and projects"),
  ).toBeVisible();
  await page
    .locator(".ws-top")
    .getByRole("button", { name: "New tab", exact: true })
    .click();
  const newTab = page.locator('[data-slot="new-tab-screen"]:visible');
  await newTab.getByPlaceholder("Search or jump to…").fill("Owner");
  await expect(
    newTab
      .getByRole("group", { name: "People", exact: true })
      .getByRole("option", { name: "Owner", exact: true }),
  ).toBeVisible();
  await newTab
    .getByRole("option", { name: 'Search threads for "Owner"', exact: true })
    .click();
  await expect(
    page.getByPlaceholder("Search threads, channels, people, and projects"),
  ).toHaveValue("Owner");
  await expect(page.locator(".ws-top [data-slot=tab]")).toHaveCount(2);
});

test("all DM entry points use the same dialog, conversation icon and placement menus", async ({
  workspaceURL,
  page,
  browser,
  modelProvider,
}) => {
  page.setDefaultTimeout(9000);
  await send(page.request, workspaceURL, "setup.createOwner", {
    ...owner,
    password: randomUUID(),
  });
  await registerModel(page, workspaceURL, modelProvider);
  for (const name of ["Anna Kim", "Jay Lee"]) {
    const member = await browser.newContext();
    try {
      const invite = account.createInvite.output.parse(
        await send(page.request, workspaceURL, "invitation.create", {
          email: `${name.split(" ")[0]}@example.test`,
          role: "member",
        }),
      );
      if (!invite.link) throw new Error("Expected invitation");
      await send(member.request, workspaceURL, "invitation.accept", {
        token: new URL(invite.link).pathname.split("/").pop(),
        name,
        password: randomUUID(),
      });
    } finally {
      await member.close();
    }
  }
  await page.goto(workspaceURL);
  await page.getByRole("button", { name: "Workspace menu" }).waitFor();
  await page.keyboard.press("Control+Alt+n");
  const dialog = page.getByRole("dialog", { name: "New message", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".ws-top [data-slot=tab]")).toHaveCount(1);
  await dialog.getByRole("option", { name: /Anna Kim/ }).click();
  await dialog.getByRole("button", { name: "Start conversation" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".ws-top [data-dm-kind=dm]")).toBeVisible();
  await expect(
    page.locator(".ws-pane [contenteditable=true]").first(),
  ).toBeFocused();
  await page.getByRole("button", { name: "DM", exact: true }).click();
  const menu = page.getByRole("navigation", {
    name: "Direct messages",
    exact: true,
  });
  await menu
    .getByRole("button", { name: "New message", exact: true })
    .first()
    .click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await menu
    .getByText("Direct messages", { exact: true })
    .first()
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "New message ⌘N", exact: true })
    .click();
  await dialog.getByRole("option", { name: /Anna Kim/ }).click();
  await dialog.getByRole("option", { name: /Jay Lee/ }).click();
  await dialog.getByRole("button", { name: "Start conversation" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".ws-top [data-dm-kind=group-dm]")).toBeVisible();
  const anna = menu.getByRole("button", { name: "Anna Kim", exact: true });
  await anna.click();
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(1);
  await anna.dblclick();
  await expect(page.locator(".ws-top [data-preview]")).toHaveCount(0);
  const anchor = page.url();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: workspaceURL,
  });
  await anna.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy link", exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    anchor,
  );
  for (const action of ["New tab", "Split view", "Floating tab"] as const) {
    await anna.click({ button: "right" });
    await chooseOpenPlacement(page, action);
    if (action === "New tab")
      await expect(page.locator(".ws-top [data-slot=tab]")).toHaveCount(2);
    if (action === "Split view")
      await expect(page.locator(".ws-pane")).toHaveCount(2);
    if (action === "Floating tab")
      await expect(
        page.locator('[data-slot="floating-tab-dialog"]'),
      ).toBeVisible();
  }
  await page.screenshot({
    path: test.info().outputPath("dm-floating.png"),
    animations: "disabled",
  });
});

test("a second account's reply updates the bell, Home and only hidden thread frames", async ({
  workspaceURL,
  page,
  browser,
  modelProvider,
}) => {
  const shots = process.env.WORK_SYSTEM_FLOW2_SHOTS;
  if (shots) await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(7000);
  const identity = account.createOwner.output.parse(
    await send(page.request, workspaceURL, "setup.createOwner", {
      ...owner,
      password: randomUUID(),
    }),
  );
  await registerModel(page, workspaceURL, modelProvider);
  const channels = conversations.listChannels.output.parse(
      await send(page.request, workspaceURL, "channel.list", {
        joinedOnly: true,
      }),
    ),
    general = channels.find((c) => c.isDefault);
  if (!general) throw new Error("Missing default channel");
  const root = conversations.createThread.output.parse(
    await send(page.request, workspaceURL, "thread.create", {
      channelId: general.id,
      body: "Unread indicator fixture",
    }),
  );
  await send(page.request, workspaceURL, "thread.follow", {
    threadId: root.id,
  });
  const nativeOrigin = "https://this-registration.example.test";
  await page.addInitScript(
    ({ nativeOrigin, identity }) => {
      Object.defineProperty(window, "workSystemWorkspaces", {
        value: {
          origin: nativeOrigin,
          manage: async () => {},
          select: async () => {},
          remove: async () => {},
        },
      });
      window.addEventListener("work-system:workspace-unread-ready", (e) => {
        if (!(e instanceof CustomEvent)) return;
        window.dispatchEvent(
          new CustomEvent("work-system:workspace-unread", {
            detail: {
              active: e.detail,
              registrations: [
                { ...e.detail, notifications: 0 },
                {
                  origin: "https://second.example.test",
                  workspaceId: "other",
                  memberId: identity,
                  workspaceName: "Second workspace",
                  memberEmail: "owner@example.test",
                  notifications: 2,
                },
              ],
            },
          }),
        );
      });
    },
    { nativeOrigin, identity: identity.member.id },
  );
  await page.goto(workspaceURL);
  const workspace = page.getByRole("button", {
    name: "Workspace menu",
    exact: true,
  });
  const threadBadge = page
    .getByRole("navigation", { name: "Home", exact: true })
    .getByRole("button", { name: /^Threads(?:\s|$)/ })
    .locator('[data-slot="unread-badge"]');
  await expect(threadBadge).toHaveCount(0);
  await workspace.click();
  await expect(
    page.getByRole("menuitem", { name: /Second workspace/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Notifications", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Home", exact: true })
    .getByRole("button", { name: "general", exact: true })
    .click();
  const responseBlocked = Promise.withResolvers<void>();
  const releaseThread = Promise.withResolvers<void>();
  await page.route("**/api/commands/thread.get", async (route) => {
    if (route.request().postDataJSON()?.threadId === root.id) {
      responseBlocked.resolve();
      await releaseThread.promise;
    }
    await route.fallback();
  });
  const tabs = page.locator(".ws-top");
  const threadTab = tabs.getByRole("button", {
    name: "Unread indicator fixture",
    exact: true,
  });
  try {
    await page
      .locator(".ws-pane")
      .getByRole("link", { name: "Open thread details", exact: true })
      .first()
      .click();
    await expect(page.locator(".ws-pane")).toHaveCount(2);
    await responseBlocked.promise;
    await tabs.getByRole("button", { name: "New tab", exact: true }).click();
    // The feed already supplied the title. Opening another tab during the
    // detail request must not replace that title with the generic label.
    await expect(threadTab).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath("thread-title-pending.png"),
    });
  } finally {
    releaseThread.resolve();
  }
  const email = "unread@example.test";
  const invite = account.createInvite.output.parse(
    await send(page.request, workspaceURL, "invitation.create", {
      email,
      role: "member",
    }),
  );
  if (!invite.link) throw new Error("Missing invite");
  const guest = await browser.newContext();
  try {
    await send(guest.request, workspaceURL, "invitation.accept", {
      name: "Reader",
      token: new URL(invite.link).pathname.split("/").pop(),
      password: randomUUID(),
    });
    await send(guest.request, workspaceURL, "channel.join", {
      channelId: general.id,
    });
    await send(guest.request, workspaceURL, "thread.create", {
      parentThreadId: root.id,
      body: "Unread reply",
    });
    await expect(
      page.getByRole("button", { name: "Notifications, unread", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('[data-slot="app-list"] [data-slot="unread-badge"]').first(),
    ).toBeVisible();
    await expect(threadBadge).toHaveAttribute("aria-label", "1 unread");
    const right = page
      .locator(".ws-top")
      .getByRole("button", { name: /Unread indicator fixture\s*, unread/i });
    await expect(right).toBeVisible();
    const header = page.locator('[data-slot="menu-header"]');
    for (const name of ["Notifications, unread", "Search"]) {
      const button = header.getByRole("button", { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.click({ trial: true });
    }
    if (shots) {
      await mkdir(shots, { recursive: true });
      await page.screenshot({
        path: join(shots, "Unread-sidebar-tabs-app-list.png"),
        animations: "disabled",
      });
    }
    await right.click();
    await expect(
      page
        .locator(".ws-pane")
        .nth(1)
        .getByText("Unread reply", { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      page
        .locator(".ws-top")
        .getByRole("button", { name: /Unread indicator fixture\s*, unread/i }),
    ).toHaveCount(0);
    await page.keyboard.press("Shift+Escape");
    await expect(
      page.getByRole("button", { name: "Notifications", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /Settings/ }).click();
    await page
      .getByRole("button", { name: "Notifications", exact: true })
      .last()
      .click();
    const banners = page.getByRole("dialog").getByRole("group", {
      name: "Show banners for",
    });
    await expect(banners.getByRole("radio")).toHaveCount(3);
    await expect
      .poll(() =>
        banners.evaluate((group) => {
          const legend = group.querySelector("legend");
          const [first, second, third] = group.querySelectorAll(
            '[data-slot="field"]',
          );
          if (!legend || !first || !second || !third) return null;
          const list = group.querySelector('[role="radiogroup"]');
          const label = first.querySelector("label");
          const radio = first.querySelector('[role="radio"]');
          const other = second.querySelector("label");
          if (!list || !label || !radio || !other) return null;
          const start = first.getBoundingClientRect().top;
          return [
            getComputedStyle(legend).fontSize,
            getComputedStyle(legend).fontWeight,
            getComputedStyle(label).fontSize,
            getComputedStyle(label).fontWeight,
            getComputedStyle(label).backgroundColor ===
              getComputedStyle(other).backgroundColor,
            list.getBoundingClientRect().top -
              legend.getBoundingClientRect().bottom,
            second.getBoundingClientRect().top - start,
            third.getBoundingClientRect().top -
              second.getBoundingClientRect().top,
            first.getBoundingClientRect().right -
              radio.getBoundingClientRect().right,
            list.getBoundingClientRect().height,
          ];
        }),
      )
      .toEqual(["16px", "500", "14px", "400", true, 12, 49, 49, 12, 148]);
    const notifications = page
      .getByRole("dialog")
      .locator('[data-slot="notification-settings"]');
    await expect(notifications.getByRole("heading", { level: 3 })).toHaveText([
      "Channels and direct messages",
      "On this device",
    ]);
    await expect(
      notifications.getByRole("button", {
        name: "Choose for each conversation",
      }),
    ).toBeVisible();
  } finally {
    await guest.close();
  }
});
