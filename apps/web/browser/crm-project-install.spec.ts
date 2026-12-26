import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { pluginCommands, pluginItem } from "@work-system/protocol/plugins";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { crmTree, mergedCrm, restoreReviewedCrm } from "./crm-install-source";
import { test } from "./home-project-fixture";
import { mockPluginDirectory } from "./plugin-install";

function crmRow(page: Page) {
  return page
    .locator('[data-slot="custom-apps-item"]')
    .getByRole("button", { name: /^CRM(?:\s|$)/ });
}

async function openCatalog(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Custom Apps", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add to Apps", exact: true }),
  ).toBeVisible();
}

test("the reviewed CRM is unloaded from Dev, installed on the workspace server and appears in both open catalogs", async ({
  browser,
  page,
  project,
  workspaceURL,
  workspaceDataDir,
  projectFlow: { repository },
}, info) => {
  await restoreReviewedCrm(repository);
  const viewport = { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  const memberB = await browser.newContext({ baseURL: workspaceURL, viewport });
  const memberC = await browser.newContext({ baseURL: workspaceURL, viewport });
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(workspaceDataDir, "crm-dev");
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const ownerCommand = async (
      name: string,
      data: Record<string, unknown>,
    ) => {
      const response = await page.request.post(
        new URL("/api/commands/" + name, workspaceURL).href,
        { data },
      );
      expect(response.status(), name).toBe(200);
      return response.json();
    };
    const session = account.getSession.output.parse(
      await ownerCommand(account.getSession.name, {}),
    );
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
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
      ...(await runtime.projects.grant(repository.worktree)),
    });
    const dev = pluginItem.parse(
      await runtime.command("local.plugin.loadDev", {
        projectId: project.id,
        path: "plugins/crm",
      }),
    );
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

    const watchers = [];
    for (const [name, context] of [
      ["B", memberB],
      ["C", memberC],
    ] as const) {
      const invite = account.createInvite.output.parse(
        await ownerCommand(account.createInvite.name, {
          email: name.toLowerCase() + "@example.test",
        }),
      );
      if (!invite.link) throw Error("Missing invitation");
      await invoke(context.request, account.acceptInvite, {
        token: new URL(invite.link).pathname.split("/").at(-1),
        name,
        password: randomUUID(),
      });
      const watcher = await context.newPage();
      const changes: string[] = [];
      watcher.on("websocket", (socket) =>
        socket.on("framereceived", ({ payload }) => {
          const event = payload.toString();
          if (event.includes("plugin.changed")) changes.push(event);
        }),
      );
      await openCatalog(watcher, workspaceURL);
      await expect(crmRow(watcher)).toHaveCount(0);
      const document = await watcher.evaluateHandle(() => window.document);
      watchers.push({ name, watcher, document, changes });
    }

    await openCatalog(page, workspaceURL);
    await crmRow(page).click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Plugin details", exact: true })
      .click();
    const unloaded = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith("/local.plugin.unloadDev"),
    );
    await page.getByRole("button", { name: "Unload", exact: true }).click();
    expect((await unloaded).ok()).toBe(true);
    await expect(crmRow(page)).toHaveCount(0);

    await mockPluginDirectory(page);
    await page
      .getByRole("button", { name: "Add to Apps", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Add plugin…", exact: true })
      .click();
    const source = page.getByRole("dialog", {
      name: "Add plugin",
      exact: true,
    });
    await source.getByRole("tab", { name: "Project folder" }).click();
    const projectTrigger = source.getByLabel("Project", { exact: true });
    await projectTrigger.click();
    await page
      .getByRole("option", { name: "Project flow", exact: true })
      .click();
    await source.getByLabel("Folder", { exact: true }).fill("plugins/crm");
    await page
      .getByRole("option", { name: "plugins/crm", exact: true })
      .click();
    await source.getByRole("tab", { name: "Browse plugins" }).click();
    await expect(source.getByText("No plugins available")).toBeVisible();
    await source.getByRole("tab", { name: "Project folder" }).click();
    await expect(
      projectTrigger.locator('[data-slot="select-value"]'),
    ).toHaveText("Project flow");
    await expect(source.getByLabel("Folder", { exact: true })).toHaveValue(
      "plugins/crm",
    );
    const inspection = page.waitForResponse((r) =>
      r.url().endsWith("/plugin.inspect"),
    );
    await source.getByRole("button", { name: "Continue" }).click();
    expect(await (await inspection).json()).toMatchObject({
      commitSha: mergedCrm,
      packageHash: crmTree,
    });
    const review = page.getByRole("dialog", { name: "Add CRM", exact: true });
    await expect(
      review.getByRole("definition").filter({ hasText: /\bHome\b/ }),
    ).toBeVisible();
    await expect(
      review.getByRole("radio", { name: "Workspace server", exact: true }),
    ).toBeChecked();
    await expect(
      review.getByText(/This plugin has no home screen/),
    ).toHaveCount(0);
    await page.screenshot({
      path: info.outputPath("01-project-install-review.png"),
    });

    // Hold only the response so the real server startup state can be captured reliably.
    let release = () => {};
    const capture = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/commands/plugin.add", async (route) => {
      const response = await route.fetch();
      await capture;
      await route.fulfill({ response });
    });
    const added = page.waitForResponse((r) => r.url().endsWith("/plugin.add"));
    await review.getByRole("button", { name: "Add", exact: true }).click();
    try {
      await expect(
        review.getByRole("button", { name: "Starting…" }),
      ).toBeDisabled();
      await page.screenshot({
        path: info.outputPath("02-project-install-starting.png"),
      });
    } finally {
      release();
    }
    const result = await added;
    expect(result.request().postDataJSON()).toMatchObject({
      commitSha: mergedCrm,
      path: "plugins/crm",
      runOn: "server",
      projectId: project.id,
    });
    expect(result.ok()).toBe(true);
    const installed = pluginItem.parse(await result.json());
    expect(installed.id).not.toBe(dev.id);
    const toast = page
      .locator('[data-slot="toast"]')
      .filter({ hasText: "CRM added" });
    await expect(toast).toBeVisible();
    const open = toast.getByRole("button", { name: "Open", exact: true });
    await open.click({ trial: true });
    await page.screenshot({ path: info.outputPath("03-crm-added.png") });
    const opening = page.waitForResponse((r) =>
      r.url().endsWith("/plugin.open"),
    );
    await open.click();
    const opened = await opening;
    expect(opened.request().postDataJSON()).toMatchObject({
      pluginId: installed.id,
      entrypoint: "global",
    });
    expect(opened.ok()).toBe(true);
    for (const { name, watcher, document, changes } of watchers) {
      await expect(crmRow(watcher)).toBeVisible();
      expect(
        await document.evaluate((original) => original === window.document),
      ).toBe(true);
      expect(changes.some((event) => event.includes(installed.id))).toBe(true);
      await watcher.screenshot({
        path: info.outputPath("04-custom-apps-" + name + ".png"),
      });
    }
    const detail = pluginCommands.get.output.parse(
      await ownerCommand(pluginCommands.get.name, { pluginId: installed.id }),
    );
    expect(detail.releases).toContainEqual(
      expect.objectContaining({
        id: installed.activeReleaseId,
        commitSha: mergedCrm,
        packageHash: crmTree,
      }),
    );
  } finally {
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
    await memberB.close();
    await memberC.close();
  }
});
