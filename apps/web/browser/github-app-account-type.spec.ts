import { expect, type Page, type Request } from "@playwright/test";
import { test } from "../../../tests/e2e/workspace";
import { previewDarkTokens } from "./dark-preview";

async function openWorkspaceGitHub(page: Page) {
  await page.getByRole("button", { name: "Workspace menu" }).click();
  await page.getByRole("menuitem", { name: "Workspace settings" }).click();
  await page
    .getByRole("button", { name: "GitHub", exact: true })
    .last()
    .click();
  return page.locator('[data-slot="create-github-app"]');
}

test("Create GitHub App asks for the account type before the organization name", async ({
  workspaceURL,
  page,
  playwright,
  modelProvider,
}, info) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const opened: { url: string; manifest: boolean }[] = [];
  await page.context().route("https://github.com/**", (route) => {
    const request = route.request();
    opened.push({
      url: request.url(),
      manifest: (request.postData() ?? "").startsWith("manifest="),
    });
    return route.fulfill({ contentType: "text/html", body: "<p>GitHub</p>" });
  });
  try {
    for (const [command, data] of [
      [
        "setup.createOwner",
        {
          workspaceName: "Account type workspace",
          name: "Owner",
          email: "owner@example.test",
          password: crypto.randomUUID(),
        },
      ],
      [
        "workspace_model.set",
        {
          baseUrl: modelProvider.url,
          modelId: "integration-model",
          alias: "Test",
          apiKey: modelProvider.key,
        },
      ],
    ] as const)
      expect(
        (await owner.post(`/api/commands/${command}`, { data })).status(),
      ).toBe(200);
    await page.context().addCookies((await owner.storageState()).cookies);
    await page.goto(workspaceURL);
    const form = await openWorkspaceGitHub(page);
    const personal = form.getByRole("radio", { name: "Personal account" });
    const organization = form.getByRole("radio", { name: "Organization" });
    const name = form.getByRole("textbox", { name: "Organization name" });
    const create = form.getByRole("button", { name: "Create GitHub App" });
    const panel = page.locator('[data-slot="workspace-github-settings"]');

    await expect(personal).toBeChecked();
    await expect(name).toHaveCount(0);
    await expect(panel).not.toContainText("Leave it empty");
    await expect(panel).toContainText(
      "an App that your GitHub account or organization owns.",
    );
    await expect(panel).toContainText(
      "Install it on your GitHub account or organization",
    );
    await expect(create).toBeEnabled();
    for (const scheme of ["light", "dark"] as const) {
      await previewDarkTokens(page, scheme === "dark");
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: info.outputPath(`personal-${width}-${scheme}.png`),
        });
      }
    }
    await previewDarkTokens(page, false);
    await page.setViewportSize({ width: 1424, height: 900 });

    await organization.click();
    await expect(name).toBeVisible();
    await expect(create).toBeDisabled();
    await page.screenshot({ path: info.outputPath("organization-empty.png") });
    await name.fill("   ");
    await expect(create).toBeDisabled();
    const longName = `team-${"x".repeat(34)}`;
    await name.fill(longName);
    await expect(create).toBeEnabled();
    await page.setViewportSize({ width: 480, height: 900 });
    await page.screenshot({
      path: info.outputPath("organization-long-480.png"),
    });
    await previewDarkTokens(page, true);
    await page.screenshot({
      path: info.outputPath("organization-long-480-dark.png"),
      animations: "disabled",
    });
    await previewDarkTokens(page, false);
    await page.setViewportSize({ width: 1424, height: 900 });
    await name.fill(" teamname ");
    await personal.click();
    await expect(name).toHaveCount(0);
    await organization.click();
    await expect(name).toHaveValue(" teamname ");

    const begins: Request[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/api/commands/projects.github.beginApp"))
        begins.push(request);
    });
    async function createApp(expected: string) {
      const popup = page.context().waitForEvent("page");
      await create.click();
      const tab = await popup;
      await expect.poll(() => opened.length).toBe(begins.length);
      await expect(personal).toBeDisabled();
      await expect(organization).toBeDisabled();
      await expect(form.getByRole("button", { name: "Cancel" })).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`waiting-${begins.length}.png`),
      });
      const last = opened.at(-1);
      expect(last?.manifest).toBe(true);
      expect(new URL(last?.url ?? "").pathname).toBe(expected);
      await form.getByRole("button", { name: "Cancel" }).click();
      if (!tab.isClosed()) await tab.waitForEvent("close");
      await expect(create).toBeEnabled();
    }
    await createApp("/organizations/teamname/settings/apps/new");
    expect(begins[0]?.postDataJSON()).toEqual({
      organization: "teamname",
      workspaceName: "Account type workspace",
    });
    await personal.click();
    await createApp("/settings/apps/new");
    expect(begins[1]?.postDataJSON()).toEqual({
      organization: "",
      workspaceName: "Account type workspace",
    });

    await page.route(
      "**/api/commands/projects.github.beginApp",
      (route) =>
        route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "forbidden",
              message:
                "You need to be an owner of teamname to create a GitHub App.",
            },
          }),
        }),
      { times: 1 },
    );
    await organization.click();
    await name.fill("");
    await expect(create).toBeDisabled();
    await name.fill("teamname");
    await create.click();
    const alert = form.getByRole("alert");
    await expect(alert).toContainText("You need to be an owner of teamname");
    await name.fill("");
    await expect(
      alert.getByRole("button", { name: "Try again" }),
    ).toBeDisabled();
    await name.fill("teamname");
    await expect(
      alert.getByRole("button", { name: "Try again" }),
    ).toBeEnabled();
    await page.screenshot({ path: info.outputPath("error.png") });
  } finally {
    await owner.dispose();
  }
});
