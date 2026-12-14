import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { openSession } from "./device-data-session";
import { chooseOpenPlacement } from "./open-placement-menu";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const EVIDENCE_DIR = process.env.DESIGN_WIRING_EVIDENCE_DIR;

async function saveShot(page: Page, info: TestInfo, name: string) {
  if (EVIDENCE_DIR) {
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await page.screenshot({
      path: join(EVIDENCE_DIR, name),
      animations: "disabled",
    });
    return;
  }
  await page.screenshot({
    path: info.outputPath(name),
    animations: "disabled",
  });
}

test("WorkspaceMenuContent registration rows and UpdateServerAddressDialogContent preserve A-63 flow", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const activeOrigin = workspaceURL;

    await owner.addInitScript(
      ({ origin }) => {
        const calls = {
          updateAddress: [] as Array<{ address: string }>,
          openAddWorkspace: [] as string[],
        };
        (
          window as unknown as {
            __addressBridgeCalls: typeof calls;
          }
        ).__addressBridgeCalls = calls;

        window.addEventListener("work-system:workspace-unread-ready", (evt) => {
          const detail = (
            evt as CustomEvent<{
              origin: string;
              workspaceId: string;
              memberId: string;
            }>
          ).detail;
          if (!detail) return;
          window.dispatchEvent(
            new CustomEvent("work-system:workspace-unread", {
              detail: {
                active: detail,
                registrations: [
                  {
                    origin: detail.origin,
                    workspaceId: detail.workspaceId,
                    memberId: detail.memberId,
                    workspaceName: "Acme Workspace",
                    memberEmail: "owner@example.test",
                    notifications: 0,
                    signedIn: true,
                    hasServerIdentity: true,
                  },
                  {
                    origin: "https://staging.example.test",
                    workspaceId: "ws-signed-out",
                    memberId: "m-signed-out",
                    workspaceName: "Staging Workspace",
                    memberEmail: "staging@example.test",
                    notifications: 2,
                    signedIn: false,
                    hasServerIdentity: true,
                  },
                ],
              },
            }),
          );
        });

        Object.defineProperty(window, "workSystemWorkspaces", {
          configurable: true,
          value: {
            origin,
            manage: async () => {},
            select: async () => {},
            countLocalWork: async () => ({
              dataChanges: 0,
              agentThreads: 0,
            }),
            remove: async () => {},
            updateAddress: async (_reg: unknown, newAddress: string) => {
              calls.updateAddress.push({ address: newAddress });
              if (newAddress.includes("wrong.example.test")) {
                return {
                  ok: false,
                  code: "identity_mismatch",
                  reason: "That address belongs to a different server.",
                };
              }
              return { ok: true, origin: newAddress, sessionValid: true };
            },
            openAddWorkspace: async (address: string) => {
              calls.openAddWorkspace.push(address);
            },
          },
        });
      },
      { origin: activeOrigin },
    );

    const page = await owner.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto("/");

    const workspaceBtn = page.getByRole("button", { name: "Workspace menu" });
    await expect(workspaceBtn).toBeVisible({ timeout: 30_000 });
    await workspaceBtn.click();

    const menu = page.getByRole("menu");
    await expect(menu.getByText("Workspaces", { exact: true })).toBeVisible();
    const signedInRow = menu.getByRole("menuitem", {
      name: /Private conversations/,
    });
    const signedOutRow = menu.getByRole("menuitem", {
      name: /Staging Workspace/,
    });
    await expect(signedInRow).toContainText("⌃⇧1");
    await expect(signedOutRow).toContainText("Signed out");
    await expect(signedOutRow).not.toContainText("⌃⇧2");
    await saveShot(page, info, "task2-workspace-menu-1424.png");

    await signedOutRow.click({ button: "right" });
    const updateItem = page.getByRole("menuitem", {
      name: "Update server address",
      exact: true,
    });
    await expect(updateItem).toBeVisible();
    await updateItem.click();

    const dialog = page.locator('[data-slot="update-server-address-dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("staging@example.test")).toBeVisible();
    await expect(
      dialog.getByText("https://staging.example.test"),
    ).toBeVisible();

    const addressInput = dialog.getByLabel("New address", { exact: true });
    await addressInput.fill("https://wrong.example.test");
    await dialog
      .getByRole("button", { name: "Verify address", exact: true })
      .click();

    await expect(
      dialog.getByText(
        "Couldn't verify this workspace. That address belongs to a different server.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Add a workspace", exact: true }),
    ).toBeVisible();

    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 860 });
      await saveShot(page, info, `task2-update-address-failure-${width}.png`);
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    await dialog
      .getByRole("button", { name: "Add a workspace", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    const added = await page.evaluate(
      () =>
        (
          window as unknown as {
            __addressBridgeCalls: { openAddWorkspace: string[] };
          }
        ).__addressBridgeCalls.openAddWorkspace,
    );
    expect(added).toEqual(["https://wrong.example.test"]);

    // Re-open and verify a valid matching server address succeeds and closes dialog.
    await workspaceBtn.click();
    await page
      .getByRole("menuitem", { name: /Staging Workspace/ })
      .click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Update server address", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByLabel("New address", { exact: true })
      .fill("https://moved.example.test");
    await dialog
      .getByRole("button", { name: "Verify address", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await Promise.all([owner.close(), member.close()]);
  }
});

test("model-registration connects personal Claude via browser_sign_in and formats failure reason", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const token = "test-local-token";
  let signInAttempts = 0;
  let releasePendingSignIn: (() => void) | undefined;
  let signedIn = false;

  const localServer = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type",
    );
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" }).end("{}");
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >)
      : {};
    const cmd = decodeURIComponent(
      (req.url ?? "").replace(/^\/api\/commands\//, ""),
    );

    const json = (payload: unknown) => {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify(payload));
    };

    if (cmd === "local.agent.inspect") {
      const harness = body.harness === "claude" ? "claude" : "codex";
      if (harness === "claude" && signedIn) {
        json({
          connectionId: "conn-claude-1",
          state: "ready",
          path: "/usr/local/bin/claude",
          version: "2.1.0",
          account: { email: "claude-user@example.test", planType: "Max" },
          models: [
            {
              model: "claude-sonnet-4-5",
              displayName: "Claude Sonnet 4.5",
              supportedReasoningEfforts: [],
            },
          ],
          boundModels: [],
        });
        return;
      }
      json({
        connectionId: `conn-${harness}-1`,
        state: "signed_out",
        path: `/usr/local/bin/${harness}`,
        version: "2.1.0",
        models: [],
        boundModels: [],
      });
      return;
    }

    if (cmd === "local.agent.signIn" && body.harness === "claude") {
      signInAttempts += 1;
      if (signInAttempts === 1) {
        await new Promise<void>((resolve) => {
          releasePendingSignIn = resolve;
        });
        json({
          connectionId: "conn-claude-1",
          state: "signed_out",
          signInError: "The sign-in was canceled in the browser.",
          path: "/usr/local/bin/claude",
          version: "2.1.0",
          models: [],
          boundModels: [],
        });
        return;
      }
      signedIn = true;
      json({
        connectionId: "conn-claude-1",
        state: "ready",
        path: "/usr/local/bin/claude",
        version: "2.1.0",
        account: { email: "claude-user@example.test", planType: "Max" },
        models: [
          {
            model: "claude-sonnet-4-5",
            displayName: "Claude Sonnet 4.5",
            supportedReasoningEfforts: [],
          },
        ],
        boundModels: [],
      });
      return;
    }

    if (cmd === "local.agent.cancelSignIn") {
      releasePendingSignIn?.();
      json({
        connectionId: "conn-claude-1",
        state: "signed_out",
        path: "/usr/local/bin/claude",
        version: "2.1.0",
        models: [],
        boundModels: [],
      });
      return;
    }

    json({ ok: true });
  });

  localServer.listen(0, "127.0.0.1");
  await once(localServer, "listening");
  const addr = localServer.address();
  if (!addr || typeof addr === "string") throw new Error("Missing local port");
  const localBaseUrl = `http://127.0.0.1:${addr.port}`;

  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    await owner.addInitScript(
      (discovery) => {
        Object.defineProperty(window, "workSystemLocal", {
          configurable: true,
          value: { discovery: async () => discovery },
        });
      },
      { baseUrl: localBaseUrl, token },
    );

    const page = await owner.newPage();
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto("/#/workspace-models");

    const addBtn = page
      .getByRole("button", { name: "Add model", exact: true })
      .first();
    await expect(addBtn).toBeVisible({ timeout: 30_000 });
    await addBtn.click();

    const dialog = page.getByRole("dialog", { name: "Add model", exact: true });
    await expect(dialog).toBeVisible();

    const provider = dialog.getByLabel("Provider", { exact: true });
    const workspace = dialog.getByRole("checkbox", {
      name: "Use as a workspace model",
      exact: true,
    });
    const connectBtn = dialog.getByRole("button", {
      name: "Connect",
      exact: true,
    });
    const claude = page.getByRole("option", { name: "Claude", exact: true });
    const chatGPT = page.getByRole("option", { name: "ChatGPT", exact: true });
    await expect(workspace).toBeChecked();
    await provider.click();
    await expect(chatGPT).toBeVisible();
    await expect(claude).toHaveCount(0);
    await page.keyboard.press("Escape");

    await workspace.click();
    await provider.click();
    await claude.click();
    await expect(connectBtn).toBeEnabled();
    await workspace.click();
    await expect(provider.locator('[data-slot="select-value"]')).toHaveText(
      "Select provider",
    );
    await expect(connectBtn).toBeDisabled();
    await provider.click();
    await expect(chatGPT).toBeVisible();
    await expect(claude).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(signInAttempts).toBe(0);

    // Returning to personal scope keeps the original, unconnected choice.
    await workspace.click();
    await expect(provider.locator('[data-slot="select-value"]')).toHaveText(
      "Claude",
    );
    await expect(connectBtn).toBeEnabled();
    await connectBtn.click();

    // Browser sign-in waiting state (#1266).
    await expect(
      dialog.getByText("Finish signing in to Claude in your browser.", {
        exact: true,
      }),
    ).toBeVisible();
    await saveShot(page, info, "task3-claude-browser-signin-1424.png");

    // Resolve first attempt as canceled -> verify failure message format.
    releasePendingSignIn?.();
    await expect(
      dialog.getByText(
        "Couldn't sign in to Claude Code. The sign-in was canceled in the browser.",
        { exact: true },
      ),
    ).toBeVisible();

    await expect(
      dialog.getByRole("button", { name: "Try again", exact: true }),
    ).toHaveAttribute("data-variant", "outline");
    await expect(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toHaveAttribute("data-variant", "ghost");
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 860 });
      await saveShot(page, info, `task3-claude-signin-failed-${width}.png`);
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    // Retry succeeds -> shows Claude account and model list.
    await dialog
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(
      dialog.getByText("claude-user@example.test", { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText("Claude Sonnet 4.5", { exact: true }),
    ).toBeVisible();
    await saveShot(page, info, "task3-claude-connected-1424.png");
  } finally {
    await Promise.all([owner.close(), member.close()]);
    localServer.closeAllConnections();
    await new Promise<void>((resolve) => localServer.close(() => resolve()));
  }
});

