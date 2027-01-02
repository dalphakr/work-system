import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

async function invitePerson(
  owner: APIRequestContext,
  person: APIRequestContext,
  email: string,
  name: string,
) {
  const invite = await invoke(owner, account.createInvite, { email });
  if (!invite.link) throw new Error("Expected an invitation link.");
  return invoke(person, account.acceptInvite, {
    token: new URL(invite.link).pathname.split("/").pop(),
    name,
    password: randomUUID(),
  });
}

function failOnce(page: Page, command: string) {
  return page.route(
    `**/api/commands/${command}`,
    (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "internal", message: "Something went wrong." },
        }),
      }),
    { times: 1 },
  );
}

test("channel details save the name and description and members add people (01 C-08, C-09)", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const jay = await browser.newContext({ baseURL: workspaceURL });
  const kim = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const session = await invoke(owner.request, account.getSession, {});
    await invitePerson(
      owner.request,
      jay.request,
      "jay@example.test",
      "Jay Lee",
    );
    const kimIdentity = await invitePerson(
      owner.request,
      kim.request,
      "kim@example.test",
      "Kim Park",
    );
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Releases",
      description: "Ship notes",
    });
    await invoke(owner.request, c.createChannel, { name: "Roadmap" });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });

    const shots = process.env.WORK_SYSTEM_CHANNEL_DIALOG_SHOTS;
    const capture = async (page: Page, filename: string) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: join(shots, `${filename}-${width}.png`),
          animations: "disabled",
        });
      }
      await page.setViewportSize({ width: 1424, height: 900 });
    };
    const openChannel = async (page: Page, name: string) => {
      await page.goto("/");
      await page
        .getByRole("navigation", { name: "Home", exact: true })
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: name })
        .click();
    };
    // 01 C-09: a new name shows at once in the sidebar, the tab, the tab
    // header and the composer.
    const showsName = async (page: Page, name: string) => {
      await expect(
        page
          .getByRole("navigation", { name: "Home", exact: true })
          .locator('[data-slot="sidebar-channel-item"]')
          .filter({ hasText: name }),
      ).toHaveCount(1);
      await expect(
        page.locator(".ws-top [data-slot=tab][data-state=active]"),
      ).toContainText(name);
      await expect(
        page
          .getByRole("navigation", { name: "Breadcrumb" })
          .getByRole("button", { name, exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("textbox", {
          name: `Message ${session.workspace.name} > # ${name}`,
          exact: true,
        }),
      ).toBeVisible();
    };

    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    await openChannel(ownerPage, "Releases");
    await openChannel(peerPage, "Releases");
    await showsName(peerPage, "Releases");

    // A channel manager edits the name and description (C-09).
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await ownerPage.getByRole("menuitem", { name: "Channel details" }).click();
    const details = ownerPage.locator('[data-slot="channel-details-dialog"]');
    const name = details.getByRole("textbox", { name: "Name" });
    await expect(details).toBeVisible();
    await capture(ownerPage, "01-details-manager");
    await expect(name).toHaveValue("Releases");
    await expect(
      details.getByRole("textbox", { name: "Description" }),
    ).toHaveValue("Ship notes");
    // C-05: a name another channel uses.
    await name.fill("Roadmap");
    await details.getByRole("button", { name: "Save" }).click();
    await expect(
      details.getByText("A channel with this name already exists."),
    ).toBeVisible();
    await capture(ownerPage, "02-details-name-taken");
    // C-05: "#" can't be part of a name, so typing it adds nothing.
    await name.fill("");
    await name.pressSequentially("Release# notes");
    await expect(name).toHaveValue("Release notes");
    await expect(
      details.getByText("A channel with this name already exists."),
    ).toHaveCount(0);
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByRole("heading", { level: 2 })).toHaveText(
      "# Release notes",
    );
    // The open Dialog hides the owner's page from the accessibility tree, so
    // the owner's page is checked once it closes.
    await showsName(peerPage, "Release notes");

    // Any other failure keeps the edit and says so.
    await failOnce(ownerPage, "channel.update");
    await details
      .getByRole("textbox", { name: "Description" })
      .fill("Notes for each release");
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByText("Couldn't save changes.")).toBeVisible();
    await capture(ownerPage, "03-details-save-failed");
    await details.getByRole("button", { name: "Save" }).click();
    await expect(details.getByText("Couldn't save changes.")).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await invoke(owner.request, c.getChannel, { channelId: channel.id }))
            .description,
      )
      .toBe("Notes for each release");
    await ownerPage.keyboard.press("Escape");
    await showsName(ownerPage, "Release notes");

    // Someone who doesn't manage the channel reads the details.
    await peerPage.getByRole("button", { name: "Channel actions" }).click();
    await peerPage.getByRole("menuitem", { name: "Channel details" }).click();
    const peerDetails = peerPage.locator(
      '[data-slot="channel-details-dialog"]',
    );
    await expect(peerDetails.getByText("Notes for each release")).toBeVisible();
    await expect(peerDetails.getByRole("textbox")).toHaveCount(0);
    await capture(peerPage, "04-details-reader");
    await peerPage.keyboard.press("Escape");

    // 01 참여자 Dialog: a failed load offers Try again.
    await failOnce(peerPage, "channel.listMembers");
    await peerPage.getByRole("button", { name: "2 members" }).click();
    const peerMembers = peerPage.locator('[data-slot="members-dialog"]');
    await expect(peerMembers.getByText("Couldn't load members.")).toBeVisible();
    await capture(peerPage, "05-members-load-failed");
    await peerMembers.getByRole("button", { name: "Try again" }).click();
    await expect(
      peerMembers.locator('[data-slot="members-list"]'),
    ).toContainText("Owner");
    await peerPage.keyboard.press("Escape");

    // Count, search and Add people (C-08).
    await ownerPage.getByRole("button", { name: "2 members" }).click();
    const members = ownerPage.locator('[data-slot="members-dialog"]');
    const list = members.locator('[data-slot="members-list"]');
    await expect(members.getByRole("heading")).toHaveText("Members 2");
    await expect(list).toContainText("Invited Member");
    await members
      .getByRole("textbox", { name: "Search members" })
      .fill("invited");
    await expect(list).not.toContainText("Owner");
    await expect(list).toContainText("Invited Member");
    await members.getByRole("textbox", { name: "Search members" }).fill("");
    await capture(ownerPage, "06-members");

    await members.getByText("Add people", { exact: true }).click();
    await ownerPage.getByRole("option", { name: /Jay Lee/ }).click();
    await expect(members.getByRole("heading")).toHaveText("Members 3");
    await expect(list).toContainText("Jay Lee");

    // The server turns away someone deactivated after the list was shown and
    // names them in details.memberIds.
    await ownerPage.route(
      "**/api/commands/channel.addMembers",
      async (route) => {
        await invoke(owner.request, settingsCommands.deactivate, {
          memberId: kimIdentity.member.id,
        });
        await route.continue();
      },
      { times: 1 },
    );
    // Picking a person closes the list of people.
    await expect(ownerPage.getByRole("option")).toHaveCount(0);
    await members.getByText("Add people", { exact: true }).click();
    await ownerPage.getByRole("option", { name: /Kim Park/ }).click();
    await expect(ownerPage.getByRole("option")).toHaveCount(0);
    await expect(members.getByRole("heading")).toHaveText("Members 3");
    await members.getByText("Add people", { exact: true }).click();
    await expect(
      ownerPage.getByRole("option", { name: /Kim Park/ }),
    ).toContainText("Can't join this channel");
    await expect(
      ownerPage.getByRole("option", { name: /Kim Park/ }),
    ).toBeDisabled();
    await capture(ownerPage, "07-members-refused");
    await ownerPage.keyboard.press("Escape");
    await ownerPage.keyboard.press("Escape");
    await expect(
      ownerPage.getByRole("button", { name: "3 members" }),
    ).toBeVisible();
  } finally {
    await Promise.all([owner.close(), peer.close(), jay.close(), kim.close()]);
  }
});
