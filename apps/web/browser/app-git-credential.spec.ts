import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { issueCommands } from "@work-system/protocol/projects";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";
import { previewDarkTokens } from "./dark-preview";
import { test } from "./home-project-fixture";

// Window widths whose thread tab is about 1124, 710 and 480 wide (02 S-01).
const widths = [1424, 1014, 784] as const;
const gitPrompt =
  "fatal: could not read Username for 'https://github.com': terminal prompts disabled";

async function capture(
  page: Page,
  shown: Locator,
  name: string,
  info: { outputPath(name: string): string },
) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await previewDarkTokens(page, dark);
      await expect(shown).toBeVisible();
      await page.screenshot({
        path: info.outputPath(
          `${name}-${width}-${dark ? "dark" : "light"}.png`,
        ),
        animations: "disabled",
      });
    }
  }
  await previewDarkTokens(page, false);
  await page.setViewportSize({ width: 1424, height: 900 });
}
const refuse = (route: Route, status: number, code: string, message: string) =>
  route.fulfill({ status, json: { error: { code, message } } });

test("03 GH-07 · GH-10 · LF-07: an app Git failure asks to reconnect GitHub, resumes, and shows switch results", async ({
  page,
  workspaceURL,
  workspaceDataDir,
  project,
  projectFlow: { github, repository },
}, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1424, height: 900 });
  const created = await page.request.post(
    `${workspaceURL}/api/commands/${issueCommands.create.name}`,
    {
      data: {
        channelId: project.channelId,
        title: "Reconnect before switching",
        body: "Switch to this Issue from a Mac without Git credentials.",
      },
    },
  );
  expect(created.status()).toBe(200);
  const issue = issueCommands.create.output.parse(await created.json());

  const env = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!env.has(key)) env.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  setEnv("WORK_SYSTEM_LOCAL_DATA_DIR", join(workspaceDataDir, "git-device"));
  setEnv("GIT_CONFIG_COUNT", "1");
  setEnv("GIT_CONFIG_KEY_0", "url.git@github.com:.insteadOf");
  setEnv("GIT_CONFIG_VALUE_0", "https://github.com/");
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const session = accountCommands.getSession.output.parse(
      await (
        await page.request.post(
          `${workspaceURL}/api/commands/${accountCommands.getSession.name}`,
          { data: {} },
        )
      ).json(),
    );
    const cookies = await page.context().cookies(workspaceURL);
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    });
    const grant = await runtime.parent({
      type: "folder",
      path: repository.worktree,
    });
    await runtime.command("local.connectFolder", {
      ...grant,
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
    });
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    await page.addInitScript((discovery) => {
      if (window === window.top)
        Object.defineProperty(window, "workSystemLocal", {
          value: { discovery: async () => discovery },
        });
    }, sidecar.discovery);
    await page.goto(`${workspaceURL}/#/channel/${project.channelId}`);
    const home = page.getByRole("navigation", { name: "Home", exact: true });
    await home.getByText("Issues", { exact: true }).click();
    const row = page
      .locator('[data-slot="issue-row"]')
      .filter({ hasText: issue.identifier });
    // Set from the Issue row menu, clear from the project's Home menu.
    const setCurrent = {
      async click() {
        await row.click({ button: "right" });
        await page
          .getByRole("menuitem", { name: /Set as current issue/ })
          .click();
      },
    };
    const clearCurrent = {
      async click() {
        await home
          .getByText("Project flow", { exact: true })
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Clear current issue" })
          .click();
      },
    };
    await expect(row).toBeVisible();

    // 1. GitHub refuses the app's Git command: the Connect Dialog opens, and
    // after the member connects again the same switch runs once more.
    const setCalls: string[] = [];
    let connected = false;
    await page.route("**/api/commands/local.setCurrentIssue", (route) => {
      setCalls.push(route.request().postData() ?? "");
      return !connected
        ? refuse(
            route,
            403,
            "github_authorization_failed",
            "Reconnect your GitHub account and try again.",
          )
        : route.continue();
    });
    await setCurrent.click();
    const connect = page.getByRole("dialog", {
      name: "Connect your GitHub account",
    });
    await expect(connect).toBeVisible();
    await capture(page, connect, "connect-on-auth-failure", info);
    await connect.getByRole("button", { name: "Cancel" }).click();
    await expect(connect).toBeHidden();
    expect(setCalls).toHaveLength(1);
    await expect(
      page.getByText(`Couldn't switch to ${issue.identifier}.`),
    ).toHaveCount(0);
    await setCurrent.click();
    await expect(connect).toBeVisible();
    // Keep the OAuth popup off the real github.com; the stand-in GitHub
    // answers the code exchange.
    await page
      .context()
      .route("https://github.com/**", (route) =>
        route.fulfill({ contentType: "text/html", body: "<p>GitHub</p>" }),
      );
    const opened = page.waitForEvent("popup");
    const authorized = page.waitForResponse((response) =>
      response.url().endsWith("/api/commands/projects.github.authorize"),
    );
    await connect.getByRole("button", { name: "Connect GitHub" }).click();
    const popup = await opened;
    const { url: authorizeURL } = (await (await authorized).json()) as {
      url: string;
    };
    const authorize = new URL(authorizeURL).searchParams;
    const challenge = authorize.get("code_challenge");
    if (!challenge) throw new Error("Missing OAuth challenge");
    const callback = new URL("/github/callback", workspaceURL);
    callback.searchParams.set("state", authorize.get("state") ?? "");
    callback.searchParams.set("code", github.code("author", challenge));
    connected = true;
    expect((await page.request.get(callback.href)).ok()).toBe(true);
    await expect(connect).toBeHidden();
    const switchedToast = page.getByText(`Switched to ${issue.identifier}`);
    await expect(switchedToast).toBeVisible();
    expect(setCalls).toHaveLength(3);
    expect(setCalls[2]).toBe(setCalls[0]);
    await capture(page, switchedToast, "switched-toast", info);
    await popup.close().catch(() => undefined);
    await page.unroute("**/api/commands/local.setCurrentIssue");

    // 2. BR-04 step 6 and BR-07 warnings after a switch.
    const clearRoute = "**/api/commands/local.clearCurrentIssue";
    await page.route(clearRoute, (route) =>
      route.fulfill({
        json: {
          diverged: true,
          warning: "Couldn't restore your saved changes on main.",
        },
      }),
    );
    await clearCurrent.click();
    const restoreWarning = page.getByText(
      "Couldn't restore your saved changes on main.",
    );
    await expect(
      page.getByText("Your branch and origin have diverged."),
    ).toBeVisible();
    await expect(restoreWarning).toBeVisible();
    await capture(page, restoreWarning, "switch-warnings", info);
    await page.unroute(clearRoute);

    // 3. A Git failure without the Dialog is a toast (P-257).
    await page.route(clearRoute, (route) =>
      refuse(route, 409, "git_failed", gitPrompt),
    );
    await clearCurrent.click();
    const failedToast = page.getByText("Couldn't switch to main.");
    await expect(failedToast).toBeVisible();
    await expect(page.getByText(gitPrompt)).toBeVisible();
    await capture(page, failedToast, "switch-failed-toast", info);

    // 4. With the changes Dialog open the failure stays in the Dialog.
    await writeFile(join(repository.worktree, "README.md"), "Edited\n");
    await clearCurrent.click();
    const dialog = page.getByRole("dialog", { name: /Switch to main/ });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /^Switch/ }).click();
    await expect(dialog.getByText("Couldn't switch to main.")).toBeVisible();
    await expect(dialog.getByText(gitPrompt)).toBeVisible();
    await capture(page, dialog, "switch-failed-dialog", info);
    expect(await readFile(join(repository.worktree, "README.md"), "utf8")).toBe(
      "Edited\n",
    );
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
