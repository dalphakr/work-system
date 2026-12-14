import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Locator } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { contextCommands } from "@work-system/protocol/context";
import { conversationCommands } from "@work-system/protocol/conversations";
import { serverCodexCommands } from "@work-system/protocol/server-codex";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test.use({
  serverCodexPath: fileURLToPath(
    new URL("../../server/test/server-codex.fixture.mjs", import.meta.url),
  ),
});

test("Workspace subscription starts and registers only after consent", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  try {
    const client = owner.request;
    await invoke(client, accountCommands.createOwner, {
      workspaceName: "Subscription consent",
      name: "Owner",
      email: "owner@example.test",
      password: randomUUID(),
    });
    const page = await owner.newPage();
    const startPath = "/api/commands/aiModel.startServerLogin";
    const createPath = "/api/commands/aiModel.create";
    const starts: unknown[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(startPath))
        starts.push(request.postDataJSON());
    });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Add a workspace model" }),
    ).toBeVisible();
    const setupConsent = page.getByRole("checkbox", {
      name: "I understand and accept this responsibility.",
    });
    const setupConnect = page.getByRole("button", {
      name: "Connect",
      exact: true,
    });
    await expect(setupConsent).toBeVisible();
    await setupConsent.click();
    await setupConnect.click();
    await expect(page.getByText("TEST-ONLY", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(setupConsent).not.toBeChecked();
    await expect(setupConnect).toBeDisabled();
    expect(starts).toEqual([{ acceptedRisk: true }]);
    starts.length = 0;

    await invoke(client, aiModelCommands.create, {
      provider: "compatible",
      scope: "workspace",
      method: "api_key",
      apiKey: modelProvider.key,
      baseUrl: modelProvider.url,
      monthlyLimit: 1000,
      models: [{ modelId: "integration-model", alias: "Endpoint" }],
    });
    await page.goto("/#/workspace-models");
    await page.reload();
    const openAdd = () =>
      page
        .locator(".ws-pane:visible header")
        .getByRole("button", { name: "Add model", exact: true })
        .click();
    await openAdd();
    const dialog = page.getByRole("dialog", { name: "Add model" });
    const consent = dialog.getByRole("checkbox", {
      name: "I understand and accept this responsibility.",
    });
    const connect = dialog.getByRole("button", {
      name: "Connect",
      exact: true,
    });
    await expect(consent).toBeVisible();
    await expect(connect).toBeDisabled();
    await consent.focus();
    await page.keyboard.press("Enter");
    expect(starts).toEqual([]);
    await page.screenshot({ path: info.outputPath("consent-unchecked.png") });
    await consent.click();
    await expect(connect).toBeEnabled();
    expect(starts).toEqual([]);

    const [start] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith(startPath)),
      connect.click(),
    ]);
    expect(start.status()).toBe(200);
    const { loginId } = serverCodexCommands.startServerLogin.output.parse(
      await start.json(),
    );
    if (!loginId) throw Error("Expected a pending device login.");
    await expect(dialog.getByText("TEST-ONLY", { exact: true })).toBeVisible();

    await page.reload();
    await openAdd();
    await expect(dialog.getByText("TEST-ONLY", { exact: true })).toBeVisible();
    expect(starts).toEqual([{ acceptedRisk: true }]);
    await writeFile(
      join(
        workspaceDataDir,
        "server-codex",
        "subscriptions",
        loginId,
        "credentials",
        "fixture-login",
      ),
      "confirmed",
    );
    const alias = dialog.getByRole("textbox", {
      name: "Alias for Server test",
    });
    await expect(alias).toBeVisible();
    await alias.fill("Consented subscription");
    const [create] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith(createPath)),
      dialog.getByRole("button", { name: "Add", exact: true }).click(),
    ]);
    expect(create.status()).toBe(200);
    expect(create.request().postDataJSON()).toMatchObject({
      loginId,
      acceptedRisk: true,
      scope: "workspace",
      method: "subscription",
    });
    await expect(dialog).toBeHidden();
    const { models } = await invoke(client, aiModelCommands.list, {});
    expect(models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "subscription",
          models: expect.arrayContaining([
            expect.objectContaining({ alias: "Consented subscription" }),
          ]),
        }),
      ]),
    );
  } finally {
    await owner.close();
  }
});

