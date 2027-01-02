import { expect } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { previewDarkTokens } from "./dark-preview";
import { captureWidths } from "./loading-feedback";

test("Add agent shows only registration choices and counts new agents", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const other = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, other.request, modelProvider);
    await owner.addInitScript((baseUrl) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => ({ baseUrl, token: "fixture" }) },
      });
    }, workspaceURL);
    const page = await owner.newPage();
    const email = "example-subscription@example.test";
    await page.route("**/api/commands/local.agent.*", (route) => {
      const command = route.request().url().split("/").at(-1);
      const { harness } = route.request().postDataJSON();
      switch (command) {
        case "local.agent.inspect":
          return route.fulfill({
            json: {
              state: harness === "codex" ? "ready" : "signed_out",
              path: "/fixture",
              account: { email },
              connectionId: harness,
              models: ["Astra", "Sol", "Terra"].map((displayName) => ({
                displayName,
                model: displayName.toLowerCase(),
                defaultReasoningEffort: "medium",
                supportedReasoningEfforts: ["low", "medium", "high"].map(
                  (reasoningEffort) => ({ reasoningEffort }),
                ),
              })),
            },
          });
        case "local.agent.registrations.get":
          return route.fulfill({ json: { agents: [], selected: null } });
        case "local.agent.workspaceFolder.get":
          return route.fulfill({
            json: { path: "/fixture", displayPath: "/fixture", custom: false },
          });
        case "local.agent.cacheStatus":
          return route.fulfill({ json: { bytes: 0 } });
        case "local.agent.projectStatus":
          return route.fulfill({ json: [] });
        default:
          return route.abort();
      }
    });
    await page.goto("/#/agents");
    await page
      .locator('[data-slot="tab-header"]:visible')
      .getByRole("button", { name: "Add agent", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Add agent" });
    const first = dialog.getByRole("checkbox", { name: "Astra", exact: true });
    await expect(first).toBeChecked();
    await expect(dialog.getByRole("combobox")).toHaveCount(1);
    await expect(dialog).not.toContainText(email);
    await expect(dialog).not.toContainText(
      /Effort|Change aliases|Agent names use/,
    );
    await first.click();
    await expect(
      dialog.getByRole("button", { name: "Add", exact: true }),
    ).toBeDisabled();
    await first.click();
    await dialog.getByRole("checkbox", { name: "Sol" }).click();
    await expect(
      dialog.getByRole("button", { name: "Add 2 agents" }),
    ).toBeEnabled();
    await captureWidths(page, info, "add-agent");
    await previewDarkTokens(page, true);
    await captureWidths(page, info, "add-agent-dark");
  } finally {
    await Promise.all([owner.close(), other.close()]);
  }
});
