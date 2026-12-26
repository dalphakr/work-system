import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  managementCommands,
} from "@work-system/protocol/projects";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/projects";
import { Runtime } from "../../local/src/runtime";
import { previewDarkTokens } from "./dark-preview";

declare global {
  interface Window {
    fixtureChooseFolder?: () => Promise<{ grantId: string }>;
  }
}

const widths = [1424, 710, 480] as const;
const personal = (page: Page) => [
  page.getByText(/\w@\w+\.\w|^\/(Users|Applications|private|var)\//),
];
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function openNewProject(page: Page, from: "home" | "browse") {
  const home = page.getByRole("navigation", { name: "Home", exact: true });
  await home.getByRole("button", { name: "Add project" }).click();
  if (from === "home") {
    await page
      .getByRole("menuitem", { name: "New project", exact: true })
      .click();
  } else {
    await page.getByRole("menuitem", { name: "Browse projects" }).click();
    await page
      .getByRole("dialog", { name: "Browse projects" })
      .getByRole("button", { name: "New project", exact: true })
      .click();
  }
  return page.getByRole("dialog", { name: "New project", exact: true });
}

async function createWithNewRepository(form: Locator) {
  await form.getByRole("tab", { name: "New repository" }).click();
  await form.getByLabel("Project name", { exact: true }).fill("Linked demo");
  await expect(form.getByLabel("Repository name", { exact: true })).toHaveValue(
    "Linked-demo",
  );
  await form.getByRole("button", { name: "Create project" }).click();
}

async function capture(
  page: Page,
  dialog: Locator,
  name: string,
  info: { outputPath(name: string): string },
) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await previewDarkTokens(page, dark);
      await expect(dialog).toBeVisible();
      await page.screenshot({
        path: info.outputPath(
          `${name}-${width}-${dark ? "dark" : "light"}.png`,
        ),
        animations: "disabled",
        mask: personal(page),
      });
    }
  }
  await previewDarkTokens(page, false);
  await page.setViewportSize({ width: 1424, height: 900 });
}

