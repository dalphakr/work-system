import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import { appCreation } from "@work-system/protocol/projects";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test.use({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a fixture dependency list.
  serverEnv: async ({}, use) => {
    const owner = { login: "rereading-fixture", type: "User", id: 124 };
    const app = { id: 89, slug: "rereading-app", name: "Rereading App", owner };
    const installation = {
      id: 78,
      app_id: 89,
      account: owner,
      repository_selection: "all",
      suspended_at: null,
    };
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const github = createServer((req, res) => {
      if (req.url === "/app-manifests/code/conversions") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            ...app,
            client_id: "fixture",
            client_secret: "fixture",
            pem: privateKey.export({ type: "pkcs8", format: "pem" }),
          }),
        );
      } else if (
        req.url === "/app" ||
        req.url === "/app/installations/78" ||
        req.url === "/users/rereading-fixture/installation"
      ) {
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(req.url === "/app" ? app : installation));
      } else res.writeHead(404).end();
    });
    github.listen(0, "127.0.0.1");
    try {
      await once(github, "listening");
      const address = github.address();
      if (!address || typeof address === "string")
        throw Error("Missing fixture address.");
      await use({
        WORK_SYSTEM_E2E_GITHUB_URL: `http://127.0.0.1:${address.port}`,
        NODE_OPTIONS:
          "--import " +
          new URL(
            "../../../tests/e2e/project-flow/github-fetch.mjs",
            import.meta.url,
          ).href,
      });
    } finally {
      github.closeAllConnections();
      await new Promise<void>((resolve) => github.close(() => resolve()));
    }
  },
});

// 02 Settings Dialog, P-301: a section read again after a GitHub change shows
// the Skeleton instead of the guidance of the earlier result.
test("Account GitHub shows the Skeleton while it reads the status again after the App is installed", async ({
  workspaceURL,
  page,
  playwright,
  modelProvider,
}, info) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  try {
    expect(
      (
        await owner.post("/api/commands/setup.createOwner", {
          data: {
            workspaceName: "Rereading workspace",
            name: "Owner",
            email: "owner@example.test",
            password: randomUUID(),
          },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await owner.post("/api/commands/workspace_model.set", {
          data: {
            baseUrl: modelProvider.url,
            modelId: "integration-model",
            alias: "Test",
            apiKey: modelProvider.key,
          },
        })
      ).status(),
    ).toBe(200);
    const begin = await invoke(owner, appCreation.begin, {
      organization: "",
      workspaceName: "Rereading workspace",
    });
    await invoke(owner, appCreation.created, {
      state: new URL(begin.url).searchParams.get("state"),
      code: "code",
    });
    await page.context().addCookies((await owner.storageState()).cookies);
    await page.goto(workspaceURL);
    await page.getByRole("button", { name: "Workspace menu" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const sections = dialog
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "GitHub", exact: true });
    const account = sections.first();
    const workspace = sections.last();
    const expectGitHubHeader = async (group: "Account" | "Workspace") => {
      const section = dialog.getByRole("region", {
        name: `${group} › GitHub`,
        exact: true,
      });
      const header = section.locator(":scope > header");
      await expect(
        header.getByRole("heading", { level: 2, name: "GitHub", exact: true }),
      ).toBeVisible();
      const context = header.getByText(group, { exact: true });
      if ((page.viewportSize()?.width ?? 1424) < 768) {
        await expect(context).toBeVisible();
        await expect(section).toBeFocused();
      } else {
        await expect(context).toBeHidden();
      }
    };
    const setupGuide = page.getByText("Set up GitHub first.", { exact: true });
    const skeleton = page.locator('[data-slot="github-settings-skeleton"]');
    const connect = page.getByRole("button", {
      name: "Connect GitHub",
      exact: true,
    });

    // Before installation the account section asks the owner to set up GitHub.
    await account.click();
    await expectGitHubHeader("Account");
    await expect(setupGuide).toBeVisible();
    await expect(connect).toBeDisabled();

    await workspace.click();
    await expectGitHubHeader("Workspace");
    const panel = page.locator('[data-slot="workspace-github-settings"]');
    const install = panel.getByRole("button", {
      name: "Install on GitHub",
      exact: true,
    });
    const verified = page.waitForResponse((r) =>
      r.url().endsWith("/projects.github.installApp"),
    );
    await install.click();
    expect((await verified).status()).toBe(200);
    await expect(
      panel.getByText("Installed on rereading-fixture", { exact: true }),
    ).toBeVisible();

    // Hold the next status reads so the cached "not set up" result would show.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/commands/projects.github.status",
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await account.click();
    await expect(skeleton).toBeVisible();
    await expect(setupGuide).toHaveCount(0);
    await expect(connect).toHaveCount(0);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: info.outputPath(`rereading-${width}.png`),
      });
    }
    release();
    await expect(connect).toBeEnabled();
    await expect(setupGuide).toHaveCount(0);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      if (width < 768) {
        await dialog.getByRole("button", { name: "Back to Settings" }).click();
        await expect(account).toHaveAttribute("aria-current", "page");
        await expect(account).toBeFocused();
        await account.click();
        await expect(connect).toBeEnabled();
      }
      await expectGitHubHeader("Account");
      await page.screenshot({
        path: info.outputPath(`installed-${width}.png`),
      });
    }
    await dialog.getByRole("button", { name: "Back to Settings" }).click();
    await workspace.click();
    await expectGitHubHeader("Workspace");
    await expect(panel).toBeVisible();
  } finally {
    await owner.dispose();
  }
});
