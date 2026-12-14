import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  grantCommands,
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { previewDarkTokens } from "./dark-preview";
import { test } from "./home-project-fixture";
import { connectGithub } from "./project-pair";

async function openSettings(page: Page) {
  const home = page.getByRole("navigation", { name: "Home", exact: true });
  await home
    .getByText("Project flow", { exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Project settings", exact: true })
    .click();
}

test("GH-09 and LF-04 isolate a GitHub outage and hide the folder after access is lost", async ({
  browser,
  page,
  project,
  projectFlow: { github, repository },
  workspaceDataDir,
  workspaceURL,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    storageState: await page.context().storageState(),
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const runtime = new Runtime();
  const previousLocalData = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(
    workspaceDataDir,
    "settings-runtime",
  );
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const invitation = await invoke(
      owner.request,
      accountCommands.createInvite,
      {
        email: "settings-outage@example.test",
      },
    );
    if (!invitation.link) throw new Error("Missing invitation");
    await invoke(peer.request, accountCommands.acceptInvite, {
      token: new URL(invitation.link).pathname.split("/").at(-1),
      name: "Repository member",
      password: randomUUID(),
    });
    await connectGithub(peer.request, github, "reviewer");
    const session = await invoke(peer.request, accountCommands.getSession, {});
    await invoke(owner.request, managementCommands.addMembers, {
      projectId: project.id,
      memberIds: [session.member.id],
    });
    expect(
      await invoke(peer.request, projectCommands.get, {
        projectId: project.id,
      }),
    ).toMatchObject({ role: "member", access: "granted" });
    const cookies = await peer.cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join("; "),
    });
    const device = runtime.projects;
    if (!device) throw new Error("Missing authenticated device");
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    const memberPage = await peer.newPage();
    await memberPage.exposeFunction("fixtureChooseFolder", () =>
      device.grant(repository.worktree),
    );
    await memberPage.addInitScript((discovery) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: {
            discovery: async () => discovery,
            chooseFolder: async () => window.fixtureChooseFolder?.(),
          },
        });
    }, sidecar.discovery);
    github.setInstallationRepositoriesStatus(502);
    await invoke(peer.request, conversationCommands.joinChannel, {
      channelId: project.channelId,
    });
    await memberPage.setViewportSize({ width: 1424, height: 900 });
    await memberPage.goto(workspaceURL);
    const check = memberPage.waitForResponse((response) =>
      response.url().endsWith(`/api/commands/${grantCommands.repository.name}`),
    );
    await openSettings(memberPage);
    const initialResponse = await check;
    expect(initialResponse.status()).toBe(502);
    expect(await initialResponse.json()).toMatchObject({
      error: { code: "github_unreachable" },
    });

    const settings = memberPage.locator(
      '[data-slot="project-settings-screen"]',
    );
    const folder = settings.getByRole("region", { name: "Local folder" });
    const outage = settings
      .getByRole("region", { name: "General" })
      .getByRole("alert")
      .filter({ hasText: "Couldn't load the repository." });
    const repoButton = settings.getByRole("button", { name: repositoryName });
    const path = folder.getByText(repository.worktree, { exact: true });
    const permanent = settings.getByText(
      `GitHub can't access ${repositoryName}`,
      { exact: true },
    );
    await expect(outage).toBeVisible();
    await expect(permanent).toBeHidden();
    await expect(repoButton).toBeDisabled();
    await expect(
      folder.getByRole("button", { name: "Link local folder" }),
    ).toBeEnabled();
    const leave = settings.getByRole("button", {
      name: "Leave project",
      exact: true,
    });
    await expect(leave).toBeDisabled();
    await expect(leave).toHaveAccessibleDescription(
      "Repository access couldn't be checked. Try again under Repository.",
    );

    await folder.getByRole("button", { name: "Link local folder" }).click();
    const picker = memberPage.getByRole("dialog", {
      name: "Link a local folder for Project flow",
    });
    await expect(
      picker.getByRole("radio", { name: "Clone repository" }),
    ).toBeDisabled();
    await picker
      .getByRole("button", { name: "Choose folder", exact: true })
      .click();
    await picker
      .getByRole("button", { name: "Link folder", exact: true })
      .click();
    await expect(picker).toBeHidden();
    await expect(path).toBeVisible();

    for (const [theme, width] of [
      ["light", 1424],
      ["light", 1014],
      ["light", 784],
      ["light", 710],
      ["light", 480],
      ["dark", 784],
    ] as const) {
      await previewDarkTokens(memberPage, theme === "dark");
      await memberPage.setViewportSize({ width, height: 900 });
      await expect(outage).toBeVisible();
      await expect(path).toBeVisible();
      expect(
        await path.evaluate(
          (node) =>
            node.scrollHeight <= node.clientHeight &&
            node.scrollWidth <= node.clientWidth,
        ),
      ).toBe(true);
      await expect(
        folder.getByRole("button", { name: /^Reveal in Finder / }),
      ).toBeEnabled();
      await expect(
        folder.getByRole("button", { name: /^Change folder / }),
      ).toBeEnabled();
      await expect(
        folder.getByRole("button", { name: /^Unlink / }),
      ).toBeEnabled();
      await memberPage.screenshot({
        path: info.outputPath(`repository-outage-${theme}-${width}.png`),
      });
    }

    await memberPage.setViewportSize({ width: 1424, height: 900 });
    await previewDarkTokens(memberPage, false);

    // A failed device lookup stays in the Local folder section and hides raw diagnostics.
    const status = `${sidecar.discovery.baseUrl}/api/commands/local.getStatus`;
    const privateDiagnostic = "/fixture-device-only/local-folder-status";
    await memberPage.route(status, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fulfill({
        status: 503,
        headers: {
          "access-control-allow-origin": new URL(workspaceURL).origin,
        },
        json: {
          error: {
            code: "status_failed",
            message: privateDiagnostic,
            folderPath: privateDiagnostic,
          },
        },
      });
    });
    await memberPage.reload();
    const folderError = folder.getByRole("alert");
    await expect(folderError).toContainText("Couldn't load the local folder.");
    await expect(settings.getByText(privateDiagnostic)).toHaveCount(0);
    await expect(path).toHaveCount(0);
    await expect(outage).toBeVisible();
    await memberPage.unroute(status);
    await folderError.getByRole("button", { name: "Try again" }).click();
    await expect(path).toBeVisible();

    // Project channel navigation uses Work System membership during the outage.
    const home = memberPage.getByRole("navigation", {
      name: "Home",
      exact: true,
    });
    await home
      .locator('[data-slot="sidebar-items"]')
      .filter({ has: memberPage.getByText("Project flow", { exact: true }) })
      .locator('[data-slot="sidebar-channel-item"]')
      .getByText("general", { exact: true })
      .click();
    await expect(memberPage).toHaveURL(new RegExp(project.channelId));
    await openSettings(memberPage);
    await expect(outage).toBeVisible();
    await expect(path).toBeVisible();

    // A confirmed installation loss replaces the retry notice and clears the cached path.
    const installed = github.installationRepositories.splice(0);
    github.setInstallationRepositoriesStatus(200);
    await outage.getByRole("button", { name: "Try again" }).click();
    await expect(permanent).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "Open workspace settings" }),
    ).toBeVisible();
    await expect(outage).toBeHidden();
    await expect(folder).toBeHidden();

    // Invalidate the real queries. A transport failure cannot revive a known lost folder.
    github.setInstallationRepositoriesStatus(502);
    await invoke(owner.request, managementCommands.update, {
      projectId: project.id,
      name: "Project flow",
    });
    await expect(outage).toBeVisible();
    await expect(folder).toBeHidden();

    github.installationRepositories.push(...installed);
    github.setInstallationRepositoriesStatus(200);
    await outage.getByRole("button", { name: "Try again" }).click();
    await expect(outage).toBeHidden();
    await expect(permanent).toBeHidden();
    await expect(repoButton).toBeEnabled();
    await expect(path).toBeVisible();

    // Permission is really removed by the owner while the member has an open folder picker.
    await folder.getByRole("button", { name: "Change folder" }).click();
    await expect(picker).toBeVisible();
    await invoke(owner.request, managementCommands.changeMember, {
      projectId: project.id,
      userId: session.member.id,
      role: null,
    });
    await expect(picker).toBeHidden();
    await expect(
      memberPage
        .getByText("This page doesn't exist or you don't have access.")
        .filter({ visible: true }),
    ).toBeVisible();
    await expect(
      settings.getByRole("region", { name: "Members" }),
    ).toBeHidden();
    await expect(
      settings.locator('[data-slot="tab-header"]').getByText("Project flow"),
    ).toBeHidden();
    await expect(folder).toBeHidden();
    const denied = await peer.request.post(
      `/api/commands/${projectCommands.get.name}`,
      { data: { projectId: project.id } },
    );
    expect(denied.status()).toBe(404);
  } finally {
    await Promise.all([owner.close(), peer.close()]);
    if (sidecar) {
      const { server } = sidecar;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    runtime.close();
    if (previousLocalData === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previousLocalData;
  }
});
