import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { settingsCommands } from "@work-system/protocol/account-settings";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { dataChannelCommands } from "@work-system/protocol/data-channels";
import {
  issueCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { git } from "../../local/src/projects";

import { setupProjectPair } from "./project-pair";
import { fixtureDatabase } from "./rdb-fixture";

function homeNav(page: Page) {
  return page.getByRole("navigation", { name: "Home", exact: true });
}

function projectGroup(page: Page, name: string) {
  return homeNav(page)
    .locator('[data-slot="sidebar-items"]')
    .filter({ has: page.getByText(name, { exact: true }) });
}

function sidebarChannel(page: Page, name: string) {
  return homeNav(page)
    .locator('[data-slot="sidebar-channel-item"]')
    .filter({ hasText: name })
    .getByRole("button");
}

async function expectMainChannel(page: Page, name: string) {
  const channel = sidebarChannel(page, name);
  await expect(channel).toHaveAccessibleDescription("Main channel");
  await expect(channel).not.toContainText("Main");
}

async function docsOrder(page: Page) {
  const names = await projectGroup(page, "Project A")
    .locator('[data-slot="sidebar-channel-item"]')
    .allInnerTexts();
  return {
    translation: names.findIndex((text) => text.includes("번역")),
    docs: names.findIndex((text) => text.includes("문서")),
  };
}

async function openSidebarChannel(page: Page, name: string) {
  await sidebarChannel(page, name).click();
  await expect(
    page.locator(".ws-top [data-slot=tab][data-state=active]"),
  ).toContainText(name);
}

test("project folder channels follow main-channel rotation, workspace admin limits, and project archive recovery (01 C-09, C-10, C-20~C-26, D-22, 완료 조건 8)", async ({
  browser,
  workspaceURL,
  modelProvider,
  projectFlow: { github, repository },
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
    await mkdir(join(repository.worktree, "docs"));
    await writeFile(join(repository.worktree, "docs", "guide.md"), "# Guide\n");
    await git(repository.worktree, "add", "docs/guide.md");
    await git(repository.worktree, "commit", "-m", "Add project docs");
    await git(repository.worktree, "push", repository.bare, "main");
    const { peerSession, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    const workspaceRoom = await invoke(owner.request, c.createChannel, {
      name: "Workspace ops",
      description: "Workspace admin test",
    });
    await invoke(peer.request, c.joinChannel, { channelId: workspaceRoom.id });

    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    await ownerPage.goto("/");
    await peerPage.goto("/");

    // 8.1: A sees Issues and general; B hasn't joined general so B sees Issues and Browse channels.
    const ownerProject = projectGroup(ownerPage, "Project A");
    const peerProject = projectGroup(peerPage, "Project A");
    await expect(
      ownerProject.getByRole("button", { name: "Issues", exact: true }),
    ).toBeVisible();
    const general = ownerProject.getByRole("button", {
      name: "general",
      exact: true,
    });
    await expect(general).toBeVisible();
    await expect(general).toHaveText("general");
    await expect(general).toHaveAccessibleDescription("Main channel");
    await expect(
      peerProject.getByRole("button", { name: "Issues", exact: true }),
    ).toBeVisible();
    await expect(
      peerProject.getByRole("button", { name: "Browse channels", exact: true }),
    ).toBeVisible();
    await expect(
      peerProject
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: "general" }),
    ).toHaveCount(0);

    // Both menus expose project settings. Only a non-owner can leave.
    for (const page of [ownerPage, peerPage]) {
      const group = projectGroup(page, "Project A");
      const label = group.getByText("Project A", { exact: true });
      await label.hover();
      const more = group.getByRole("button", {
        name: "More actions for Project A",
      });
      await more.click();
      await expect(
        page.getByRole("menuitem", { name: "Project settings" }),
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: "Leave project" }),
      ).toHaveCount(page === peerPage ? 1 : 0);
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();
    }

    // B joins Project A's general from its project menu.
    await peerProject
      .getByText("Project A", { exact: true })
      .click({ button: "right" });
    await expect(
      peerPage.getByRole("menuitem", { name: "Project settings" }),
    ).toBeVisible();
    await peerPage
      .getByRole("menuitem", { name: "Browse channels", exact: true })
      .click();
    const peerBrowse = peerPage.getByRole("dialog", {
      name: "Browse channels",
    });
    const projectBrowseGroup = peerBrowse.getByRole("region", {
      name: "Project A",
    });
    const generalRow = projectBrowseGroup
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "general" });
    await generalRow.getByRole("button", { name: "Join", exact: true }).click();
    await expect(generalRow.getByText("Joined", { exact: true })).toBeVisible();
    await peerPage.keyboard.press("Escape");
    await expect(peerBrowse).toHaveCount(0);
    await expect(
      peerProject
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: "general" }),
    ).toBeVisible();

    // 8.2: A creates # 문서 under docs; it becomes docs's main channel and shows in both sidebars.
    await ownerPage.goto(`/#/create-channel/${project.id}`);
    const createDialog = ownerPage.getByRole("dialog", {
      name: "Create a channel",
    });
    const folderPicker = createDialog.getByRole("combobox", { name: "Folder" });
    await expect(folderPicker).toHaveValue("/");
    await folderPicker.click();
    await ownerPage.getByRole("option", { name: "docs", exact: true }).click();
    await expect(
      createDialog.getByText("This will be the main channel of docs."),
    ).toBeVisible();
    await createDialog.getByRole("textbox", { name: "Name" }).fill("문서");
    await createDialog.getByRole("button", { name: "Create channel" }).click();
    await expect(createDialog).toHaveCount(0);
    await expect(
      ownerPage.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("문서");
    await expect(ownerProject.getByText("docs", { exact: true })).toBeVisible();
    await expectMainChannel(ownerPage, "문서");

    // B joins # 문서 via Browse channels and gets the same main channel in docs.
    await peerPage.goto("/#/channels");
    await expect(peerBrowse).toBeVisible();
    const docsBrowseRow = peerBrowse
      .getByRole("region", { name: "Project A" })
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "문서" });
    await expect(docsBrowseRow).toContainText("docs");
    await docsBrowseRow
      .getByRole("button", { name: "Join", exact: true })
      .click();
    await expect(
      docsBrowseRow.getByText("Joined", { exact: true }),
    ).toBeVisible();
    await docsBrowseRow
      .getByRole("button", { name: "문서", exact: true })
      .click();
    await expect(peerBrowse).toHaveCount(0);
    await expect(peerProject.getByText("docs", { exact: true })).toBeVisible();
    await expectMainChannel(peerPage, "문서");

    // B posts in # 문서; server records the sub-channel event in general without raising unread count (C-23, C-25).
    const peerComposer = peerPage.locator(
      '[data-slot="composer"] [role="textbox"]',
    );
    await expect(peerComposer).toBeVisible();
    await peerComposer.click();
    await peerComposer.fill("API 문서 구조");
    await peerComposer.press("Enter");
    await expect(ownerPage.getByText("API 문서 구조").first()).toBeVisible();
    await expect
      .poll(async () => {
        const timeline = await invoke(owner.request, c.listThreads, {
          channelId: project.channelId,
          subChannels: "events",
        });
        return timeline.events?.some(
          (event) =>
            event.kind === "thread_posted" &&
            event.sourceChannelName === "문서" &&
            event.firstLine === "API 문서 구조",
        );
      })
      .toBe(true);
    expect(
      (
        await invoke(owner.request, c.getChannel, {
          channelId: project.channelId,
        })
      ).unreadCount,
    ).toBe(0);

    // 8.7: A creates # 번역 under docs and sets it as main channel; both sidebars move it to the top.
    await ownerPage.goto(
      `/#/create-channel/${encodeURIComponent(`${project.id}/docs`)}`,
    );
    await expect(folderPicker).toHaveValue("docs");
    await expect(
      createDialog.getByText("This will be the main channel of docs."),
    ).toHaveCount(0);
    await createDialog.getByRole("textbox", { name: "Name" }).fill("번역");
    await createDialog.getByRole("button", { name: "Create channel" }).click();
    await expect(createDialog).toHaveCount(0);
    const allChannels = await invoke(owner.request, c.listChannels, {});
    const docsChannel = allChannels.find(
      (row) => row.projectId === project.id && row.name === "문서",
    );
    const translationChannel = allChannels.find(
      (row) => row.projectId === project.id && row.name === "번역",
    );
    if (!docsChannel || !translationChannel)
      throw new Error("Expected docs channels to exist.");
    await invoke(peer.request, c.joinChannel, {
      channelId: translationChannel.id,
    });
    await expect(sidebarChannel(peerPage, "번역")).toBeVisible();

    await expect
      .poll(async () => {
        const order = await docsOrder(ownerPage);
        return order.docs >= 0 && order.docs < order.translation;
      })
      .toBe(true);
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await ownerPage
      .getByRole("menuitem", { name: "Set as main channel" })
      .click();
    for (const page of [ownerPage, peerPage]) {
      await expect
        .poll(async () => {
          const order = await docsOrder(page);
          return order.translation >= 0 && order.translation < order.docs;
        })
        .toBe(true);
      await expectMainChannel(page, "번역");
      await expect(sidebarChannel(page, "문서")).toHaveAccessibleDescription(
        "",
      );
    }

    // Earlier sub-channel event in general stays recorded after main changes (C-23, C-26).
    const eventsAfterMain = await invoke(owner.request, c.listThreads, {
      channelId: project.channelId,
      subChannels: "events",
    });
    expect(
      eventsAfterMain.events?.some(
        (event) =>
          event.sourceChannelName === "문서" &&
          event.firstLine === "API 문서 구조",
      ),
    ).toBe(true);

    // 8.8: Promoting B to Workspace Admin grants workspace channel management,
    // NOT Project A channel management (C-09, C-10, D-22).
    await invoke(owner.request, settingsCommands.setRole, {
      memberId: peerSession.member.id,
      role: "admin",
    });
    // Reload B on # 문서 so session and channel.get reflect the new workspace role.
    const docsChannelRead = peerPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/commands/${c.getChannel.name}`) &&
        response.status() === 200,
    );
    await peerPage.goto(`/#/channel/${docsChannel.id}`);
    await docsChannelRead;
    await expect(
      peerPage.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("문서");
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
    await expect(peerDetails.getByRole("heading", { level: 2 })).toHaveText(
      "# 문서",
    );
    await expect(peerDetails.getByRole("textbox")).toHaveCount(0);
    await expect(peerDetails.getByRole("button", { name: "Save" })).toHaveCount(
      0,
    );
    for (const action of [
      "Archive channel",
      "Move to folder",
      "Set as main channel",
    ]) {
      await expect(
        peerDetails.getByRole("button", { name: action }),
      ).toHaveCount(0);
    }
    await peerPage.keyboard.press("Escape");
    await expect(peerDetails).toHaveCount(0);

    // Contrast (D-22): as Workspace Admin, B CAN edit and archive a workspace channel A created.
    await openSidebarChannel(peerPage, "Workspace ops");
    await peerPage.getByRole("button", { name: "Channel actions" }).click();
    await expect(
      peerPage.getByRole("menuitem", { name: "Archive channel" }),
    ).toBeVisible();
    await peerPage.getByRole("menuitem", { name: "Channel details" }).click();
    await expect(
      peerDetails.getByRole("textbox", { name: "Name" }),
    ).toHaveValue("Workspace ops");
    await expect(
      peerDetails.getByRole("button", { name: "Archive channel" }),
    ).toBeVisible();
    await peerPage.keyboard.press("Escape");
    await expect(peerDetails).toHaveCount(0);
    await openSidebarChannel(peerPage, "문서");

    // 8.9: Archiving # 번역 promotes # 문서; archiving # 문서 leaves docs without a main channel;
    // unarchiving # 번역 makes # 번역 main again (C-10, C-26, D-40).
    await openSidebarChannel(ownerPage, "번역");
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await ownerPage.getByRole("menuitem", { name: "Archive channel" }).click();
    const archiveTranslation = ownerPage.getByRole("alertdialog", {
      name: "Archive # 번역?",
    });
    await expect(archiveTranslation).toBeVisible();
    await archiveTranslation
      .getByRole("button", { name: "Archive", exact: true })
      .click();
    await expect(archiveTranslation).toHaveCount(0);
    await expect(sidebarChannel(ownerPage, "번역")).toHaveCount(0);
    await expect(sidebarChannel(peerPage, "번역")).toHaveCount(0);
    await expectMainChannel(ownerPage, "문서");
    await expectMainChannel(peerPage, "문서");

    // Archive # 문서 too -> docs has no active main channel.
    await openSidebarChannel(ownerPage, "문서");
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await ownerPage.getByRole("menuitem", { name: "Archive channel" }).click();
    const archiveDocs = ownerPage.getByRole("alertdialog", {
      name: "Archive # 문서?",
    });
    await expect(archiveDocs).toBeVisible();
    await archiveDocs
      .getByRole("button", { name: "Archive", exact: true })
      .click();
    await expect(archiveDocs).toHaveCount(0);
    await expect(sidebarChannel(ownerPage, "문서")).toHaveCount(0);
    await expect(sidebarChannel(peerPage, "문서")).toHaveCount(0);
    await expect(peerPage.getByText("This channel is archived.")).toBeVisible();
    expect(
      (
        await invoke(owner.request, c.getChannel, {
          channelId: translationChannel.id,
        })
      ).isMain,
    ).toBe(false);
    expect(
      (
        await invoke(owner.request, c.getChannel, {
          channelId: docsChannel.id,
        })
      ).isMain,
    ).toBe(false);

    // Unarchive # 번역 via Browse channels -> # 번역 becomes main of docs.
    await ownerPage.goto("/#/channels");
    const ownerBrowse = ownerPage.getByRole("dialog", {
      name: "Browse channels",
    });
    await ownerBrowse.getByRole("switch", { name: "Archived" }).click();
    const archivedTranslation = ownerBrowse
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "번역" });
    await expect(archivedTranslation).toContainText("Archived");
    await archivedTranslation
      .getByRole("button", { name: "번역", exact: true })
      .click();
    await expect(ownerBrowse).toHaveCount(0);
    await ownerPage.getByRole("button", { name: "Unarchive" }).click();
    await expectMainChannel(ownerPage, "번역");
    await expectMainChannel(peerPage, "번역");

    // Unarchive # 문서 while docs already has a main channel -> # 번역 stays main, # 문서 is not (C-26).
    await ownerPage.goto(`/#/channel/${docsChannel.id}`);
    await ownerPage.getByRole("button", { name: "Unarchive" }).click();
    await expect(sidebarChannel(ownerPage, "문서")).toBeVisible();
    await expect(sidebarChannel(peerPage, "문서")).toBeVisible();
    await expectMainChannel(ownerPage, "번역");
    await expect(sidebarChannel(ownerPage, "문서")).toHaveAccessibleDescription(
      "",
    );
    await expect(peerComposer).toBeVisible();

    // 8.10: Archiving Project A turns B's already-open # 문서 tab read-only in real time,
    // and restoring Project A makes it writable again (C-10).
    await invoke(owner.request, managementCommands.archive, {
      projectId: project.id,
      archived: true,
    });
    await expect(peerPage.getByText("This project is archived")).toBeVisible();
    await expect(peerComposer).toHaveCount(0);
    await expect(
      peerPage.getByRole("button", { name: "Unarchive" }),
    ).toHaveCount(0);

    // React button on the row opens the read-only thread (in split view) instead of a reaction dialog.
    const docsPostRow = peerPage.locator("[data-thread-link]").first();
    await docsPostRow.hover();
    await peerPage
      .getByRole("button", { name: "Add reaction" })
      .first()
      .click();
    const peerThreadPane = peerPage.locator("[data-conversation-thread]");
    await expect(peerThreadPane.getByText("No replies yet")).toBeVisible();
    await expect(
      peerThreadPane.getByText("This project is archived"),
    ).toBeVisible();
    await expect(peerPage.getByRole("dialog")).toHaveCount(0);

    // Restoring Project A restores both open panes' composers in real time without reload.
    await invoke(owner.request, managementCommands.archive, {
      projectId: project.id,
      archived: false,
    });
    await expect(peerPage.getByText("This project is archived")).toHaveCount(0);
    await expect(
      peerThreadPane.locator('[data-slot="composer"] [role="textbox"]'),
    ).toBeVisible();
    await expect(
      peerPage
        .locator("[data-conversation-channel]")
        .locator('[data-slot="composer"] [role="textbox"]'),
    ).toBeVisible();
    // RootPost Add reaction works again once restored.
    await peerThreadPane
      .locator('[data-slot="root-post-reactions"]')
      .getByRole("button", { name: "Add reaction" })
      .click();
    await expect(
      peerPage.getByRole("dialog", { name: "Add reaction" }),
    ).toBeVisible();
    await peerPage.keyboard.press("Escape");
  } finally {
    await owner.close();
    await peer.close();
  }
});