test("creating a project on screen continues to Link local folder (LF-09)", async ({
  browser,
  page,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
  projectFlow: { github, repository },
}, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1424, height: 900 });
  async function command<T>(
    { name, output }: { name: string; output: { parse(value: unknown): T } },
    data: Record<string, unknown>,
  ) {
    const response = await page.request.post(
      `${workspaceURL}/api/commands/${name}`,
      { data },
    );
    expect(response.status(), name).toBe(200);
    return output.parse(await response.json());
  }
  await command(accountCommands.createOwner, {
    workspaceName: "Link after create",
    name: "Project owner",
    email: "owner@example.test",
    password: randomUUID(),
  });
  await command(modelCommands.set, {
    baseUrl: modelProvider.url,
    modelId: "fixture",
    alias: "Fixture",
    apiKey: modelProvider.key,
  });

  // B7: without the workspace GitHub App the body is Empty and the footer only cancels.
  await page.goto(workspaceURL);
  const unconfigured = await openNewProject(page, "home");
  await expect(unconfigured.getByText("Set up GitHub first")).toBeVisible();
  await expect(
    unconfigured.getByRole("button", { name: "Create project" }),
  ).toHaveCount(0);
  await expect(
    unconfigured.getByRole("button", { name: "Cancel" }),
  ).toBeVisible();
  await capture(page, unconfigured, "b7-no-github-app", info);
  await page.keyboard.press("Escape");
  await expect(unconfigured).toBeHidden();

  await command(githubCommands.setup, {
    ...github.config,
    callback: new URL("/github/callback", workspaceURL).href,
  });
  const { url } = await command(githubCommands.authorize, {});
  const oauth = new URL(url).searchParams;
  const challenge = oauth.get("code_challenge");
  if (!challenge) throw new Error("Missing OAuth challenge");
  await command(githubCommands.connect, {
    state: oauth.get("state"),
    code: github.code("author", challenge),
  });

  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "link after create ")),
  );
  const env = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!env.has(key)) env.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  setEnv("WORK_SYSTEM_LOCAL_DATA_DIR", join(workspaceDataDir, "link-device"));
  // local.connectFolder clones https://github.com/{repo}; send it to the fixture remote.
  setEnv("GIT_CONFIG_COUNT", "1");
  setEnv("GIT_CONFIG_KEY_0", "url.git@github.com:.insteadOf");
  setEnv("GIT_CONFIG_VALUE_0", "https://github.com/");
  const fixtureTransport = process.env.GIT_SSH_COMMAND;
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const session = await command(accountCommands.getSession, {});
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    });
    const projects = runtime.projects;
    if (!projects) throw new Error("Missing authenticated device");
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    let chosen = repository.worktree;
    await page.exposeFunction("fixtureChooseFolder", () =>
      projects.grant(chosen),
    );
    await page.addInitScript((discovery) => {
      let attempts = 0;
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: {
            discovery: async () => discovery,
            chooseFolder: async () => {
              attempts++;
              if (attempts === 1)
                return Promise.reject("native-fixture /private/qa/only");
              if (attempts === 2) return null;
              return window.fixtureChooseFolder?.();
            },
          },
        });
    }, sidecar.discovery);
    await page.goto(workspaceURL);
    const home = page.getByRole("navigation", { name: "Home", exact: true });

    // 1. Existing repository: Choose existing folder is preselected.
    const form = await openNewProject(page, "home");
    await expect(
      form.getByRole("tab", { name: "Existing repository" }),
    ).toHaveAttribute("aria-selected", "true");
    await form.getByLabel("Repository", { exact: true }).click();
    await page.getByRole("option", { name: repositoryName }).click();
    await expect(form.getByLabel("Project name", { exact: true })).toHaveValue(
      repositoryName.slice(repositoryName.indexOf("/") + 1),
    );
    await form.getByLabel("Project name", { exact: true }).fill("Linked demo");
    const created = page.waitForResponse((r) =>
      r.url().endsWith(`/api/commands/${managementCommands.create.name}`),
    );
    await form.getByRole("button", { name: "Create project" }).click();
    const response = await created;
    expect(response.status()).toBe(200);
    const project = managementCommands.create.output.parse(
      await response.json(),
    );
    const link = page.getByRole("dialog", {
      name: "Link a local folder for Linked demo",
    });
    await expect(form).toBeHidden();
    await expect(link).toBeVisible();
    await expect(page).toHaveURL(new RegExp(project.channelId));
    await expect(
      link.getByText("Your project is ready. Link a folder on this Mac"),
    ).toBeVisible();
    await expect(
      link.getByRole("radio", { name: "Choose existing folder" }),
    ).toBeChecked();
    await expect(
      link.getByRole("button", { name: "Skip for now" }),
    ).toBeVisible();
    await capture(page, link, "existing-repository", info);

    const choose = link.getByRole("button", { name: "Choose folder" });
    await choose.click();
    await expect(link.getByRole("alert")).toContainText(
      "Restart Work System and try again.",
    );
    await expect(link).not.toContainText("native-fixture");
    await choose.click();
    await expect(link.getByRole("alert")).toHaveCount(0);
    await expect(
      link.getByRole("button", { name: "Link folder" }),
    ).toBeDisabled();

    // A folder cloned from another repository is refused.
    const other = join(scratch, "other");
    await mkdir(other);
    await git(other, "init", "--initial-branch", "main");
    await git(
      other,
      "remote",
      "add",
      "origin",
      "git@github.com:someone/other.git",
    );
    chosen = other;
    await link.getByRole("button", { name: "Choose folder" }).click();
    await link.getByRole("button", { name: "Link folder" }).click();
    await expect(
      link.getByText(`This folder isn't a clone of ${repositoryName}`),
    ).toBeVisible();
    await capture(page, link, "other-repository", info);

    chosen = repository.worktree;
    await link.getByRole("button", { name: "Choose folder" }).click();
    await link.getByRole("button", { name: "Link folder" }).click();
    await expect(link).toBeHidden();
    const linked = () =>
      runtime.command("local.getStatus", { projectId: project.id }).then(
        () => true,
        () => false,
      );
    const linkedToast = page.getByText("Linked Linked demo to a local folder");
    await expect(linkedToast).toBeVisible();
    await expect(page.getByText(repository.worktree)).toBeVisible();
    await page.screenshot({
      path: info.outputPath("existing-linked-toast.png"),
      mask: personal(page),
    });
    expect(await linked()).toBe(true);
    await expect(home.getByText("Linked demo", { exact: true })).toBeVisible();
    await runtime.command("local.disconnectFolder", { projectId: project.id });

    // The repository now belongs to a project, so the next creations replay the
    // server's real create response. GitHub repository creation isn't in the fixture.
    await page.route(
      `**/api/commands/${managementCommands.create.name}`,
      (route) => route.fulfill({ json: project }),
    );

    // 2. New repository: Clone repository is preselected. Cancel during a clone
    // stops only the clone; a failed clone keeps the Dialog; then the clone links.
    await createWithNewRepository(await openNewProject(page, "browse"));
    await expect(link).toBeVisible();
    await expect(
      link.getByRole("radio", { name: "Clone repository" }),
    ).toBeChecked();
    await capture(page, link, "new-repository", info);
    const location = join(scratch, "clone location");
    await mkdir(location);
    const clonePath = join(location, repositoryName.split("/").at(-1) ?? "");
    const started = join(scratch, "started");
    const slowTransport = join(scratch, "slow-ssh");
    await writeFile(
      slowTransport,
      `#!/bin/sh\ntouch "${started}"\nsleep 30\nexec ${fixtureTransport} "$@"\n`,
      { mode: 0o700 },
    );
    setEnv("GIT_SSH_COMMAND", `"${slowTransport}"`);
    chosen = location;
    await link.getByRole("button", { name: "Choose location" }).click();
    await link.getByRole("button", { name: "Link folder" }).click();
    await expect(link.getByText(`Cloning ${repositoryName}`)).toBeVisible();
    await expect.poll(() => exists(started)).toBe(true);
    await capture(page, link, "cloning", info);
    // A refused cancel says so and keeps the clone running.
    const cancelClone = "**/api/commands/local.cancelClone";
    await page.route(cancelClone, (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: { code: "conflict", message: "The clone already finished." },
        },
      }),
    );
    await link.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Couldn't cancel the clone.")).toBeVisible();
    await expect(page.getByText("The clone already finished.")).toBeVisible();
    await expect(link.getByText(`Cloning ${repositoryName}`)).toBeVisible();
    await page.screenshot({ path: info.outputPath("cancel-failed.png") });
    await page.unroute(cancelClone);
    await link.getByRole("button", { name: "Cancel" }).click();
    await expect(link.getByText(`Cloning ${repositoryName}`)).toBeHidden();
    await expect(link).toBeVisible();
    await expect(link.getByRole("alert")).toHaveCount(0);
    await expect(
      link.getByRole("button", { name: "Skip for now" }),
    ).toBeVisible();
    await expect(
      link.getByRole("button", { name: "Choose location" }),
    ).toBeEnabled();
    expect(await exists(clonePath)).toBe(false);

    setEnv("GIT_SSH_COMMAND", fixtureTransport);
    const bare = process.env.WORK_SYSTEM_E2E_BARE_REPO;
    setEnv("WORK_SYSTEM_E2E_BARE_REPO", join(scratch, "missing.git"));
    await link.getByRole("button", { name: "Choose location" }).click();
    await link.getByRole("button", { name: "Link folder" }).click();
    await expect(link.getByRole("alert")).toBeVisible();
    await expect(link).toBeVisible();
    expect(await exists(clonePath)).toBe(false);
    await capture(page, link, "clone-failed", info);

    setEnv("WORK_SYSTEM_E2E_BARE_REPO", bare);
    await link.getByRole("button", { name: "Choose location" }).click();
    await link.getByRole("button", { name: "Link folder" }).click();
    await expect(link).toBeHidden();
    await expect(page.getByText(clonePath)).toBeVisible();
    expect(await exists(join(clonePath, ".git"))).toBe(true);
    expect(await linked()).toBe(true);
    await runtime.command("local.disconnectFolder", { projectId: project.id });

    // 3. Skip for now and Esc leave the project as it is.
    await createWithNewRepository(await openNewProject(page, "home"));
    await link.getByRole("button", { name: "Skip for now" }).click();
    await expect(link).toBeHidden();
    await expect(page).toHaveURL(new RegExp(project.channelId));
    await createWithNewRepository(await openNewProject(page, "home"));
    await expect(link).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(link).toBeHidden();
    await expect(home.getByText("Linked demo", { exact: true })).toBeVisible();
    expect(await linked()).toBe(false);

    // 4. A browser without the local runtime goes straight to the channel.
    const plain = await browser.newContext({ baseURL: workspaceURL });
    try {
      await plain.addCookies(cookies);
      const web = await plain.newPage();
      await web.setViewportSize({ width: 1424, height: 900 });
      await web.route(
        `**/api/commands/${managementCommands.create.name}`,
        (route) => route.fulfill({ json: project }),
      );
      await web.goto(workspaceURL);
      await createWithNewRepository(await openNewProject(web, "home"));
      await expect(web).toHaveURL(new RegExp(project.channelId));
      await expect(
        web.getByRole("dialog", { name: /Link a local folder/ }),
      ).toHaveCount(0);
      await web.screenshot({ path: info.outputPath("no-local-runtime.png") });
    } finally {
      await plain.close();
    }
  } finally {
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        sidecar?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
