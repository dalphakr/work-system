import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { localRepoEvents } from "@work-system/protocol/local-repo-events";
import {
  issueCommands,
  managementCommands,
  projectFileTypesCommand,
} from "@work-system/protocol/projects";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/projects";
import { Runtime } from "../../local/src/runtime";
import { test } from "./home-project-fixture";
import { chooseOpenPlacement } from "./open-placement-menu";

const fixtureHarness = fileURLToPath(
  new URL("../../local/test/fixtures/side-harness.mjs", import.meta.url),
);

test("LF-05 and LF-08 refresh the active issue, files, composer and harness projects", async ({
  page,
  workspaceURL,
  workspaceDataDir,
  project,
  projectFlow: { repository },
}, info) => {
  test.setTimeout(120_000);
  const runtime = new Runtime();
  let http: Awaited<ReturnType<typeof listen>> | undefined;
  const env = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string) => {
    env.set(key, process.env[key]);
    process.env[key] = value;
  };
  const codexProjects = join(workspaceDataDir, "native-projects.json");
  setEnv(
    "WORK_SYSTEM_LOCAL_DATA_DIR",
    join(workspaceDataDir, "folder-runtime"),
  );
  setEnv("WORK_SYSTEM_CODEX_PATH", fixtureHarness);
  setEnv("WORK_SYSTEM_CLAUDE_PATH", fixtureHarness);
  setEnv("WS_SIDE_PROJECTS", codexProjects);
  setEnv("WS_SIDE_TRACE", join(workspaceDataDir, "harness.ndjson"));
  const root = repository.worktree;
  const file = "Status watch.txt";
  const markdown = "Status plugin.md";
  const title = "Keep project status current after terminal edits";
  const body = "The Issue stays open while its local branch and files change.";
  async function command<T>(
    { name, output }: { name: string; output: { parse(value: unknown): T } },
    data: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(response.status(), name).toBe(200);
    return output.parse(await response.json());
  }
  const shot = (target: Page, name: string) =>
    target.screenshot({
      path: info.outputPath(`${name}.png`),
      animations: "disabled",
      maskColor: "#e5e7eb",
      mask: [target.getByText(/^\/((private\/)?var|Users|Volumes)\//)],
    });
  try {
    // The stock local Git repository is backed by the fixture's GitHub API and
    // SSH transport. Seed a file with a simple built-in preview.
    await writeFile(join(root, file), "File before an external edit.\n");
    await writeFile(join(root, markdown), "# Markdown before the edit\n");
    await git(root, "add", "--", file, markdown);
    await git(root, "commit", "-m", "Add status watch preview");
    await git(root, "push", "origin", "main");
    const session = await command(accountCommands.getSession);
    const scope = {
      expectedWorkspaceId: session.workspace.id,
      expectedMemberId: session.member.id,
    };
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: scope.expectedMemberId,
      workspaceId: scope.expectedWorkspaceId,
      serverOrigin: workspaceURL,
      sessionCookie: cookies
        .map(({ name, value }) => `${name}=${value}`)
        .join("; "),
    });
    const link = async () => {
      const folder = await runtime.parent({ type: "folder", path: root });
      expect(folder).toHaveProperty("grantId");
      await runtime.command("local.connectFolder", {
        ...scope,
        ...folder,
        projectId: project.id,
        name: "Project flow",
        repository: repositoryName,
        projectPath: "",
        defaultBranch: "main",
        method: "existing",
      });
    };
    const issue = await command(issueCommands.create, {
      channelId: project.channelId,
      title,
      body,
    });
    const { branch } = await command(issueCommands.branch, {
      threadId: issue.threadId,
    });
    if (!branch) throw new Error("Expected an assigned Issue branch");
    await git(root, "fetch", "origin");
    await link();

    http = await listen(workspaceURL, (name, input, signal) =>
      runtime.command(name, input, { signal }),
    );
    await page.context().addInitScript((discovery) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: { discovery: async () => discovery },
        });
    }, http.discovery);
    await page.route(
      `**/api/commands/${projectFileTypesCommand.name}`,
      async (route) => {
        const response = await route.fetch();
        const { types } = projectFileTypesCommand.output.parse(
          await response.json(),
        );
        await route.fulfill({
          response,
          json: projectFileTypesCommand.output.parse({
            types: [
              ...types,
              {
                pluginId: "fixture-notebook",
                pluginName: "fixture-notebook",
                releaseId: "fixture-release",
                extension: "notebook",
                kind: "folder",
                name: "Notebook",
                required: ["index.md"],
                isDefault: false,
              },
            ],
          }),
        });
      },
    );
    const notes: string[] = [];
    const delivered = (target: Page, type: string) =>
      target.waitForResponse(async (response) => {
        if (
          !response.ok() ||
          !response.url().endsWith("/api/commands/local.repo.events")
        )
          return false;
        const batch = localRepoEvents.output.parse(await response.json());
        return batch.events.some(
          (event) => event.projectId === project.id && event.type === type,
        );
      });
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`${workspaceURL}/#/thread/${issue.threadId}`);
    await expect(page.getByText(body, { exact: true }).first()).toBeVisible();
    const checkout = delivered(page, "local.repo.statusChanged");
    await git(root, "switch", "-c", branch, "--track", `origin/${branch}`);
    notes.push(`checkout: ${(await checkout).status()}`);
    await page.getByRole("textbox", { name: "Reply..." }).click();
    await page.getByRole("tab", { name: "PR", exact: true }).click();
    await expect(
      page.getByText("No changes to include", { exact: true }),
    ).toBeVisible();

    const preview = await page.context().newPage();
    await preview.setViewportSize({ width: 1424, height: 900 });
    await preview.goto(
      `${workspaceURL}/projects/FLOW/files/${encodeURIComponent(file)}`,
    );
    await expect(
      preview.getByText("File before an external edit.", { exact: true }),
    ).toBeVisible();
    await page.bringToFront();
    const change = delivered(page, "local.repo.statusChanged");
    await writeFile(join(root, file), "Preview after a terminal edit.\n");
    notes.push(`composer status: ${(await change).status()}`);
    await expect(page.getByText(file, { exact: true }).first()).toBeVisible();
    await expect(
      preview.getByText("Preview after a terminal edit.", { exact: true }),
    ).toBeVisible();
    const content = delivered(preview, "local.repo.filesChanged");
    await writeFile(
      join(root, file),
      "A second edit while the same file is modified.\n",
    );
    notes.push(`file contents: ${(await content).status()}`);
    await expect(
      preview.getByText("A second edit while the same file is modified.", {
        exact: true,
      }),
    ).toBeVisible();
    const group = delivered(page, "local.repo.statusChanged");
    const notebook = "Weekly notes.notebook";
    await mkdir(join(root, notebook));
    await writeFile(join(root, notebook, "index.md"), "# Weekly notes\n");
    await writeFile(
      join(root, notebook, "contents.txt"),
      "Notebook contents\n",
    );
    notes.push(`custom file group: ${(await group).status()}`);
    await expect(page.getByText(notebook, { exact: true })).toHaveCount(1);
    await expect(page.getByText("contents.txt", { exact: true })).toHaveCount(
      0,
    );
    await preview.bringToFront();
    const localMarkdown = preview.waitForResponse(
      (response) =>
        response.ok() &&
        response.url().endsWith("/api/commands/plugin.open") &&
        response.request().postDataJSON()?.fileSource === "local",
    );
    await preview.goto(
      `${workspaceURL}/projects/FLOW/files/${encodeURIComponent(markdown)}`,
    );
    await localMarkdown;
    const showsMarkdown = (text: string) =>
      expect.poll(async () => {
        for (const frame of preview.frames().slice(1)) {
          if (
            await frame
              .getByText(text, { exact: true })
              .isVisible()
              .catch(() => false)
          )
            return true;
        }
        return false;
      });
    await showsMarkdown("Markdown before the edit").toBe(true);
    const updated = preview.waitForResponse(
      (response) =>
        response.ok() &&
        response.url().endsWith("/api/commands/local.plugin.sourceStatus"),
    );
    const pluginChange = delivered(preview, "local.repo.filesChanged");
    await writeFile(
      join(root, markdown),
      "# Markdown after the terminal edit\n",
    );
    notes.push(
      `installed File change: ${(await pluginChange).status()} / source status: ${(await updated).status()}`,
    );
    await showsMarkdown("Markdown after the terminal edit").toBe(true);
    await shot(preview, "working-copy-markdown-1424-light");
    await preview.close();
    await shot(page, "composer-1424-light");

    await page.goto(`${workspaceURL}/#/agents`);
    const cards = page.locator('[data-slot="agents-project"]');
    const row = cards.filter({ hasText: "Project flow" });
    await expect(
      row.getByText("Codex · Synced", { exact: true }),
    ).toBeVisible();
    await expect(
      row.getByText("Claude Code · Created on first run", { exact: true }),
    ).toBeVisible();
    const stateChanged = delivered(page, "local.agent.projectStatusChanged");
    const agents = runtime.agents;
    if (!agents) throw new Error("Expected the bound local Runtime");
    await runtime.command("local.agent.start", {
      ...scope,
      harness: "claude",
      connectionId: agents.connection("claude"),
      channelId: project.channelId,
      projectId: project.id,
      model: "fixture",
      prompt: "Open the first local session",
    });
    notes.push(`first Claude session: ${(await stateChanged).status()}`);
    await expect(
      row.getByText("Claude Code · Synced", { exact: true }),
    ).toBeVisible();
    const nativeBefore = JSON.parse(
      await readFile(codexProjects, "utf8"),
    ).filter(
      (entry: { roots: { path: string }[] }) => entry.roots[0]?.path === root,
    );
    expect(nativeBefore).toHaveLength(1);
    await link();
    const renamed = "Renamed project for local harnesses";
    await command(managementCommands.update, {
      projectId: project.id,
      name: renamed,
    });
    await expect
      .poll(async () =>
        JSON.parse(await readFile(codexProjects, "utf8")).filter(
          (entry: { roots: { path: string }[] }) =>
            entry.roots[0]?.path === root,
        ),
      )
      .toEqual([{ ...nativeBefore[0], name: renamed }]);
    const renamedRow = cards.filter({ hasText: renamed });
    await expect(
      renamedRow.getByText("Codex · Synced", { exact: true }),
    ).toBeVisible();
    await expect(
      renamedRow.getByText("Claude Code · Synced", { exact: true }),
    ).toBeVisible();
    for (const width of [1424, 710, 480]) {
      if (width === 480)
        await page.getByRole("button", { name: "Collapse sidebar" }).click();
      await page.setViewportSize({ width, height: 900 });
      await expect(renamedRow).toBeVisible();
      await renamedRow.scrollIntoViewIfNeeded();
      await shot(page, `harness-projects-${width}-light`);
    }

    await page.setViewportSize({ width: 710, height: 900 });
    await page
      .locator(".ws-top [data-slot=tab]")
      .last()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    const floatingProject = floating
      .locator('[data-slot="agents-project"]')
      .filter({
        hasText: renamed,
      });
    await floatingProject.scrollIntoViewIfNeeded();
    await expect(floatingProject.getByText("Codex · Synced")).toBeInViewport();
    await shot(page, "harness-projects-floating-710-light");
    await floating.getByRole("button", { name: "Close", exact: true }).click();

    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto(`${workspaceURL}/#/channel/${project.channelId}`);
    const thread = page
      .getByRole("link", { name: "Open thread details", exact: true })
      .first();
    await thread.click({ button: "right" });
    await chooseOpenPlacement(page, "Drawer");
    const drawer = page.getByRole("dialog", { name: body, exact: true });
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("paragraph").filter({ hasText: body }),
    ).toBeVisible();
    const current = drawer.getByText("Current", { exact: true });
    await expect(current).toBeVisible();
    const switched = delivered(page, "local.repo.statusChanged");
    await git(root, "switch", "main");
    await switched;
    await expect(current).toHaveCount(0);
    const returned = delivered(page, "local.repo.statusChanged");
    await git(root, "switch", branch);
    await returned;
    await expect(current).toBeVisible();
    await shot(page, "current-issue-drawer-1424-light");

    const unlinked = delivered(page, "local.repo.folderChanged");
    await runtime.command("local.disconnectFolder", {
      ...scope,
      projectId: project.id,
    });
    notes.push(`unlinked: ${(await unlinked).status()}`);
    await expect(current).toHaveCount(0);
    await page.goto(`${workspaceURL}/#/agents`);
    await expect(
      renamedRow.getByText("Codex · No local folder", { exact: true }),
    ).toBeVisible();
    await expect(
      renamedRow.getByText("Claude Code · No local folder", { exact: true }),
    ).toBeVisible();
    await shot(page, "harness-projects-unlinked-1424-light");
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(
        {
          projectId: project.id,
          issueId: issue.threadId,
          branch,
          registeredProject: nativeBefore[0].id,
          observations: notes,
        },
        null,
        2,
      ),
    );
  } finally {
    http?.server.close();
    http?.server.closeAllConnections();
    await runtime.shutdown();
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