test("an archived project channel keeps only reading, account actions, and sharing (01 C-10, D-37)", async ({
  browser,
  workspaceURL,
  modelProvider,
  projectFlow: { github },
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
    const { project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    // Join workspace general for B so B has an active destination when sharing from the archived project.
    const workspaceChannels = await invoke(owner.request, c.listChannels, {});
    const workspaceGeneral = workspaceChannels.find(
      (row) => !row.projectId && row.name === "general",
    );
    if (!workspaceGeneral)
      throw new Error("Expected workspace general channel.");
    await invoke(peer.request, c.joinChannel, {
      channelId: workspaceGeneral.id,
    });

    const docsChannel = await invoke(owner.request, c.createChannel, {
      name: "문서",
      description: "Project docs",
      projectId: project.id,
      folderPath: "docs",
    });
    const archivedChannel = await invoke(owner.request, c.createChannel, {
      name: "이전 기록",
      description: "Archived before project",
      projectId: project.id,
      folderPath: "docs",
    });
    await invoke(peer.request, c.joinChannel, { channelId: docsChannel.id });
    await invoke(owner.request, c.archiveChannel, {
      channelId: archivedChannel.id,
    });

    // Seed posts and a reaction before archiving the project.
    const ownerPost = await invoke(owner.request, c.createThread, {
      channelId: docsChannel.id,
      body: "Owner release checklist",
      visibility: "public",
    });
    const peerPost = await invoke(peer.request, c.createThread, {
      channelId: docsChannel.id,
      body: "Peer spec notes",
      visibility: "public",
    });
    await invoke(peer.request, c.addReaction, {
      threadId: peerPost.id,
      emoji: "👍",
    });
    await invoke(peer.request, c.createThread, {
      channelId: docsChannel.id,
      body: "Peer private draft",
      visibility: "private",
    });

    // Archive Project A.
    await invoke(owner.request, managementCommands.archive, {
      projectId: project.id,
      archived: true,
    });

    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();

    // Browse channels lists archived project channels only when Archived switch is enabled (C-10).
    await ownerPage.goto("/#/channels");
    const browse = ownerPage.getByRole("dialog", { name: "Browse channels" });
    const archivedDocsRow = browse
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "문서" });
    await expect(browse.getByText("Couldn't load channels.")).toHaveCount(0);
    await expect(archivedDocsRow).toHaveCount(0);
    await browse.getByRole("switch", { name: "Archived" }).click();
    await expect(archivedDocsRow).toContainText("Archived");
    await archivedDocsRow
      .getByRole("button", { name: "문서", exact: true })
      .click();
    await expect(browse).toHaveCount(0);

    // 1. Composer & channel-level controls for Project Owner A:
    // read-only notice, no composer, no Unarchive, no management actions, Leave + Notification level remain.
    await expect(ownerPage.getByText("This project is archived")).toBeVisible();
    await expect(
      ownerPage.locator('[data-slot="composer"] [role="textbox"]'),
    ).toHaveCount(0);
    await expect(
      ownerPage.getByRole("button", { name: "Unarchive" }),
    ).toHaveCount(0);
    await ownerPage.getByRole("button", { name: "Channel actions" }).click();
    await expect(
      ownerPage.getByRole("menuitem", { name: "Channel details" }),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole("menuitem", { name: "Leave channel" }),
    ).toBeVisible();
    for (const action of [
      "Move to folder",
      "Set as main channel",
      "Archive channel",
    ]) {
      await expect(
        ownerPage.getByRole("menuitem", { name: action }),
      ).toHaveCount(0);
    }
    await ownerPage.getByRole("menuitem", { name: "Channel details" }).click();
    const ownerDetails = ownerPage.locator(
      '[data-slot="channel-details-dialog"]',
    );
    await expect(ownerDetails.getByText("Project docs")).toBeVisible();
    await expect(ownerDetails.getByRole("textbox")).toHaveCount(0);
    for (const action of [
      "Move to folder",
      "Set as main channel",
      "Archive channel",
    ]) {
      await expect(
        ownerDetails.getByRole("button", { name: action }),
      ).toHaveCount(0);
    }
    await expect(
      ownerDetails.getByRole("button", { name: "Leave channel" }),
    ).toBeVisible();
    await ownerPage.keyboard.press("Escape");
    await expect(ownerDetails).toHaveCount(0);

    // Members dialog does not offer Add people in an archived project (C-10).
    await ownerPage.getByRole("button", { name: "2 members" }).click();
    const membersDialog = ownerPage.locator('[data-slot="members-dialog"]');
    await expect(membersDialog).toBeVisible();
    await expect(
      membersDialog.getByText("Add people", { exact: true }),
    ).toHaveCount(0);
    await ownerPage.keyboard.press("Escape");
    await expect(membersDialog).toHaveCount(0);

    // Notification level is an account-only action and stays usable (C-10, D-37).
    const notifButton = ownerPage.getByRole("button", {
      name: /^Notifications:/,
    });
    await expect(notifButton).toBeVisible();
    await notifButton.click();
    const levelSaved = ownerPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/commands/${c.setLevel.name}`) &&
        response.status() === 200,
    );
    await ownerPage.getByRole("menuitemradio", { name: /Mute/i }).click();
    await levelSaved;

    // An individually archived channel inside an archived project still shows the project notice
    // with no Unarchive button until the project is restored (C-10).
    await ownerPage.goto(`/#/channel/${archivedChannel.id}`);
    await expect(ownerPage.getByText("This project is archived")).toBeVisible();
    await expect(ownerPage.getByText("This channel is archived.")).toHaveCount(
      0,
    );
    await expect(
      ownerPage.getByRole("button", { name: "Unarchive" }),
    ).toHaveCount(0);

    // 2. Open the archived project channel as Peer B (author of peerPost and private draft).
    await peerPage.goto(`/#/channel/${docsChannel.id}`);
    await expect(peerPage.getByText("This project is archived")).toBeVisible();
    await expect(
      peerPage.locator('[data-slot="composer"] [role="textbox"]'),
    ).toHaveCount(0);
    await expect(
      peerPage.getByRole("button", { name: "Unarchive" }),
    ).toHaveCount(0);

    // Row context menu on B's own public post:
    // write actions are absent; reading, Follow/Later, and Share remain and work (D-37).
    const peerPublicRow = peerPage
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Peer spec notes" });
    await expect(peerPublicRow).toBeVisible();
    await peerPublicRow
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(
      peerPage.getByRole("menuitem", { name: "Copy text" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "View context" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "Share" }),
    ).toBeEnabled();
    await expect(
      peerPage.getByRole("menuitem", { name: "Unfollow thread" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "Save for later" }),
    ).toBeVisible();
    for (const forbidden of [
      "Reply",
      "Add reaction",
      "Edit",
      "Delete",
      "Make public",
      "Create new issue",
    ]) {
      await expect(
        peerPage.getByRole("menuitem", { name: forbidden }),
      ).toHaveCount(0);
    }

    // Account-only actions work: Unfollow -> Follow, Save for later -> Remove from Later.
    const unfollowDone = peerPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/commands/${c.unfollow.name}`) &&
        response.status() === 200,
    );
    await peerPage.getByRole("menuitem", { name: "Unfollow thread" }).click();
    await unfollowDone;

    await peerPublicRow
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(
      peerPage.getByRole("menuitem", { name: "Follow thread" }),
    ).toBeVisible();
    const saveDone = peerPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/commands/${c.save.name}`) &&
        response.status() === 200,
    );
    await peerPage.getByRole("menuitem", { name: "Save for later" }).click();
    await saveDone;

    await peerPublicRow
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(
      peerPage.getByRole("menuitem", { name: "Remove from Later" }),
    ).toBeVisible();

    // Sharing from an archived project channel to an active channel works (D-37).
    await peerPage.getByRole("menuitem", { name: "Share" }).click();
    const shareDialog = peerPage.locator('[data-slot="share-dialog"]');
    await expect(shareDialog).toBeVisible();
    await shareDialog.getByRole("combobox", { name: "Share to" }).click();
    await peerPage.getByRole("option", { name: /general/ }).click();
    const shareDone = peerPage.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/commands/${c.shareThread.name}`) &&
        response.status() === 200,
    );
    await shareDialog
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await shareDone;
    await expect(shareDialog).toHaveCount(0);
    await expect
      .poll(async () => {
        const generalFeed = await invoke(peer.request, c.listThreads, {
          channelId: workspaceGeneral.id,
        });
        return generalFeed.threads.some(
          (row) => row.shared && row.source?.id === peerPost.id,
        );
      })
      .toBe(true);

    // Action-row Share button also stays enabled and opens Share dialog (D-37).
    await peerPublicRow.getByRole("button", { name: "Share, 1 share" }).click();
    await expect(shareDialog).toBeVisible();
    await peerPage.keyboard.press("Escape");
    await expect(shareDialog).toHaveCount(0);

    // Row context menu on B's own Private post: Make public, Edit, Delete are absent; Share stays disabled (C-10, T-45).
    const peerPrivateRow = peerPage
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Peer private draft" });
    await expect(peerPrivateRow).toBeVisible();
    await peerPrivateRow
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(
      peerPage.getByRole("menuitem", { name: "Copy text" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "Share" }),
    ).toBeDisabled();
    for (const forbidden of [
      "Reply",
      "Add reaction",
      "Edit",
      "Delete",
      "Make public",
      "Create new issue",
    ]) {
      await expect(
        peerPage.getByRole("menuitem", { name: forbidden }),
      ).toHaveCount(0);
    }
    await peerPage.keyboard.press("Escape");

    // 3. Reaction buttons on channel feed rows and thread detail root post (C-10, D-37):
    // Clicking Add reaction on an un-reacted row opens the read-only thread, never a reaction dialog.
    const ownerPublicRow = peerPage
      .locator('[data-slot="thread-row"]')
      .filter({ hasText: "Owner release checklist" });
    await ownerPublicRow.hover();
    await ownerPublicRow.getByRole("button", { name: "Add reaction" }).click();
    const peerThreadPane = peerPage.locator("[data-conversation-thread]");
    await expect(
      peerThreadPane.locator('[data-slot="root-post"]'),
    ).toContainText("Owner release checklist");
    await expect(
      peerThreadPane.getByText("This project is archived"),
    ).toBeVisible();
    await expect(peerPage.getByRole("dialog")).toHaveCount(0);

    // Verify existing reaction cannot be removed and new reaction cannot be added on thread detail.
    await peerPage.goto(`/#/channel/${docsChannel.id}`);
    await expect(peerPublicRow).toBeVisible();
    await peerPublicRow
      .getByRole("button", { name: "1 reaction", exact: true })
      .click();
    const rootPost = peerThreadPane.locator('[data-slot="root-post"]');
    await expect(rootPost).toContainText("Peer spec notes");
    await expect(
      peerThreadPane.getByText("This project is archived"),
    ).toBeVisible();
    await expect(peerPage.getByRole("dialog")).toHaveCount(0);

    const existingReaction = rootPost
      .locator('[data-slot="root-post-reactions"]')
      .getByRole("button", { name: /👍 1/ });
    await expect(existingReaction).toBeVisible();
    // 01 T-31·T-32: the viewer's own reaction shows as pressed, named You.
    await expect(existingReaction).toHaveAttribute("aria-pressed", "true");
    await existingReaction.hover();
    await expect(existingReaction).toHaveAccessibleDescription("You");
    await expect(existingReaction).toBeDisabled();
    await expect(
      rootPost.getByRole("button", { name: "Add reaction", exact: true }),
    ).toBeDisabled();
    await expect(peerPage.getByRole("dialog")).toHaveCount(0);
    await expect(existingReaction).toBeVisible();

    // Thread detail header More menu also keeps only reading, account actions, and Share.
    await peerThreadPane
      .getByRole("button", { name: "Thread actions" })
      .click();
    await expect(
      peerPage.getByRole("menuitem", { name: "Share" }),
    ).toBeEnabled();
    await expect(
      peerPage.getByRole("menuitem", { name: "Copy text" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "Follow thread" }),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("menuitem", { name: "Remove from Later" }),
    ).toBeVisible();
    for (const forbidden of [
      "Reply",
      "Add reaction",
      "Edit",
      "Delete",
      "Make public",
      "Create new issue",
    ]) {
      await expect(
        peerPage.getByRole("menuitem", { name: forbidden }),
      ).toHaveCount(0);
    }
    await peerPage.keyboard.press("Escape");

    // Confirm on the server that reactions were never altered on either post.
    const ownerPostDetail = await invoke(peer.request, c.getThread, {
      threadId: ownerPost.id,
    });
    expect(ownerPostDetail.thread.reactions).toEqual([]);
    const peerPostDetail = await invoke(peer.request, c.getThread, {
      threadId: peerPost.id,
    });
    expect(peerPostDetail.thread.reactions).toEqual([
      expect.objectContaining({ emoji: "👍", count: 1, mine: true }),
    ]);

    // Restoring Project A restores each channel's own archived state (C-10):
    // # 이전 기록 returns to channel-archived with Unarchive for its manager,
    // while # 문서 returns to writable.
    await invoke(owner.request, managementCommands.archive, {
      projectId: project.id,
      archived: false,
    });
    await expect(
      ownerPage.getByText("This channel is archived."),
    ).toBeVisible();
    await expect(
      ownerPage.getByRole("button", { name: "Unarchive" }),
    ).toBeVisible();
    await expect(
      peerPage
        .locator("[data-conversation-channel]")
        .locator('[data-slot="composer"] [role="textbox"]'),
    ).toBeVisible();
  } finally {
    await owner.close();
    await peer.close();
  }
});