test("Models shows quota windows from a completed server Codex job", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  try {
    const client = owner.request;
    await invoke(client, accountCommands.createOwner, {
      workspaceName: "Limits",
      name: "Owner",
      email: "owner@example.test",
      password: randomUUID(),
    });
    const login = await invoke(client, serverCodexCommands.startServerLogin, {
      acceptedRisk: true,
    });
    if (!login.loginId) throw Error("Expected a pending device login.");
    await writeFile(
      join(
        workspaceDataDir,
        "server-codex",
        "subscriptions",
        login.loginId,
        "credentials",
        "fixture-login",
      ),
      "confirmed",
    );
    await expect
      .poll(
        async () =>
          (
            await invoke(client, serverCodexCommands.status, {
              loginId: login.loginId,
            })
          ).state,
      )
      .toBe("signed_in");
    const model = await invoke(client, aiModelCommands.create, {
      scope: "workspace",
      method: "subscription",
      provider: "chatgpt",
      loginId: login.loginId,
      acceptedRisk: true,
      models: [{ modelId: "server-fixture", alias: "Quota fixture" }],
    });
    const channel = await invoke(client, conversationCommands.createChannel, {
      name: "quota-test",
    });
    await invoke(client, conversationCommands.createThread, {
      channelId: channel.id,
      body: "Quota window observation",
    });
    const page = await owner.newPage();
    await page.goto("/#/workspace-models");
    const card = page.locator('[data-slot="ai-model-card"]:visible').first();
    async function expand(card: Locator) {
      const toggle = card.getByRole("button", { name: /^Models of / });
      if ((await toggle.getAttribute("aria-expanded")) !== "true")
        await toggle.click();
    }
    await expand(card);
    await expect(
      card.getByText("Not available", { exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("before-first-read.png") });
    await expect(
      (await invoke(client, contextCommands.refresh, { channelId: channel.id }))
        .state,
    ).toBe("ready");
    await expect(card.getByText("83% used", { exact: true })).toBeVisible();
    await expect(card.getByText("64% used", { exact: true })).toBeVisible();
    await expect(card.getByText(/83% used · Resets/)).toBeVisible();
    const usage = await invoke(client, aiModelCommands.listUsage, {
      aiModelId: model.id,
      groupBy: "purpose",
    });
    expect(usage.records[0]).toMatchObject({
      purpose: "channel_context",
      memberId: model.ownerId,
      inputTokens: 4,
      outputTokens: 2,
    });
    await page
      .getByRole("button", { name: "Collapse sidebar", exact: true })
      .click();
    async function capture(area: string, card: Locator) {
      await expand(card);
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(card.getByText("83% used", { exact: true })).toBeVisible();
        const window = card.getByText(/83% used · Resets/);
        await window.scrollIntoViewIfNeeded();
        await expect(window).toBeInViewport();
        await expect(
          card.getByText("64% used", { exact: true }),
        ).toBeInViewport();
        await page.screenshot({
          animations: "disabled",
          path: info.outputPath(area + "-" + width + ".png"),
        });
      }
      await page.setViewportSize({ width: 1424, height: 900 });
    }
    await capture("main", card);
    await page
      .locator(".ws-top .ws-tab")
      .filter({ hasText: "Models" })
      .first()
      .getByRole("button")
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to floating tab" }).click();
    const floating = page.locator('[data-slot="floating-tab-dialog"]:visible');
    await capture("floating", floating.locator('[data-slot="ai-model-card"]'));
    const tab = page
      .getByRole("toolbar", { name: "Floating tabs" })
      .locator(".ws-tab")
      .getByRole("button")
      .first();
    await tab.click();
    await expect(floating).toBeHidden();
    const pane = page.locator(".ws-pane:visible").first();
    const target = await pane.boundingBox();
    const source = await tab.boundingBox();
    if (!target || !source) throw Error("Missing tab or main pane");
    await page.mouse.move(
      source.x + source.width / 2,
      source.y + source.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      target.x + target.width * 0.995,
      target.y + target.height / 2,
      { steps: 18 },
    );
    await page.mouse.up();
    await capture(
      "drawer",
      page.locator(
        '[data-slot="drawer-tab"]:visible [data-slot="ai-model-card"]',
      ),
    );
  } finally {
    await owner.close();
  }
});

test("the personal subscription card uses its own device binding and only reported limits", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  try {
    await invoke(owner.request, accountCommands.createOwner, {
      name: "Owner",
      workspaceName: "Device limits",
      email: "owner@example.test",
      password: randomUUID(),
    });
    await invoke(owner.request, aiModelCommands.create, {
      provider: "compatible",
      scope: "workspace",
      method: "api_key",
      apiKey: modelProvider.key,
      baseUrl: modelProvider.url,
      monthlyLimit: 1000,
      models: [{ modelId: "integration-model", alias: "Endpoint" }],
    });
    const personal = await invoke(owner.request, aiModelCommands.create, {
      provider: "chatgpt",
      scope: "personal",
      method: "subscription",
      models: [{ modelId: "fixture", alias: "My model" }],
    });
    await invoke(owner.request, aiModelCommands.create, {
      provider: "claude",
      scope: "personal",
      method: "subscription",
      models: [{ modelId: "fixture-claude", alias: "My other model" }],
    });
    await owner.addInitScript((baseUrl) => {
      Object.defineProperty(window, "workSystemLocal", {
        value: { discovery: async () => ({ baseUrl, token: "fixture" }) },
      });
    }, workspaceURL);
    const page = await owner.newPage();
    await page.route("**/api/commands/local.agent.inspect", (route) => {
      const { harness, includeLimits } = route.request().postDataJSON();
      const codex = harness === "codex";
      return route.fulfill({
        json: {
          state: "ready",
          account: { email: "owner@example.test" },
          boundModels: codex ? [{ aiModelId: personal.id }] : [],
          accountWindows:
            codex && includeLimits
              ? [
                  {
                    limitId: "codex",
                    limitName: null,
                    window: "primary",
                    windowDurationMins: 300,
                    usedPercent: 91,
                    observedAt: new Date().toISOString(),
                  },
                ]
              : [],
        },
      });
    });
    await page.goto("/#/workspace-models");
    for (const [name, summary] of [
      ["ChatGPT", "91% used"],
      ["Claude", "Not available"],
      ["OpenAI compatible", "0 tokens"],
    ]) {
      const toggle = page.getByRole("button", {
        name: "Models of " + name,
        exact: true,
      });
      const card = page
        .locator('[data-slot="ai-model-card"]')
        .filter({ has: toggle });
      await expect(toggle).toBeVisible();
      if ((await toggle.getAttribute("aria-expanded")) !== "true")
        await toggle.click();
      await expect(
        card.getByText(summary, { exact: true }).last(),
      ).toBeVisible();
      if (name === "OpenAI compatible")
        await expect(card.getByText("1,000", { exact: true })).toBeVisible();
      if (name === "Claude")
        await expect(card.getByText(/% used/)).toHaveCount(0);
    }
    await page.screenshot({
      path: info.outputPath("personal-and-endpoint.png"),
    });
  } finally {
    await owner.close();
  }
});
