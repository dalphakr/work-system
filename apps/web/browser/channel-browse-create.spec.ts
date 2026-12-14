import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { test as projectTest } from "./home-project-fixture";
import { clickClock, expectVisibleAt, gate } from "./loading-feedback";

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

function failure(message = "Something went wrong.") {
  return {
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ error: { code: "internal", message } }),
  };
}

test("Browse channels finds, joins and opens a channel and Create a channel keeps the input (01 C-05, C-06, C-12)", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({
    baseURL: workspaceURL,
    viewport: { width: 1424, height: 900 },
  });
  const joinBlocked = gate();
  const joinAllowed = gate();
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    await invoke(owner.request, c.createChannel, {
      name: "Roadmap",
      description: "Plans",
    });
    const page = await peer.newPage();

    // The Dialog's own list fails until the test lets it load; the sidebar's list still loads.
    let failBrowse = true;
    await page.route("**/api/commands/channel.list", (route) => {
      if (failBrowse && route.request().postData()?.includes("archived")) {
        return route.fulfill(failure());
      }
      return route.continue();
    });
    await page.goto("/#/channels");
    const browse = page.getByRole("dialog", { name: "Browse channels" });
    await expect(browse.getByText("Couldn't load channels.")).toBeVisible();
    await capture(page, "00-browse-error");
    const tryAgain = browse.getByRole("button", { name: "Try again" });
    const retried = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/commands/channel.list") &&
        (request.postData() ?? "").includes("archived"),
    );
    await tryAgain.click();
    await retried;
    await expect(browse.getByText("Couldn't load channels.")).toBeVisible();

    // A realtime refresh can load the list before Try again is clicked.
    failBrowse = false;
    await expect(async () => {
      if (await tryAgain.isVisible()) await tryAgain.click({ timeout: 1000 });
      await expect(
        browse.getByRole("region", { name: "Workspace" }).getByText("Roadmap"),
      ).toBeVisible({ timeout: 1000 });
    }).toPass();

    const roadmap = browse
      .locator('[data-slot="browse-channel"]')
      .filter({ hasText: "Roadmap" });
    await expect(
      browse.getByRole("region", { name: "Workspace" }).getByText("Roadmap"),
    ).toBeVisible();
    await expect(roadmap).toContainText("Plans");
    await expect(roadmap).toContainText("1members");
    await capture(page, "01-browse");

    const search = browse.getByRole("textbox", { name: "Search channels" });
    await search.fill("zzz");
    await expect(browse.getByText('No channels match "zzz"')).toBeVisible();
    await capture(page, "02-browse-empty");
    await search.fill("road");
    await expect(roadmap).toBeVisible();

    // Join keeps the Dialog open and turns the row to Joined (C-06, C-12).
    let joins = 0;
    await page.route(`**/api/commands/${c.joinChannel.name}`, async (route) => {
      if (++joins === 1) {
        await joinBlocked.wait;
        await route.fulfill(failure("QA join failed."));
      } else {
        await joinAllowed.wait;
        await route.continue();
      }
    });
    const joinButton = roadmap.getByRole("button", {
      name: "Join",
      exact: true,
    });
    const progress = roadmap.getByRole("button", { name: "Joining channel…" });
    await clickClock(joinButton);
    const first = await expectVisibleAt(progress);
    await expect(progress).toBeDisabled();
    await expect(roadmap.getByText("Joined", { exact: true })).toHaveCount(0);
    joinBlocked.release();
    const failed = await expectVisibleAt(
      browse.getByText("QA join failed.", { exact: false }),
    );
    await clickClock(joinButton);
    const retryFirst = await expectVisibleAt(progress);
    await capture(page, "02-browse-joining");
    joinAllowed.release();
    const complete = await expectVisibleAt(
      roadmap.getByText("Joined", { exact: true }),
    );
    expect(joins).toBe(2);
    console.log(
      JSON.stringify({
        flow: "browse-channel-join",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
    await expect(roadmap).toContainText("2members");
    await expect(browse).toBeVisible();

    // A row click closes the Dialog and opens the channel.
    await roadmap.getByRole("button", { name: "Roadmap", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Roadmap");
    await expect(
      page
        .getByRole("navigation", { name: "Home", exact: true })
        .locator('[data-slot="sidebar-channel-item"]')
        .filter({ hasText: "Roadmap" }),
    ).toHaveCount(1);

    await page.goto("/#/create-channel");
    const create = page.getByRole("dialog", { name: "Create a channel" });
    const submit = create.getByRole("button", { name: "Create channel" });
    const name = create.getByRole("textbox", { name: "Name" });
    await expect(submit).toBeDisabled();
    await name.fill("Road#map");
    await expect(name).toHaveValue("Roadmap");
    await submit.click();
    await expect(
      create.getByText("A channel with this name already exists."),
    ).toBeVisible();
    await capture(page, "03-create-name-taken");

    await page.route(
      "**/api/commands/channel.create",
      (route) => route.fulfill(failure()),
      { times: 1 },
    );
    await name.fill("Launch");
    await create
      .getByRole("textbox", { name: "Description" })
      .fill("Release day");
    await name.press("Meta+Enter");
    await expect(submit).toBeEnabled();
    await expect(name).toHaveValue("Launch");
    await expect(create).toBeVisible();

    await submit.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("Launch");
    const channels = await invoke(peer.request, c.listChannels, {});
    expect(channels.find((row) => row.name === "Launch")?.description).toBe(
      "Release day",
    );
  } finally {
    joinBlocked.release();
    joinAllowed.release();
    await owner.close();
    await peer.close();
  }
});

projectTest(
  "Create a channel picks a project folder and names its main channel (01 C-20, C-21)",
  async ({ page, workspaceURL, project }) => {
    await page.setViewportSize({ width: 1424, height: 900 });
    let failTree = true;
    // The fixture repository has files at the top level only, so the default
    // branch listing adds folders (06 projects.files.listTree).
    await page.route("**/api/commands/projects.files.listTree", (route) =>
      route.fulfill(
        failTree
          ? failure()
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
    const create = page.getByRole("dialog", { name: "Create a channel" });

    // When the folders don't load, the path is typed.
    await page.goto(`${workspaceURL}/#/create-channel/${project.id}`);
    await expect(
      create.getByText("Couldn't load folders. Type the folder path."),
    ).toBeVisible();
    await expect(
      create.getByRole("combobox", { name: "Location" }),
    ).toContainText("Project flow");
    await create.getByRole("textbox", { name: "Folder" }).fill("/docs/api/");
    await create.getByRole("textbox", { name: "Name" }).fill("API");
    await create.getByRole("button", { name: "Create channel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    failTree = false;
    await page.goto(`${workspaceURL}/#/create-channel/${project.id}`);
    const folder = create.getByRole("combobox", { name: "Folder" });
    await expect(folder).toHaveValue("/");
    await folder.click();
    await expect(page.getByRole("option", { name: "docs/api" })).toBeVisible();
    await page.getByRole("option", { name: "docs", exact: true }).click();
    await expect(
      create.getByText("This will be the main channel of docs."),
    ).toBeVisible();
    await capture(page, "04-create-project-folder");
    await create.getByRole("textbox", { name: "Name" }).fill("문서");
    await create.getByRole("button", { name: "Create channel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.locator(".ws-top [data-slot=tab][data-state=active]"),
    ).toContainText("문서");

    // docs has a channel now, so the next one isn't its main channel. The
    // folder label's Create channel in docs opens with docs picked.
    await page.goto(
      `${workspaceURL}/#/create-channel/${encodeURIComponent(`${project.id}/docs`)}`,
    );
    await expect(folder).toHaveValue("docs");
    await expect(
      create.getByText("This will be the main channel of docs."),
    ).toHaveCount(0);

    const response = await page.request.post(
      `${workspaceURL}/api/commands/channel.list`,
      { data: {} },
    );
    const rows = c.listChannels.output.parse(await response.json());
    expect(
      rows
        .filter((row) => row.projectId === project.id)
        .map((row) => [row.name, row.folderPath]),
    ).toEqual(
      expect.arrayContaining([
        ["문서", "docs"],
        ["API", "docs/api"],
      ]),
    );

    await page.goto(`${workspaceURL}/#/channels`);
    const group = page
      .getByRole("dialog", { name: "Browse channels" })
      .getByRole("region", { name: "Project flow" });
    await expect(
      group.locator('[data-slot="browse-channel"]').filter({ hasText: "문서" }),
    ).toContainText("docs");
    await capture(page, "05-browse-project");
  },
);