test("DC-10 shares a project post once to a discovered Table and masks each revoked scope", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
  projectFlow: { github },
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    const { ownerSession, peerSession, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    const rdb = ownerSession.workspace.id;
    const address = { rdb, schema: "sales", table: "receipts" };
    await sql`create schema sales`;
    await sql`create table sales.receipts(id int primary key)`;
    const source = await invoke(owner.request, c.createThread, {
      channelId: project.channelId,
      body: "Restricted project original",
    });
    const a = await owner.newPage();
    const b = await peer.newPage();
    const picker = async (page: Page) => {
      await page.goto(`/#/channel/${project.channelId}`);
      await page
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: source.body })
        .getByRole("button", { name: /^Share,/ })
        .click();
      return page.getByRole("dialog", { name: "Share thread" });
    };
    const dialogB = await picker(b);
    await expect(
      dialogB.getByRole("option", { name: "Owner", exact: true }),
    ).toBeVisible();
    await expect(
      dialogB.getByRole("group", { name: "Data", exact: true }),
    ).toHaveCount(0);
    const dialog = await picker(a);
    await expect(
      dialog.getByRole("option", { name: "Workspace", exact: true }),
    ).toBeVisible();
    await invoke(peer.request, rdbCommands.join, { rdbId: rdb });
    await expect(
      dialogB.getByRole("option", { name: "Workspace", exact: true }),
    ).toBeVisible();
    for (const d of [dialog, dialogB]) {
      await expect(d.getByRole("option", { name: /receipts/ })).toHaveCount(0);
      await d.getByPlaceholder("Search places to share").fill("sales");
      await expect(
        d.getByRole("option", { name: "Workspace > sales", exact: true }),
      ).toBeVisible();
      await expect(
        d.getByRole("option", {
          name: "Workspace > sales > receipts",
          exact: true,
        }),
      ).toBeVisible();
    }
    expect(
      (await invoke(owner.request, dataChannelCommands.get, address)).channelId,
    ).toBeNull();
    await dialog.getByRole("option", { name: /sales > receipts/ }).click();
    await dialog
      .getByRole("textbox", { name: "Add a message" })
      .fill("Destination note");
    const sends: unknown[] = [];
    a.on("request", (req) => {
      if (req.url().endsWith("/api/commands/thread.share"))
        sends.push(req.postDataJSON());
    });
    const result = a.waitForResponse((r) =>
      r.url().endsWith("/api/commands/thread.share"),
    );
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    const response = await result;
    expect(response.status()).toBe(200);
    const shared = c.shareThread.output.parse(await response.json());
    expect(sends).toEqual([
      {
        threadId: source.id,
        shareId: shared.id,
        data_channel: address,
        body: "Destination note",
      },
    ]);
    await expect(dialog).toHaveCount(0);
    expect(
      (await invoke(owner.request, dataChannelCommands.get, address))
        .threadCount,
    ).toBe(1);
    // Make the destination private while both readers still participate.
    await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${rdb},true) on conflict(workspace_id) do update set private=true`;
    for (const page of [a, b]) {
      await page.goto(`/#/thread/${shared.id}`);
      await expect(
        page
          .locator('[data-slot="shared-thread-card"][data-status="available"]')
          .first(),
      ).toContainText(source.body);
    }
    await invoke(owner.request, managementCommands.changeMember, {
      projectId: project.id,
      userId: peerSession.member.id,
      role: null,
    });
    const locked = b.locator(
      '[data-slot="shared-thread-card"][data-status="no-access"]',
    );
    await expect(locked.first()).toBeVisible();
    await expect(
      b.getByText("Destination note", { exact: true }).first(),
    ).toBeVisible();
    await expect(b.getByText(source.body, { exact: true })).toHaveCount(0);
    const afterProjectRemoval = {
      card: await locked.first().getAttribute("data-status"),
      note: await b
        .getByText("Destination note", { exact: true })
        .first()
        .innerText(),
      originalMatches: await b.getByText(source.body, { exact: true }).count(),
    };
    await b.screenshot({ path: info.outputPath("peer-project-revoked.png") });
    await invoke(peer.request, rdbCommands.leave, { rdbId: rdb });
    await expect(locked).toHaveCount(0);
    await expect(b.getByText("Destination note", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      a
        .locator('[data-status="available"][data-slot="shared-thread-card"]')
        .first(),
    ).toContainText(source.body);
    await b.screenshot({ path: info.outputPath("peer-rdb-revoked.png") });
    const ownerCard = a
      .locator('[data-status="available"][data-slot="shared-thread-card"]')
      .first();
    const receipt = {
      sourceId: source.id,
      shareId: shared.id,
      destination: shared.channelId,
      sends,
      afterProjectRemoval,
      afterDatabaseLeave: {
        peerCardCount: await b
          .locator('[data-slot="shared-thread-card"]')
          .count(),
        peerNoteCount: await b
          .getByText("Destination note", { exact: true })
          .count(),
        ownerCard: await ownerCard.getAttribute("data-status"),
        ownerOriginal: await ownerCard.innerText(),
      },
    };
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(receipt, null, 2),
    );
  } finally {
    await sql.end();
    await Promise.all([owner.close(), peer.close()]);
  }
});

