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
    const owner = { login: "personal-fixture", type: "User", id: 123 };
    const app = { id: 88, slug: "personal-app", name: "Personal App", owner };
    const installation = {
      id: 77,
      app_id: 88,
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
        req.url === "/app/installations/77" ||
        req.url === "/users/personal-fixture/installation"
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

test("Workspace settings recovers a previously installed personal GitHub App", async ({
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
            workspaceName: "Personal workspace",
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
      workspaceName: "Personal workspace",
    });
    await invoke(owner, appCreation.created, {
      state: new URL(begin.url).searchParams.get("state"),
      code: "code",
    });
    await page.context().addCookies((await owner.storageState()).cookies);
    await page.goto(workspaceURL);
    await page.getByRole("button", { name: "Workspace menu" }).click();
    await page.getByRole("menuitem", { name: "Workspace settings" }).click();
    await page
      .getByRole("button", { name: "GitHub", exact: true })
      .last()
      .click();
    const panel = page.locator('[data-slot="workspace-github-settings"]');
    const install = panel.getByRole("button", {
      name: "Install on GitHub",
      exact: true,
    });
    await expect(install).toBeEnabled();
    await page.screenshot({ path: info.outputPath("registered.png") });
    const verified = page.waitForResponse((r) =>
      r.url().endsWith("/projects.github.installApp"),
    );
    await install.click();
    expect((await verified).status()).toBe(200);
    await expect(
      panel.getByText("Installed on personal-fixture", { exact: true }),
    ).toBeVisible();
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: info.outputPath(`installed-${width}.png`),
      });
    }
  } finally {
    await owner.dispose();
  }
});