test("Edit column dialog uses ColumnDialogContent without footer overflow and saves column type changes", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, origin, author, channelId, branch, invoke }) => {
      const ctx = await browser.newContext();
      try {
        const page = await openSession(
          ctx,
          origin,
          a.state.headers,
          author.discovery,
        );
        const path = `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001`;
        await page.setViewportSize({ width: 1424, height: 900 });
        await page.goto(path);
        await page.getByRole("tab", { name: "Structure", exact: true }).click();

        await page
          .getByRole("button", { name: "note actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Edit column…", exact: true })
          .click();
        const dialog = page.locator('[data-slot="column-dialog"]');
        await expect(dialog).toBeVisible();

        // Check footer buttons stay within dialog bounds across 1424, 710, 480 (P-283 row 16).
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 860 });
          const metrics = await dialog.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const buttons = [...el.querySelectorAll("button")].map((btn) => {
              const r = btn.getBoundingClientRect();
              return {
                text: btn.textContent?.trim() ?? "",
                left: r.left,
                right: r.right,
              };
            });
            return {
              dialogLeft: box.left,
              dialogRight: box.right,
              buttons,
            };
          });
          for (const btn of metrics.buttons) {
            if (btn.text === "Cancel" || btn.text === "Save") {
              expect(btn.left).toBeGreaterThanOrEqual(metrics.dialogLeft - 1);
              expect(btn.right).toBeLessThanOrEqual(metrics.dialogRight + 1);
            }
          }
          await saveShot(page, info, `task4-edit-column-dialog-${width}.png`);
        }
        await page.setViewportSize({ width: 1424, height: 900 });

        // Change type (text -> varchar) and verify conversion description & table.alter save.
        const typeInput = dialog.getByLabel("Type", { exact: true });
        await typeInput.click();
        await page
          .getByRole("option", { name: "varchar", exact: true })
          .click();
        await expect(
          dialog.getByText(
            "Existing values will be converted. Values that can't be converted will cause an error.",
            { exact: true },
          ),
        ).toBeVisible();
        await saveShot(page, info, "task4-edit-column-type-change-1424.png");

        const alterReq = page.waitForResponse(
          (res) =>
            res.url().endsWith("/table.alter") &&
            res.request().method() === "POST",
        );
        const recReq = page.waitForResponse(
          (res) =>
            res.url().endsWith("/local.data.record") &&
            res.request().method() === "POST",
        );
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const alterRes = await alterReq;
        expect(alterRes.ok()).toBe(true);
        expect(alterRes.request().postDataJSON()).toMatchObject({
          column: "note",
          alterColumn: { type: "varchar" },
          includeTargetId: true,
        });
        expect((await recReq).ok()).toBe(true);
        await expect(dialog).toHaveCount(0);

        // Verify Structure reflects the updated type, then capture Drawer & Floating views
        // by opening a posted table link via Open in drawer / Open in floating tab.
        await expect(
          page
            .locator('[data-slot="table-structure"]')
            .getByText("character varying", { exact: true }),
        ).toBeVisible();

        await invoke(a, "thread.create", {
          channelId,
          parentThreadId: branch,
          body: `Check [web_input table](${path})`,
        });
        await page.goto(`${origin}/#/thread/${branch}`);
        const tableLink = page.getByRole("link", { name: "web_input" }).first();
        await expect(tableLink).toBeVisible({ timeout: 30_000 });

        await tableLink.click({ button: "right" });
        await chooseOpenPlacement(page, "Drawer");
        const drawer = page.locator('[data-slot="drawer-tab"]').last();
        await expect(drawer).toBeVisible();
        await drawer
          .getByRole("tab", { name: "Structure", exact: true })
          .click();
        await drawer
          .getByRole("button", { name: "label actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Edit column…", exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await saveShot(page, info, "task4-edit-column-drawer.png");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);

        await tableLink.click({ button: "right" });
        await chooseOpenPlacement(page, "Floating tab");
        const floating = page
          .locator('[data-slot="floating-tab-dialog"]')
          .last();
        await expect(floating).toBeVisible();
        await floating
          .getByRole("tab", { name: "Structure", exact: true })
          .click();
        await floating
          .getByRole("button", { name: "label actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Edit column…", exact: true })
          .click();
        await expect(dialog).toBeVisible();
        await saveShot(page, info, "task4-edit-column-floating.png");
        await dialog
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
      } finally {
        await ctx.close();
      }
    },
    { readerIsMember: true },
  );
});

