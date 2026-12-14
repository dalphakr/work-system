import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { test } from "../../../tests/e2e/workspace";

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

const failure = {
  status: 500,
  contentType: "application/json",
  body: JSON.stringify({
    error: { code: "internal", message: "Fixture failure." },
  }),
};

function screen(page: Page) {
  return page.locator('[data-slot="new-tab-screen"]:visible');
}

async function openNewTab(page: Page) {
  await page
    .locator(".ws-top")
    .getByRole("button", { name: "New tab", exact: true })
    .last()
    .click();
  const input = screen(page).getByPlaceholder("Search or jump to…");
  await expect(input).toBeFocused();
  return input;
}

test("the new tab screen draws NewTabScreen with the tab icons, search, empty and error states (02 S-70)", async ({
  page,
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  await send(page.request, workspaceURL, "setup.createOwner", {
    workspaceName: "New tab",
    name: "Owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await send(page.request, workspaceURL, "workspace_model.set", {
    baseUrl: modelProvider.url,
    modelId: "integration-model",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });

  await test.step("Enter opens the highlighted channel in the same tab", async () => {
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(workspaceURL + "/#/sent");
    const input = await openNewTab(page);
    await input.fill("gen");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ws-top .ws-tab").last()).toContainText(
      "general",
    );
  });

  for (const width of [1424, 710, 784]) {
    await test.step(`width ${width}`, async () => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(workspaceURL + "/#/sent");
      const input = await openNewTab(page);
      const body = screen(page);
      // 560 wide input (max-w-140), Recent and Channels with the tab icons.
      const box = await body.locator("[cmdk-root]").boundingBox();
      expect(box?.width).toBeLessThanOrEqual(560);
      // Recent shows the tab titles: "Sent", and the channel without a "#" prefix.
      const recentGroup = body.getByRole("group", { name: "Recent" });
      await expect(recentGroup).toContainText("general");
      await expect(recentGroup).toContainText("Sent");
      await expect(recentGroup).not.toContainText("# general");
      const channel = body
        .getByRole("group", { name: "Channels" })
        .getByRole("option")
        .first();
      await expect(channel).toContainText("general");
      // The row icon comes before the title (the second svg is the hidden check).
      await expect(channel.locator("svg").first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`default-${width}.png`) });
      // From two characters: People, Projects, then Search threads.
      await input.fill("ow");
      // People arrive after the debounce and their first row is highlighted again.
      await expect(
        body
          .getByRole("group", { name: "People" })
          .getByRole("option", { name: "Owner" }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(
        body.getByRole("option", { name: 'Search threads for "ow"' }),
      ).toHaveAttribute("aria-selected", "false");
      await page.screenshot({ path: info.outputPath(`search-${width}.png`) });
      await input.fill("q");
      await expect(body.getByText('No matches for "q"')).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`no-matches-${width}.png`),
      });
    });
  }

  await test.step("a late DM response leaves a new search alone", async () => {
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(workspaceURL + "/#/sent");
    const input = await openNewTab(page);
    const dm = "**/api/commands/dm.open";
    const request = page.waitForRequest(dm);
    const release = Promise.withResolvers<void>();
    await page.route(dm, async (route) => {
      await release.promise;
      await route.continue();
    });
    try {
      await input.fill("ow");
      await screen(page)
        .getByRole("group", { name: "People" })
        .getByRole("option", { name: "Owner" })
        .click();
      await request;
      await input.fill("meeting notes");
      const done = page.waitForResponse(dm);
      const refreshed = page.waitForResponse("**/api/commands/channel.list");
      release.resolve();
      expect((await done).status()).toBe(200);
      await refreshed;
      await expect(input).toHaveValue("meeting notes");
      await screen(page)
        .getByRole("option", { name: 'Search threads for "meeting notes"' })
        .click();
      await expect(
        page.getByRole("textbox", { name: "Search query" }),
      ).toHaveValue("meeting notes");
    } finally {
      release.resolve();
      await page.unroute(dm);
    }
  });

  await test.step("Enter on a person opens the DM", async () => {
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(workspaceURL + "/#/sent");
    const input = await openNewTab(page);
    await input.fill("ow");
    await expect(
      screen(page)
        .getByRole("group", { name: "People" })
        .getByRole("option", { name: "Owner" }),
    ).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ws-top .ws-tab").last()).toContainText("Owner");
  });

  await test.step("channels error and Try again", async () => {
    await page.route("**/api/commands/channel.list", (route) =>
      route.fulfill(failure),
    );
    await page.goto(workspaceURL + "/#/sent");
    await openNewTab(page);
    const alert = screen(page).getByRole("alert");
    await expect(alert).toContainText("Couldn't load channels.");
    await page.screenshot({ path: info.outputPath("channels-error.png") });
    await page.unroute("**/api/commands/channel.list");
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(
      screen(page).getByRole("group", { name: "Channels" }),
    ).toContainText("general");
  });

  await test.step("a DM that can't open", async () => {
    await page.route("**/api/commands/dm.open", (route) =>
      route.fulfill(failure),
    );
    const input = await openNewTab(page);
    await input.fill("owner");
    await screen(page)
      .getByRole("group", { name: "People" })
      .getByRole("option", { name: "Owner" })
      .click();
    await expect(screen(page).getByRole("alert")).toHaveText(
      "Couldn't open this conversation. Fixture failure.",
    );
    await page.screenshot({ path: info.outputPath("open-error.png") });
    await page.unroute("**/api/commands/dm.open");
  });

  await test.step("floating new tab", async () => {
    await page
      .getByRole("button", { name: "New floating tab", exact: true })
      .click();
    const dialog = page.locator('[data-slot="floating-tab-window"]');
    await expect(dialog.getByPlaceholder("Search or jump to…")).toBeVisible();
    await page.screenshot({ path: info.outputPath("floating.png") });
    await page.keyboard.press("Escape");
  });

  await test.step("an invited member without joined channels", async () => {
    const invite = account.createInvite.output.parse(
      await send(page.request, workspaceURL, "invitation.create", {
        email: "member@example.test",
        role: "member",
      }),
    );
    if (!invite.link) throw new Error("Expected an invitation link");
    const device = await browser.newContext({
      viewport: { width: 784, height: 900 },
    });
    try {
      const member = await device.newPage();
      await send(member.request, workspaceURL, "invitation.accept", {
        token: new URL(invite.link).pathname.split("/").pop(),
        name: "Member",
        password: randomUUID(),
      });
      const rooms = (await send(member.request, workspaceURL, "channel.list", {
        joinedOnly: true,
      })) as { id: string; type: string }[];
      for (const room of rooms.filter((r) => r.type === "workspace"))
        await send(member.request, workspaceURL, "channel.leave", {
          channelId: room.id,
        });
      await member.goto(workspaceURL);
      await expect(
        member.getByRole("button", { name: "Expand sidebar" }),
      ).toBeVisible();
      await openNewTab(member);
      const body = screen(member);
      await expect(body.getByRole("group", { name: "Recent" })).toHaveCount(0);
      await expect(
        body.getByRole("button", { name: "Browse channels" }),
      ).toBeVisible();
      await expect(
        body.getByRole("button", { name: "Browse projects" }),
      ).toBeVisible();
      await member.screenshot({ path: info.outputPath("no-channels.png") });
      await body.getByRole("button", { name: "Browse channels" }).click();
      await expect(
        member.getByRole("dialog", { name: "Browse channels" }),
      ).toBeVisible();
    } finally {
      await device.close();
    }
  });
});