test("DC-11 creates one project Issue from a data thread and keeps its restricted original locked", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
  projectFlow: { github },
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    const { ownerSession, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    const rdb = ownerSession.workspace.id;
    await sql`create schema sales`;
    await sql`create table sales.customers(id int primary key)`;
    await invoke(peer.request, rdbCommands.join, { rdbId: rdb });
    await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${rdb},true) on conflict(workspace_id) do update set private=true`;
    const source = await invoke(peer.request, c.createThread, {
      data_channel: { rdb, schema: "sales", table: "customers" },
      body: "Restricted customer discussion",
    });
    const privatePost = await invoke(owner.request, c.createThread, {
      channelId: source.channelId,
      body: "Unpublished customer discussion",
      visibility: "private",
    });

    const a = await owner.newPage(),
      b = await peer.newPage();
    const dialog = a.getByRole("dialog", { name: "Create issue in project" });
    const menu = a.getByRole("menuitem", { name: /Create issue in project/ });
    await a.goto(`/#/thread/${source.id}`);
    await a
      .getByRole("button", { name: "Thread actions", exact: true })
      .first()
      .click();
    await menu.click();
    await dialog
      .getByRole("option", { name: "# general", exact: true })
      .click();
    await expect(
      dialog.locator('[data-slot="share-target-notice"]'),
    ).toHaveCount(0);
    await a.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await b.goto(`/#/thread/${source.id}`);
    await b
      .getByRole("button", { name: "Thread actions", exact: true })
      .first()
      .click();
    await b.getByRole("menuitem", { name: /Create issue in project/ }).click();
    const peerDialog = b.getByRole("dialog", {
      name: "Create issue in project",
    });
    await expect(
      peerDialog.getByText("No places to share", { exact: true }),
    ).toBeVisible();
    await b.keyboard.press("Escape");
    await invoke(peer.request, rdbCommands.leave, { rdbId: rdb });
    await a.goto(`/#/channel/${source.channelId}`);
    function row(body: string) {
      return a.locator('[data-slot="thread-row"]').filter({ hasText: body });
    }
    await row(privatePost.body)
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await expect(menu).toBeDisabled();
    await a.keyboard.press("Escape");
    await row(source.body)
      .locator("[data-thread-link]")
      .click({ button: "right" });
    await menu.click();
    const group = dialog.getByRole("group", { name: "Project A", exact: true });
    const destination = group.getByRole("option", {
      name: "# general",
      exact: true,
    });
    await expect(destination).toBeVisible();
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await dialog.getByPlaceholder("Search project channels").fill("unmatched");
    await expect(dialog.getByText("No matches", { exact: true })).toBeVisible();
    await dialog.getByPlaceholder("Search project channels").fill("general");
    await destination.click();
    await expect(
      dialog.locator('[data-slot="share-target-notice"]'),
    ).toContainText("Some people in # general can't view the original.");
    await a.screenshot({
      path: info.outputPath("restricted-project-channel.png"),
    });

    // Lose only the first response after the real server has committed.
    const calls: unknown[] = [];
    const committed: string[] = [];
    const releaseResponse = Promise.withResolvers<void>();
    await a.route("**/api/commands/thread.share", async (route) => {
      calls.push(route.request().postDataJSON());
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const shared = c.shareThread.output.parse(await response.json());
      committed.push(shared.id);
      if (calls.length === 1) {
        await releaseResponse.promise;
        await route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Lost response." } },
        });
      } else await route.fulfill({ response });
    });
    const create = dialog.getByRole("button", {
      name: "Create issue",
      exact: true,
    });
    await create.click();
    try {
      await expect(create).toHaveAttribute("aria-busy", "true");
    } finally {
      releaseResponse.resolve();
    }
    await expect(dialog.getByRole("alert")).toHaveText(
      "Couldn't create the issue. Lost response.",
    );
    await create.click();
    await expect(dialog).toHaveCount(0);
    const toast = a
      .locator('[data-slot="toast"]')
      .filter({ hasText: "Created PRJA-001 in # general" });
    await expect(toast).toBeVisible();
    await expect(
      row(source.body).getByRole("button", {
        name: "Share, 1 share",
        exact: true,
      }),
    ).toBeVisible();
    await toast.getByRole("button", { name: "View", exact: true }).click();
    const shareId = committed[0];
    expect(committed).toEqual([shareId, shareId]);
    const input = {
      threadId: source.id,
      shareId,
      channelId: project.channelId,
      issue: {},
      body: "",
    };
    expect(calls).toEqual([input, input]);
    const card = '[data-slot="shared-thread-card"]';
    await expect(
      a.locator(`${card}[data-status="available"]`).first(),
    ).toContainText(source.body);
    await b.goto(`/#/thread/${shareId}`);
    await expect(
      b.locator(`${card}[data-status="no-access"]`).first(),
    ).toBeVisible();
    await expect(b.getByText(source.body, { exact: true })).toHaveCount(0);
    const issue = await invoke(peer.request, issueCommands.get, {
      threadId: shareId,
    });
    expect(issue).toMatchObject({
      identifier: "PRJA-001",
      threadId: shareId,
      projectId: project.id,
      title: "Untitled issue",
      assigneeId: ownerSession.member.id,
    });
    expect(
      (await invoke(owner.request, c.listShares, { threadId: source.id })).map(
        (row) => row.id,
      ),
    ).toEqual([shareId]);
    await b.screenshot({
      path: info.outputPath("issue-with-locked-original.png"),
    });
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(
        { calls, committed, issue, ownerMemberId: ownerSession.member.id },
        null,
        2,
      ),
    );
  } finally {
    await sql.end();
    await Promise.all([owner.close(), peer.close()]);
  }
});
