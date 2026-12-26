import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { test as projectTest } from "./home-project-fixture";

async function capture(page: Page, filename: string) {
  const shots = process.env.WORK_SYSTEM_CHANNEL_DIALOG_SHOTS;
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

function sidebarChannel(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Home", exact: true })
    .locator('[data-slot="sidebar-channel-item"]')
    .filter({ hasText: name })
    .getByRole("button");
}

async function openChannel(page: Page, name: string) {
  await page.goto("/");
  await sidebarChannel(page, name).click();
  await expect(
    page.locator(".ws-top [data-slot=tab][data-state=active]"),
  ).toContainText(name);
}

test("a channel manager archives and unarchives a channel and others see it read-only (01 C-10, D-37)", async ({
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
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const session = await invoke(owner.request, account.getSession, {});
    const channel = await invoke(owner.request, c.createChannel, {
      name: "Launch",
      description: "Release day",
    });
    await invoke(peer.request, c.joinChannel, { channelId: channel.id });
    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    await openChannel(ownerPage, "Launch");
    await openChannel(peerPage, "Launch");

    // Someone who doesn't manage the channel can't archive or move it.
    await peerPage.getByRole("button", { name: "Channel actions" }).click();
    await expect(
      peerPage.getByRole("menuitem", { name: "Leave channel" }),
    ).toBeVisible();
    for (const action of [
      "Archive channel",
      "Move to folder",
      "Set as main channel",
    ]) {
      await expect(
        peerPage.getByRole("menuitem", { name: action }),
      ).toHaveCount(0);
    }
    await peerPage.getByRole("menuitem", { name: "Channel details" }).click();
    const peerDetails = peerPage.locator(
      '[data-slot="channel-details-dialog"]',
    );
    await expect(peerDetails.getByText("Release day")).toBeVisible();
    await expect(
      peerDetails.getByRole("button", { name: "Archive channel" }),
    ).toHaveCount(0);
    await peerPage.keyboard.press("Escape");

    // The manager confirms first; a failure keeps the Dialog (C-10, P-206).
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await ownerPage.getByRole("menuitem", { name: "Archive channel" }).click();
    const confirm = ownerPage.getByRole("alertdialog", {
      name: "Archive # Launch?",
    });
    await expect(confirm).toBeVisible();
    await capture(ownerPage, "10-archive-confirm");
    await failOnce(ownerPage, "channel.archive");
    await confirm.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(
      confirm.getByText("Couldn't archive this channel. Something went wrong."),
    ).toBeVisible();
    await capture(ownerPage, "11-archive-failed");
    await confirm.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(
      ownerPage.getByText("This channel is archived."),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole("button", { name: "Unarchive" }),
    ).toBeVisible();
    await capture(ownerPage, "12-archived-manager");

    // channel.updated takes it out of everyone's sidebar, and the open tab
    // turns read-only (C-10, D-37).
    await expect(sidebarChannel(peerPage, "Launch")).toHaveCount(0);
    await expect(peerPage.getByText("This channel is archived.")).toBeVisible();
    await expect(
      peerPage.getByRole("button", { name: "Unarchive" }),
    ).toHaveCount(0);
    await expect(
      peerPage.getByRole("textbox", {
        name: `Message ${session.workspace.name} > # Launch`,
        exact: true,
      }),
    ).toHaveCount(0);
    await capture(peerPage, "13-archived-reader");

    // Browse channels lists it with the Archived switch on.
    await peerPage.goto("/#/channels");
    const browse = peerPage.getByRole("dialog", { name: "Browse channels" });
    const archivedRow = browse
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "Launch" });
    await expect(browse.getByText("Couldn't load channels.")).toHaveCount(0);
    await expect(archivedRow).toHaveCount(0);
    await browse.getByRole("switch", { name: "Archived" }).click();
    await expect(archivedRow).toContainText("Archived");
    await capture(peerPage, "14-browse-archived");
    await peerPage.keyboard.press("Escape");

    await failOnce(ownerPage, "channel.unarchive");
    await ownerPage.getByRole("button", { name: "Unarchive" }).click();
    await expect(
      ownerPage.getByText(
        "Couldn't unarchive this channel. Something went wrong.",
      ),
    ).toBeVisible();
    await capture(ownerPage, "15-unarchive-failed");
    await ownerPage.getByRole("button", { name: "Unarchive" }).click();
    await expect(
      ownerPage.getByRole("textbox", {
        name: `Message ${session.workspace.name} > # Launch`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(sidebarChannel(peerPage, "Launch")).toHaveCount(1);
    expect(
      (await invoke(peer.request, c.getChannel, { channelId: channel.id }))
        .archived,
    ).toBe(false);
  } finally {
    await owner.close();
    await peer.close();
  }
});

projectTest(
  "a project owner sets the main channel and moves a channel between folders (01 C-21, C-26, C-27)",
  async ({ page, workspaceURL, project }) => {
    await page.setViewportSize({ width: 1424, height: 900 });
    let failTree = false;
    await page.route("**/api/commands/projects.files.listTree", (route) =>
      route.fulfill(
        failTree
          ? {
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "internal", message: "Something went wrong." },
              }),
            }
          : {
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                paths: ["README.md", "docs/guide.md", "docs/api/ref.md"],
                revision: "fixture",
              }),
            },
      ),
    );
    const create = async (name: string, folderPath: string) => {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/channel.create`,
        { data: { name, projectId: project.id, folderPath } },
      );
      expect(response.status()).toBe(200);
      return c.createChannel.output.parse(await response.json());
    };
    await create("문서", "docs");
    const translation = await create("번역", "docs");
    await create("보관", "old");
    const list = async () => {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/channel.list`,
        { data: {} },
      );
      return c.listChannels.output.parse(await response.json());
    };
    const docsOrder = async () => {
      const names = await page
        .getByRole("navigation", { name: "Home", exact: true })
        .locator('[data-slot="sidebar-channel-item"]')
        .allInnerTexts();
      return {
        translation: names.findIndex((text) => text.includes("번역")),
        docs: names.findIndex((text) => text.includes("문서")),
      };
    };

    await page.goto(`${workspaceURL}/`);
    await sidebarChannel(page, "번역").click();
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("번역");
    // The first channel of docs is its main channel and comes first.
    await expect
      .poll(async () => {
        const order = await docsOrder();
        return order.docs >= 0 && order.docs < order.translation;
      })
      .toBe(true);

    // Set as main channel puts it first in its folder (C-21, C-26).
    await page.getByRole("button", { name: "Channel actions" }).click();
    await page.getByRole("menuitem", { name: "Set as main channel" }).click();
    await expect
      .poll(async () => {
        const order = await docsOrder();
        return order.translation >= 0 && order.translation < order.docs;
      })
      .toBe(true);
    await expect(sidebarChannel(page, "번역")).toHaveAccessibleDescription(
      "Main channel",
    );
    await expect(sidebarChannel(page, "번역")).not.toContainText("Main");
    await expect(sidebarChannel(page, "문서")).toHaveAccessibleDescription("");
    await capture(page, "20-set-main");
    await page.getByRole("button", { name: "Channel actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Set as main channel" }),
    ).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Channel details" }).click();
    const details = page.locator('[data-slot="channel-details-dialog"]');
    await expect(details.getByText("Main channel")).toBeVisible();

    // Move to folder from the Details Dialog; an empty folder makes it main.
    await details.getByRole("button", { name: "Move to folder" }).click();
    const move = page.locator('[data-slot="move-channel-dialog"]');
    await expect(
      move.getByText("Choose a folder in Project flow for # 번역."),
    ).toBeVisible();
    const folder = move.getByRole("combobox", { name: "Folder" });
    await expect(folder).toHaveValue("docs");
    await expect(
      move.getByRole("button", { name: "Move", exact: true }),
    ).toBeDisabled();
    await folder.click();
    await page.getByRole("option", { name: "docs/api" }).click();
    await expect(
      move.getByText("This will be the main channel of docs/api."),
    ).toBeVisible();
    await capture(page, "21-move");
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(move).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await list()).find((row) => row.id === translation.id)?.folderPath,
      )
      .toBe("docs/api");

    // When the folders don't load the path is typed, and a path outside the
    // repository is refused.
    failTree = true;
    await page.reload();
    await page.getByRole("button", { name: "Channel actions" }).click();
    await page.getByRole("menuitem", { name: "Move to folder" }).click();
    await expect(
      move.getByText("Couldn't load folders. Type the folder path."),
    ).toBeVisible();
    await move.getByRole("textbox", { name: "Folder" }).fill("../out");
    await move.getByRole("button", { name: "Move", exact: true }).click();
    await expect(move.getByText("Enter a valid folder path.")).toBeVisible();
    await capture(page, "22-move-invalid");
    await page.keyboard.press("Escape");
    await expect(move).toHaveCount(0);

    // A folder that left the default branch still works and says so (C-27).
    failTree = false;
    await page.goto(`${workspaceURL}/`);
    await sidebarChannel(page, "보관").click();
    await page.getByRole("button", { name: "Channel actions" }).click();
    await page.getByRole("menuitem", { name: "Channel details" }).click();
    await expect(details.getByText(/This folder isn't in /)).toBeVisible();
    await capture(page, "23-folder-missing");
  },
);
