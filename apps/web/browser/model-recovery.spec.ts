import { randomUUID } from "node:crypto";
import { expect, type WebSocketRoute } from "@playwright/test";
import { accountCommands as account } from "@work-system/protocol/account";
import { aiModelCommands as models } from "@work-system/protocol/ai-model";
import { modelCommands } from "@work-system/protocol/workspace-model";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test("workspace model recovery appears for Owner and Admin, survives reload and clears through the model event", async ({
  browser,
  workspaceURL,
  modelProvider,
}, testInfo) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const admin = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const invite = await invoke(owner.request, account.createInvite, {
      email: "admin@example.test",
      role: "admin",
    });
    if (!invite.link) throw new Error("Missing Admin invitation.");
    await invoke(admin.request, account.acceptInvite, {
      name: "Admin",
      password: randomUUID(),
      token: new URL(invite.link).pathname.split("/").pop(),
    });
    const initial = (await invoke(owner.request, models.list, {})).default;
    if (!initial) throw Error("Missing workspace default.");
    // The provider serves a completion but no longer lists this previously saved model.
    const retired = await invoke(owner.request, modelCommands.set, {
      baseUrl: modelProvider.url,
      apiKey: modelProvider.key,
      modelId: "retired",
      alias: "Retired",
    });
    await invoke(owner.request, models.setDefault, {
      aiModelId: retired.id,
      modelId: "retired",
    });
    const pages = await Promise.all([
      owner.newPage(),
      admin.newPage(),
      member.newPage(),
    ]);
    const warning = (page: (typeof pages)[number]) =>
      page
        .getByRole("alert")
        .filter({ hasText: "The workspace model needs attention." });
    const [ownerPage, adminPage, memberPage] = pages;
    let shellSocket: WebSocketRoute | undefined;
    await ownerPage.routeWebSocket(/\/ws\?after=\d+(?:&|$)/, (route) => {
      route.connectToServer();
      shellSocket = route;
    });
    for (const page of pages) {
      await page.goto("/");
      await expect(
        page.getByRole("button", { name: "Account menu" }),
      ).toBeVisible();
      await expect(warning(page)).toHaveCount(0);
    }
    const appMenu = ownerPage.locator('[data-slot="app-menu"]');
    const windowControls = '[data-slot="window-controls"]';
    const collapse = appMenu.getByRole("button", { name: "Collapse sidebar" });
    const expand = appMenu.getByRole("button", { name: "Expand sidebar" });
    const originalToggle = await collapse.boundingBox();
    const originalMenu = await appMenu.boundingBox();
    if (!originalMenu || !originalToggle) throw Error("Missing App Menu.");
    expect(originalMenu.y).toBe(0);
    expect(originalToggle.x).toBe(84);
    await expect(appMenu.locator(windowControls)).toBeVisible();
    const positions: object[] = [
      {
        phase: "healthy",
        width: 1424,
        menu: originalMenu,
        toggle: originalToggle,
      },
    ];
    await ownerPage.screenshot({
      path: testInfo.outputPath("owner-model-healthy-1424.png"),
    });
    const lost = await invoke(owner.request, models.refresh, {
      aiModelId: retired.id,
    });
    expect(lost).toMatchObject({
      scope: "workspace",
      status: "needs_attention",
      reason: "default_model_unavailable",
      resumesAt: null,
    });
    expect(
      (await invoke(member.request, account.getInfo, {})).setup_state,
    ).toBe("ready");
    await expect(warning(ownerPage)).toBeVisible();
    await expect(warning(adminPage)).toBeVisible();
    await expect(warning(memberPage)).toHaveCount(0);
    if (!shellSocket) throw Error("Missing Owner workspace connection.");
    const refreshed = ownerPage.waitForResponse(
      (response) =>
        response.url().endsWith("/api/commands/aiModel.list") && response.ok(),
    );
    await shellSocket.close({ code: 1001, reason: "Reconnect fixture" });
    await refreshed;
    await expect(warning(ownerPage)).toBeVisible();
    // The banner takes over the native controls from both App Menu layouts.
    const ownerWarning = warning(ownerPage);
    await expect(ownerWarning).toHaveAttribute(
      "data-tauri-drag-region",
      "deep",
    );
    await expect(appMenu).toHaveAttribute("data-tauri-drag-region", "deep");
    await expect(ownerWarning.locator(windowControls)).toBeVisible();
    await expect(appMenu.locator(windowControls)).toBeHidden();
    const shell = ownerPage.locator(".ws-shell");
    const backdrop = ownerPage.getByRole("button", { name: "Dismiss sidebar" });
    for (const width of [1424, 800, 710]) {
      await ownerPage.setViewportSize({ width, height: 900 });
      if (width < 1024) {
        await expect(shell).toHaveAttribute("data-sidebar-overlay", "true");
        if (await collapse.isVisible()) await collapse.click();
        await expect(backdrop).toHaveCount(0);
        await expand.click();
        await expect(backdrop).toBeVisible();
      }
      const title = await ownerWarning
        .getByText("The workspace model needs attention.", { exact: true })
        .boundingBox();
      const banner = await ownerWarning.boundingBox();
      expect(title?.x).toBeGreaterThanOrEqual(76);
      expect(banner?.y).toBe(0);
      expect(banner?.height).toBe(44);
      for (const [mode, button] of [
        ["expanded", collapse],
        ["collapsed", expand],
      ] as const) {
        const menu = await appMenu.boundingBox();
        const toggle = await button.boundingBox();
        expect(menu?.y).toBe(44);
        expect(toggle?.x).toBe(8);
        expect(toggle?.y).toBe(originalToggle.y + 44);
        positions.push({
          phase: "warning",
          width,
          mode,
          banner,
          title,
          menu,
          toggle,
        });
        await ownerPage.screenshot({
          path: testInfo.outputPath(`owner-recovery-${mode}-${width}.png`),
        });
        await button.click();
      }
    }
    // Ordinary click targets stay separate from the window's drag surface.
    for (const [slot, x, y] of [
      ["alert", 450, 22],
      ["app-menu", 60, 66],
    ] as const) {
      expect(
        await ownerPage.evaluate(
          ({ x, y }) => {
            const target = document.elementFromPoint(x, y);
            return target?.closest("button, a, input, [role=button]")
              ? null
              : target
                  ?.closest('[data-tauri-drag-region="deep"]')
                  ?.getAttribute("data-slot");
          },
          { x, y },
        ),
      ).toBe(slot);
      await ownerPage.mouse.move(x, y);
      await ownerPage.mouse.down();
      await ownerPage.mouse.move(x + 24, y);
      await ownerPage.mouse.up();
      expect(new URL(ownerPage.url()).hash).not.toBe("#/workspace-models");
    }
    await expect(backdrop).toBeVisible();
    await ownerWarning.getByRole("button", { name: "Open models" }).click();
    await expect(ownerPage).toHaveURL(/#\/workspace-models$/);
    await expect(backdrop).toHaveCount(0);
    await expect(expand).toBeVisible();
    await expect(
      ownerPage.getByText(
        "The workspace default model is no longer available. Choose another default.",
        { exact: true },
      ),
    ).toBeVisible();
    await ownerPage.screenshot({
      path: testInfo.outputPath("owner-open-models-without-sidebar-710.png"),
    });
    await ownerPage.setViewportSize({ width: 1424, height: 900 });
    await expect(collapse).toBeVisible();
    await adminPage.reload();
    await warning(adminPage)
      .getByRole("button", { name: "Open models" })
      .click();
    await expect(adminPage).toHaveURL(/#\/workspace-models$/);
    const rowReason = adminPage.getByText(
      "The workspace default model is no longer available. Choose another default.",
      { exact: true },
    );
    await expect(rowReason).toBeVisible();
    await adminPage.screenshot({
      path: testInfo.outputPath("admin-models-row.png"),
    });
    await invoke(owner.request, models.setDefault, initial);
    const restored = await invoke(member.request, models.list, {});
    expect(
      restored.models.find((model) => model.id === retired.id),
    ).toMatchObject({ reason: null, resumesAt: null });
    await expect(warning(ownerPage)).toHaveCount(0);
    await expect(warning(adminPage)).toHaveCount(0);
    await expect(warning(memberPage)).toHaveCount(0);
    await expect(rowReason).toHaveCount(0);
    await expect(appMenu.locator(windowControls)).toBeVisible();
    expect((await appMenu.boundingBox())?.y).toBe(originalMenu.y);
    expect(await collapse.boundingBox()).toEqual(originalToggle);
    await collapse.click();
    await expect(expand).toBeVisible();
    expect(await expand.boundingBox()).toEqual(originalToggle);
    positions.push({
      phase: "recovered",
      width: 1424,
      menu: await appMenu.boundingBox(),
      toggle: await expand.boundingBox(),
    });
    await ownerPage.screenshot({
      path: testInfo.outputPath("owner-model-recovered-1424.png"),
    });
    await testInfo.attach("geometry", {
      body: JSON.stringify(positions, null, 2),
      contentType: "application/json",
    });
  } finally {
    await Promise.all([owner.close(), admin.close(), member.close()]);
  }
});