test("Sign in again requires risk consent checkbox before starting server login (04 12-22)", async ({
  browser,
  workspaceURL,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const member = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const subModelId = "11111111-1111-4111-8111-111111111111";
    const loginId = "22222222-2222-4222-8222-222222222222";
    let startLoginCalls = 0;

    await page.route("**/api/commands/aiModel.list", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        models: Array<Record<string, unknown>>;
        [key: string]: unknown;
      };
      const existingOwner = body.models[0]?.ownerId ?? "owner";
      body.models.push({
        id: subModelId,
        ownerId: existingOwner,
        provider: "chatgpt",
        method: "subscription",
        scope: "workspace",
        models: [{ modelId: "gpt-5.3-codex", alias: "Codex", enabled: true }],
        baseUrl: null,
        keyLast4: "",
        monthlyLimit: null,
        defaultModelId: "gpt-5.3-codex",
        workspaceDefault: false,
        status: "needs_attention",
        reason: "signed_out",
        resumesAt: null,
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await page.route("**/api/commands/serverCodex.status", async (route) => {
      const payload = route.request().postDataJSON() as {
        aiModelId?: string;
        loginId?: string;
      };
      if (payload?.loginId === loginId) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            state: "pending",
            verificationUrl: "https://auth.openai.com/codex/device",
            userCode: "WXYZ-9876",
            installed: true,
            accountEmail: null,
            loginId,
            aiModelId: subModelId,
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          state: "signed_out",
          verificationUrl: null,
          userCode: null,
          installed: true,
          accountEmail: null,
          loginId: null,
          aiModelId: subModelId,
        }),
      });
    });

    await page.route(
      "**/api/commands/aiModel.startServerLogin",
      async (route) => {
        startLoginCalls += 1;
        expect(route.request().postDataJSON()).toEqual({
          aiModelId: subModelId,
          acceptedRisk: true,
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            state: "pending",
            verificationUrl: "https://auth.openai.com/codex/device",
            userCode: "WXYZ-9876",
            installed: true,
            accountEmail: null,
            loginId,
            aiModelId: subModelId,
          }),
        });
      },
    );

    await page.route(
      "**/api/commands/aiModel.cancelServerLogin",
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            state: "signed_out",
            verificationUrl: null,
            userCode: null,
            installed: true,
            accountEmail: null,
            loginId: null,
            aiModelId: subModelId,
          }),
        });
      },
    );

    await page.setViewportSize({ width: 1424, height: 900 });
    await page.goto("/#/workspace-models");

    const signInBtn = page
      .getByRole("button", { name: "Sign in again", exact: true })
      .first();
    await expect(signInBtn).toBeVisible({ timeout: 30_000 });
    await signInBtn.click();

    const dialog = page.getByRole("dialog", {
      name: "Sign in again",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText(
        "OpenAI's terms don't allow sharing an account with other people. OpenAI may restrict this account, and you're responsible for connecting it.",
        { exact: true },
      ),
    ).toBeVisible();
    const consentCheckbox = dialog.getByRole("checkbox", {
      name: "I understand and accept this responsibility.",
      exact: true,
    });
    const connectBtn = dialog.getByRole("button", {
      name: "Connect",
      exact: true,
    });
    const description = dialog.locator('[data-slot="dialog-description"]');
    await expect(description).toContainText("Workspace ChatGPT subscription");
    await expect(description).toContainText("Codex");
    await expect(description).toContainText("gpt-5.3-codex");
    await expect(consentCheckbox).not.toBeChecked();
    await expect(connectBtn).toBeDisabled();
    await expect(connectBtn).toHaveAttribute("data-variant", "secondary");
    expect(startLoginCalls).toBe(0);

    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 860 });
      await saveShot(page, info, `task6-sign-in-again-consent-${width}.png`);
    }
    await page.setViewportSize({ width: 1424, height: 900 });

    await consentCheckbox.click();
    await expect(consentCheckbox).toBeChecked();
    await expect(connectBtn).toBeEnabled();
    await expect(connectBtn).toHaveAttribute("data-variant", "default");
    expect(startLoginCalls).toBe(0);

    await connectBtn.click();
    await expect(dialog.getByText("WXYZ-9876", { exact: true })).toBeVisible();
    expect(startLoginCalls).toBe(1);
    await saveShot(page, info, "task6-sign-in-again-device-code-1424.png");

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await Promise.all([owner.close(), member.close()]);
  }
});
