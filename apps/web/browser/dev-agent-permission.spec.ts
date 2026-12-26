import { cp, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { pluginItem } from "@work-system/protocol/plugins";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { readDeviceStatus } from "../src/features/plugins/device-permission";
import { test } from "./home-project-fixture";
import {
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";

import { resizeSidebarDialog } from "./sidebar-dialog.fixture";

test("Dev details ask for Agent tool permission again when the CRM command changes", async ({
  page,
  workspaceURL,
  workspaceDataDir,
  project,
  projectFlow: { repository },
}, info) => {
  const session = await page.request.post(
    new URL("/api/commands/" + accountCommands.getSession.name, workspaceURL)
      .href,
    { data: {} },
  );
  expect(session.ok()).toBe(true);
  const me = accountCommands.getSession.output.parse(await session.json());
  const root = repository.worktree;
  const folder = join(root, "plugins", "crm");
  await cp(
    new URL(
      "../../local/skills/work-system-plugin/examples/crm/",
      import.meta.url,
    ),
    folder,
    { recursive: true },
  );
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(
    workspaceDataDir,
    "dev-sidecar",
  );
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  const deniedProjects = gate();
  const loadDevice = gate();
  try {
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: me.member.id,
      workspaceId: me.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies
        .map(({ name, value }) => name + "=" + value)
        .join("; "),
    });
    if (!runtime.projects) throw Error("Missing authenticated device");
    await runtime.projects.command("local.connectFolder", {
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(root)),
    });
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    await page.addInitScript((discovery) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: {
            discovery: async () => discovery,
            chooseFolder: async () => null,
          },
        });
    }, sidecar.discovery);
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(workspaceURL);
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    let projectReads = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/api/commands/projects.browse")
      )
        projectReads++;
    });
    await page.route(
      "**/api/commands/projects.browse",
      async (route) => {
        await deniedProjects.wait;
        await route.fulfill(failRead);
      },
      { times: 1 },
    );
    await page
      .getByRole("button", { name: "Add to Apps", exact: true })
      .click();
    await clickClock(
      page.getByRole("menuitem", { name: "Load from folder…", exact: true }),
    );
    const load = page.getByRole("dialog", { name: "Load from folder" });
    const projectChoice = load.getByLabel("Project", { exact: true });
    await expect(projectChoice).toHaveAttribute("aria-busy", "true");
    await expect(projectChoice).toBeDisabled();
    const projectsFirst = await expectVisibleAt(projectChoice);
    await page.screenshot({
      path: info.outputPath("dev-projects-loading-1424.png"),
    });
    for (const width of [710, 480, 1424]) {
      await resizeSidebarDialog(page, load, width);
      await expect(projectChoice).toHaveAttribute("aria-busy", "true");
      await expect(projectChoice).toBeDisabled();
      if (width !== 1424)
        await page.screenshot({
          path: info.outputPath(`dev-projects-resized-${width}.png`),
        });
    }
    expect(projectReads).toBe(1);
    deniedProjects.release();
    await expect(load.getByText("Couldn't load projects.")).toBeVisible();
    const retry = load.getByRole("button", { name: "Try again", exact: true });
    const failed = await expectVisibleAt(retry);
    await clickClock(retry);
    await expect(projectChoice).toBeEnabled();
    await projectChoice.click();
    await page
      .getByRole("option", { name: "Project flow", exact: true })
      .click();
    expect(projectReads).toBe(2);
    const retryComplete = await expectVisibleAt(projectChoice);
    const folderPath = load.getByLabel("Project folder");
    await folderPath.fill("plugins/crm");
    await resizeSidebarDialog(page, load, 710);
    await expect(folderPath).toBeFocused();
    await expect(folderPath).toHaveValue("plugins/crm");
    await expect(
      projectChoice.locator('[data-slot="select-value"]'),
    ).toHaveText("Project flow");
    await resizeSidebarDialog(page, load, 1424);
    await page.route(
      "**/local.plugin.loadDev",
      async (route) => {
        await loadDevice.wait;
        await route.continue();
      },
      { times: 1 },
    );
    const loaded = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith("/local.plugin.loadDev"),
    );
    await clickClock(load.getByRole("button", { name: "Load", exact: true }));
    const loading = load.getByRole("button", { name: "Loading plugin…" });
    const actionFirst = await expectVisibleAt(loading);
    await expect(loading).toBeDisabled();
    await page.screenshot({
      path: info.outputPath("dev-folder-loading-1424.png"),
    });
    loadDevice.release();
    const response = await loaded;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      projectId: project.id,
      path: "plugins/crm",
    });
    await expect(load).toBeHidden();
    const crmButton = page
      .locator('[data-slot="custom-apps-item"]')
      .getByRole("button", { name: /^CRM(?:\s|$)/ });
    const actionComplete = await expectVisibleAt(crmButton);
    console.log(
      JSON.stringify({
        flow: "load-dev-folder",
        first: projectsFirst,
        failed,
        retryComplete,
        actionFirst,
        actionComplete,
      }),
    );
    const { id } = pluginItem.pick({ id: true }).parse(await response.json());
    const status = () =>
      readDeviceStatus(id, me.member.id, (name, input) =>
        runtime.command(name, input),
      );
    const first = await status();
    expect(first.allowed).toBe(false);
    await crmButton.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();
    const review = page.getByRole("button", {
      name: "Review Agent tool permission",
    });
    const dialog = page.getByRole("dialog", {
      name: "Allow CRM to run on this computer?",
    });
    await review.click();
    await expect(
      dialog.getByText("node ./server.mjs", { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText(`From ${await realpath(folder)}`, { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText(/It was added by Project owner\./),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("dev-agent-review.png") });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect((await status()).allowed).toBe(false);
    await review.click();
    await dialog.getByRole("button", { name: "Allow", exact: true }).click();
    await expect
      .poll(status)
      .toMatchObject({ allowed: true, releaseId: first.releaseId });
    await expect(review).toHaveCount(0);

    const manifest = join(folder, "mcp.json");
    const config = JSON.parse(await readFile(manifest, "utf8"));
    config.mcpServers.crm.args.push("--qa-v2");
    await writeFile(manifest, JSON.stringify(config));
    await review.click();
    await expect(
      dialog.getByText("node ./server.mjs --qa-v2", { exact: true }),
    ).toBeVisible();
    const second = await status();
    expect(second.allowed).toBe(false);
    expect(second.releaseId).not.toBe(first.releaseId);
    await page.screenshot({
      path: info.outputPath("dev-agent-changed-command.png"),
    });
    await dialog.getByRole("button", { name: "Allow", exact: true }).click();
    await expect
      .poll(status)
      .toMatchObject({ allowed: true, releaseId: second.releaseId });
    await expect(review).toHaveCount(0);
  } finally {
    deniedProjects.release();
    loadDevice.release();
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    runtime.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
  }
});
