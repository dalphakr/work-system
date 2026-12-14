import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Browser,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { LocalError, listen } from "../../local/src/http.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { layoutKey } from "../src/features/account/shell-storage";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  gate,
} from "./loading-feedback";
import { pasteFile } from "./paste-file";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";

const widths = [1424, 710, 480] as const;
type Endpoint = Awaited<ReturnType<typeof listen>>;
type RunRead = {
  thread: { body: string };
  runs: { state: string; error: string | null }[];
};

/** A device bound to the owner's session, with the fixture Codex registered and exposed to the page. */
async function deviceAgent({
  browser,
  workspaceURL,
  modelProvider,
  env,
  beforeCommand,
}: {
  browser: Browser;
  workspaceURL: string;
  modelProvider: Parameters<typeof setupAccounts>[2];
  env: Record<string, string>;
  beforeCommand?: (name: string) => Promise<void>;
}) {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
  });
  const previous = Object.fromEntries(
    Object.keys(env).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, env);
  const runtime = new Runtime();
  let endpoint: Endpoint | undefined;
  const close = async () => {
    await owner.close();
    await member.close();
    if (endpoint) {
      endpoint.server.closeAllConnections();
      await new Promise<void>((resolve) =>
        endpoint?.server.close(() => resolve()),
      );
    }
    await runtime.shutdown();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const session = await invoke(page.request, accountCommands.getSession, {});
    const registration = {
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
    };
    await runtime.parent({
      type: "bind",
      accountId: session.member.id,
      workspaceId: session.workspace.id,
      serverOrigin: workspaceURL,
      sessionCookie: (await owner.cookies())
        .map(({ name, value }) => `${name}=${value}`)
        .join("; "),
    });
    const connectionId = runtime.agents?.connection("codex");
    if (!connectionId) throw new Error("The device did not bind");
    const choice = { connectionId, model: "fixture-model", effort: "" };
    await runtime.command("local.agent.registrations.add", {
      ...registration,
      agent: {
        ...choice,
        harness: "codex",
        alias: "Fixture",
        prefix: "Codex",
        efforts: [],
      },
    });
    await runtime.command("local.agent.registrations.select", {
      ...registration,
      ...choice,
    });
    const starts: { threadId: string; runId: string }[] = [];
    endpoint = await listen(workspaceURL, async (name, input) => {
      await beforeCommand?.(name);
      const result = await runtime.command(name, input);
      if (
        name === "local.agent.start" &&
        result &&
        typeof result === "object" &&
        "threadId" in result &&
        "runId" in result &&
        typeof result.threadId === "string" &&
        typeof result.runId === "string"
      )
        starts.push({ threadId: result.threadId, runId: result.runId });
      return result;
    });
    await page.addInitScript((discovery) => {
      Object.assign(window, {
        workSystemLocal: { discovery: async () => discovery },
      });
    }, endpoint.discovery);
    // A layout handed over in sessionStorage replaces the stored one on the next load only.
    await page.addInitScript(
      (key) => {
        if (window.top !== window) return;
        const next = sessionStorage.getItem("next-layout");
        if (!next) return;
        sessionStorage.removeItem("next-layout");
        localStorage.setItem(key, next);
      },
      layoutKey(session.workspace.id, session.member.id),
    );
    const read = async (threadId: string) =>
      (await runtime.command("local.agent.read", {
        ...registration,
        threadId,
      })) as RunRead;
    return {
      owner,
      member,
      page,
      runtime,
      starts,
      read,
      registration,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Opens the default channel; "/" lands on the New tab screen. */
async function openGeneral(page: Page) {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Home", exact: true })
    .getByRole("button", { name: "general", exact: true })
    .click();
  await expect(page.locator('[data-slot="composer"]').first()).toBeVisible();
}

async function sendAgentPrompt(page: Page, prompt: string) {
  const composer = page.locator('[data-slot="composer"]').first();
  await composer
    .locator('[data-slot="composer-input"] [contenteditable="true"]')
    .click();
  await composer.getByRole("tab", { name: "Write with AI" }).click();
  await composer
    .locator('[data-slot="composer-input"] [contenteditable="true"]')
    .fill(prompt);
  await composer.getByRole("button", { name: "Send", exact: true }).click();
}

/** Opens the agent reply's status disclosure if it is folded. */
async function openStatus(scope: Locator) {
  const trigger = scope
    .locator('[data-slot="agent-reply-status"] button[aria-expanded]')
    .first();
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("aria-expanded")) === "false")
    await trigger.click();
}

async function seedLayout(page: Page, threadId: string, withDrawer = true) {
  const entry = { kind: "thread", id: threadId, title: "Agent run", scroll: 0 };
  const frame = (id: string) => ({ id, entries: [entry], index: 0 });
  const state = {
    frames: {
      left: frame("left"),
      ...(withDrawer && { drawer: frame("drawer") }),
      float: frame("float"),
    },
    tabs: [{ id: "main", panes: ["left"], selected: "left", ratio: 0.5 }],
    active: "main",
    focus: "left",
    floating: ["float"],
    dialog: null,
    drawers: withDrawer ? { left: "drawer" } : {},
    visits: [],
    closed: [],
    collapsed: true,
    app: "home",
  };
  await page.evaluate(
    (value) => sessionStorage.setItem("next-layout", value),
    JSON.stringify(state),
  );
  // Reloading a #/thread address would open that thread in a new selected tab.
  await page.goto("/");
  await expect(page.locator('[data-frame="left"]')).toBeVisible();
}

// A visible locator can still be clipped by the tab or by its own overflow.
async function checkApprovalLayout(scope: Locator) {
  await expect(scope.getByText("Waiting for diff…").first()).toBeVisible();
  await expect(scope.locator('[data-slot="line-changes"]:visible')).toHaveCount(
    0,
  );
  const composer = scope.locator('[data-slot="composer"]').first();
  await expect(
    composer.getByRole("button", { name: "Stop", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      composer
        .locator(
          '[data-slot="composer-request-notice"], [data-slot="composer-prompt-status"], [data-slot="composer-toolbar"]',
        )
        .evaluateAll((nodes) =>
          nodes.every((node) => {
            const { left, right } = node.getBoundingClientRect();
            return (
              left >= 0 &&
              right <= window.innerWidth &&
              node.scrollWidth <= node.clientWidth
            );
          }),
        ),
    )
    .toBe(true);
}

// The notice is normally absent when the approval card is in view.
async function checkRequestLink(scope: Locator, path: string) {
  const toggle = scope
    .locator('[data-slot="agent-reply-status"] button[aria-expanded]')
    .first();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  const notice = scope.getByRole("button", { name: /View request/ });
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => notice.evaluate((node) => node.scrollWidth <= node.clientWidth))
    .toBe(true);
  await scope.page().screenshot({ path, animations: "disabled" });
  await notice.click();
  await expect(
    scope.locator('[data-slot="agent-request"]').first(),
  ).toBeInViewport();
}

test("04 3-6, 3-7, 3-9, 3-13 and 13-9: a device run's screens in the main frame, Drawer and floating tab", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const device = await deviceAgent({
    browser,
    workspaceURL,
    modelProvider,
    env: {
      WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
      WORK_SYSTEM_CODEX_PATH: fileURLToPath(
        new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
      ),
      WS_FIXTURE_SETTINGS: "1",
      WS_FIXTURE_PLAN: "default",
      WS_FIXTURE_RUN_SCREENS: "1",
    },
  });
  const { page, starts, read, runtime } = device;
  const receipt: Record<string, unknown> = {};
  try {
    await openGeneral(page);
    await sendAgentPrompt(page, "Update the notes.");
    await expect.poll(() => starts.length).toBe(1);
    const run = starts[0];
    receipt.run = run;
    await expect
      .poll(async () => (await read(run.threadId)).runs.at(-1)?.state)
      .toBe("waiting_approval");

    // 3-13: the feed row of the agent thread carries the run state.
    // The root body is still being written, so the row is found by its link.
    const row = page
      .locator('[data-slot="thread-row"]')
      .filter({ has: page.locator(`a[href$="/thread/${run.threadId}"]`) })
      .first();
    await expect(row.getByText("Needs approval")).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(row.getByText("Needs approval")).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`3-13-feed-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1424, height: 920 });

    // Scrolling the main thread retracts an open Drawer over the capture for 300ms.
    // Measure the main frame on its own, then open the same run in the Drawer.
    await seedLayout(page, run.threadId, false);
    const left = page.locator('[data-frame="left"]');
    const drawer = page.locator('[data-slot="drawer-tab"]');
    const floating = page.locator('[data-slot="floating-tab-dialog"]');

    // 3-6 and 3-7 in the main frame at each width.
    await openStatus(left);
    const group = left.getByText("Explored the workspace").first();
    await expect(group).toBeVisible();
    await expect(left.getByText("3 commands").first()).toBeVisible();
    await expect(left.getByText("Waiting for diff…").first()).toBeVisible();
    await group.click();
    await expect(left.getByText("rg -n TODO src").first()).toBeVisible();
    const context = left.getByText("Context", { exact: true }).first();
    await expect(context).toBeVisible();
    await context.click();
    await expect(
      left.getByText(/Recent threads|context\.md|Update the notes\./).first(),
    ).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(drawer).toHaveCount(0);
      await checkApprovalLayout(left);
      await page.screenshot({
        path: info.outputPath(`3-6-3-7-main-${width}.png`),
      });
    }
    await checkRequestLink(
      left,
      info.outputPath("3-6-3-7-main-request-480.png"),
    );
    await page.setViewportSize({ width: 1424, height: 920 });

    // The same run in the Drawer.
    await seedLayout(page, run.threadId);
    await expect(drawer).toBeVisible();
    await openStatus(drawer);
    await expect(
      drawer.getByText("Explored the workspace").first(),
    ).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(drawer).not.toHaveAttribute("data-retracted", "true");
      await checkApprovalLayout(drawer);
      await expect(
        drawer.getByRole("button", { name: "Close", exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await page.screenshot({
        animations: "disabled",
        path: info.outputPath(`3-6-3-7-drawer-${width}.png`),
      });
    }
    await checkRequestLink(
      drawer,
      info.outputPath("3-6-3-7-drawer-request-480.png"),
    );
    await page.setViewportSize({ width: 1424, height: 920 });
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(drawer).toHaveCount(0);

    // And in the floating tab.
    await page.getByRole("button", { name: "Agent run", exact: true }).click();
    await expect(floating).toBeVisible();
    await openStatus(floating);
    await expect(
      floating.getByText("Explored the workspace").first(),
    ).toBeVisible();
    await checkApprovalLayout(floating);
    await page.screenshot({
      path: info.outputPath("3-6-3-7-floating-1424.png"),
    });
    await checkRequestLink(
      floating,
      info.outputPath("3-6-3-7-floating-request-1424.png"),
    );
    await floating
      .getByRole("button", { name: "Minimize", exact: true })
      .click();
    await expect(floating).not.toBeVisible();

    // 3-9: an instruction sent now that the harness never confirms is Not delivered once the run stops.
    // Send now waits while the run asks for approval, so the file change is allowed first.
    // The fixture keeps the turn running after the answer.
    await openStatus(left);
    await left.getByText("Allow once", { exact: true }).first().click();
    await expect
      .poll(async () => (await read(run.threadId)).runs.at(-1)?.state)
      .toBe("running");
    const composer = left.locator('[data-slot="composer"]').first();
    await composer
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .click();
    await composer.getByRole("button", { name: "Send options" }).click();
    await page.getByRole("menuitemradio", { name: "Send now" }).click();
    await composer
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .fill("Also check the README.");
    await composer
      .getByRole("button", { name: "Send now", exact: true })
      .click();
    // The harness fixture never answers turn/steer, so the instruction stays unconfirmed
    // and the composer keeps it while the send is pending.
    await expect(
      composer.getByRole("button", { name: "Send now", exact: true }),
    ).toBeDisabled();
    await left
      .locator('[data-slot="agent-reply"]')
      .getByRole("button", { name: "Stop", exact: true })
      .first()
      .click();
    await expect
      .poll(async () => (await read(run.threadId)).runs.at(-1)?.state)
      .toMatch(/interrupted|completed|failed/);
    // 2-9: the stopped first run leaves the empty root with the prompt's first line.
    const rootPost = left.locator('[data-slot="root-post"]').first();
    const rootSkeleton = '[data-slot="agent-root-body-skeleton"]';
    await expect
      .poll(async () => (await read(run.threadId)).thread.body)
      .toBe("Update the notes.");
    await expect(rootPost).toContainText("Update the notes.");
    await expect(rootPost.locator(rootSkeleton)).toHaveCount(0);
    const notDelivered = left.getByText("Not delivered", { exact: true });
    await expect(notDelivered).toBeVisible();
    await expect(
      left.getByText("Also check the README.").first(),
    ).toBeVisible();
    await expect(
      left.getByRole("button", { name: "Queue next" }).first(),
    ).toBeVisible();
    // The instruction moved to the queue, so the composer is empty and shows no refusal.
    await expect(
      composer.locator('[data-slot="composer-input"] [contenteditable="true"]'),
    ).toHaveText("");
    await expect(
      left.getByText("This run can’t accept more input."),
    ).toHaveCount(0);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(notDelivered).toBeVisible();
      await expect(rootPost).toContainText("Update the notes.");
      await page.screenshot({
        path: info.outputPath(`3-9-main-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1424, height: 920 });
    receipt.notDeliveredButtons = await left
      .locator('[data-slot="composer"]')
      .first()
      .getByRole("button")
      .allInnerTexts();

    // 2-9: the root text stays after a reload, and another member reads the
    // same text once the thread is public.
    await page.reload();
    await expect(rootPost).toContainText("Update the notes.");
    await expect(page.locator(rootSkeleton)).toHaveCount(0);
    const denied = await device.member.newPage();
    const privateRead = denied.waitForResponse(
      (response) =>
        response.url().endsWith("/thread.get") &&
        response.request().postDataJSON()?.threadId === run.threadId,
    );
    await denied.goto(`/#/thread/${run.threadId}`);
    expect((await privateRead).status()).toBe(404);
    await expect(
      denied.getByText("Update the notes.", { exact: true }),
    ).toHaveCount(0);
    await denied.close();
    await left
      .getByRole("button", { name: "Make public", exact: true })
      .first()
      .click();
    const publish = page.getByRole("dialog");
    await publish
      .getByRole("button", { name: "Make public", exact: true })
      .click();
    await expect(publish).toHaveCount(0);
    const reader = await device.member.newPage();
    await reader.goto(`/#/thread/${run.threadId}`);
    const readerRoot = reader.locator('[data-slot="root-post"]').first();
    await expect(readerRoot).toContainText("Update the notes.");
    await expect(reader.locator(rootSkeleton)).toHaveCount(0);
    await reader.screenshot({ path: info.outputPath("2-9-member.png") });
    await reader.close();

    // 13-9: Sign out asks first while agent threads on this device aren't synced.
    const unsynced = (await runtime.command("local.agent.unsyncedThreads", {
      ...device.registration,
    })) as { count: number };
    receipt.unsyncedOnDevice = unsynced.count;
    if (unsynced.count === 0) {
      receipt.unsyncedRouted = true;
      await page.route(
        "**/api/commands/local.agent.unsyncedThreads",
        async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { count: 2 } });
        },
      );
    }
    const accountMenu = page.getByRole("button", {
      name: "Account menu",
      exact: true,
    });
    if (!(await accountMenu.isVisible()))
      await page.getByRole("button", { name: "Expand sidebar" }).click();
    await accountMenu.click();
    await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      /agent threads? (isn't|aren't) synced yet\. Sign out anyway\?/,
    );
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await page.screenshot({
        path: info.outputPath(`13-9-dialog-${width}.png`),
      });
    }
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    // At 480px the sidebar is an overlay. The dialog's outside click
    // dismissed it; confirm the same session can still open its menu.
    if (!(await accountMenu.isVisible()))
      await page.getByRole("button", { name: "Expand sidebar" }).click();
    await accountMenu.click();
    await expect(
      page.getByRole("menuitem", { name: "Sign out", exact: true }),
    ).toBeVisible();
  } finally {
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(receipt, null, 2),
    );
    await device.close();
  }
});

test("04 6-2: a failed device run shows the account sentence in the thread", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const device = await deviceAgent({
    browser,
    workspaceURL,
    modelProvider,
    env: {
      WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device-failure"),
      WORK_SYSTEM_CODEX_PATH: fileURLToPath(
        new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
      ),
      WS_FIXTURE_SETTINGS: "1",
      WS_FIXTURE_PLAN: "default",
      WS_FIXTURE_TURN_FAILURE: JSON.stringify("unauthorized"),
    },
  });
  const { page, starts, read } = device;
  try {
    await openGeneral(page);
    await sendAgentPrompt(page, "Write a note.");
    await expect.poll(() => starts.length).toBe(1);
    const run = starts[0];
    await expect
      .poll(async () => (await read(run.threadId)).runs.at(-1)?.error)
      .toBe("Sign in to Codex and try again.");
    await seedLayout(page, run.threadId);
    const left = page.locator('[data-frame="left"]');
    const drawer = page.locator('[data-slot="drawer-tab"]');
    const sentence = "Sign in to Codex and try again.";
    await expect(left.getByText(sentence).first()).toBeVisible();
    await expect(left.getByText("raw harness failure")).toHaveCount(0);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(left.getByText(sentence).first()).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`6-2-main-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1424, height: 920 });
    await expect(drawer.getByText(sentence).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath("6-2-drawer-1424.png") });
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Agent run", exact: true }).click();
    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await expect(floating.getByText(sentence).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath("6-2-floating-1424.png") });
  } finally {
    await device.close();
  }
});

test("Agent Activity shows Stop in progress, keeps the run status and allows retry", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const fail = gate();
  const allow = gate();
  let attempts = 0;
  const device = await deviceAgent({
    browser,
    workspaceURL,
    modelProvider,
    env: {
      WORK_SYSTEM_LOCAL_DATA_DIR: join(
        workspaceDataDir,
        "device-activity-stop",
      ),
      WORK_SYSTEM_CODEX_PATH: fileURLToPath(
        new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
      ),
      WS_FIXTURE_SETTINGS: "1",
      WS_FIXTURE_PLAN: "default",
      WS_FIXTURE_RUN_SCREENS: "1",
    },
    async beforeCommand(name) {
      if (name !== "local.agent.stop") return;
      if (++attempts === 1) {
        await fail.wait;
        throw new LocalError("internal", "QA could not stop the run.", 500);
      }
      await allow.wait;
    },
  });
  const { page, starts, read } = device;
  try {
    await openGeneral(page);
    await sendAgentPrompt(page, "Update the notes.");
    await expect.poll(() => starts.length).toBe(1);
    const run = starts[0];
    await expect
      .poll(async () => (await read(run.threadId)).runs.at(-1)?.state)
      .toBe("waiting_approval");
    await page.getByRole("button", { name: "AI Models & Agents" }).click();
    await page.getByRole("button", { name: /^Activity(?:\s|$)/ }).click();
    const activity = page.locator('[data-slot="agent-activity-screen"]');
    const row = activity.locator('[data-slot="agent-run"]');
    // This run waits for approval before producing the first root title.
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-state", "waiting_approval");
    await expect(
      row.getByRole("button", { name: "Update the notes.", exact: true }),
    ).toBeVisible();
    const stop = row.getByRole("button", {
      name: /^Stop Update the notes\. .+/,
    });
    const progress = row.getByRole("button", { name: "Stopping…" });
    await clickClock(stop);
    const first = await expectVisibleAt(progress);
    await expect(progress).toBeDisabled();
    await expect(row).toHaveAttribute("data-state", "waiting_approval");
    fail.release();
    const failed = await expectVisibleAt(
      page.getByText("Couldn't stop this run.", { exact: true }),
    );
    await expect(stop).toBeEnabled();
    await clickClock(stop);
    const retryFirst = await expectVisibleAt(progress);
    await captureWidths(page, info, "agent-activity-stopping");
    allow.release();
    const complete = await expectVisibleAt(
      row.and(page.locator('[data-state="interrupted"]')),
    );
    await expect(progress).toHaveCount(0);
    expect(attempts).toBe(2);
    console.log(
      JSON.stringify({
        flow: "agent-activity-stop",
        first,
        failed,
        retryFirst,
        complete,
      }),
    );
  } finally {
    fail.release();
    allow.release();
    await device.close();
  }
});

test("device attachments survive Write transitions, restored drafts, comments and queued prompts", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const gate = Promise.withResolvers<void>();
  const device = await deviceAgent({
    browser,
    workspaceURL,
    modelProvider,
    env: {
      WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "attachment-device"),
      WORK_SYSTEM_CODEX_PATH: fileURLToPath(
        new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
      ),
      WS_FIXTURE_SETTINGS: "1",
      WS_FIXTURE_PLAN: "default",
      WS_FIXTURE_RUN_SCREENS: "1",
    },
    beforeCommand: async (name) => {
      if (name === "local.agent.attachment.upload") await gate.promise;
    },
  });
  const { page, starts, read, runtime, registration } = device;
  const sql = await fixtureDatabase(workspaceDataDir);
  const uploads: string[] = [];
  const serverCalls: string[] = [];
  let prompt = "";
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith("/local.agent.start")
    )
      prompt = request.postDataJSON().prompt;
    if (!request.url().startsWith(workspaceURL) || request.method() !== "POST")
      return;
    serverCalls.push(request.postData() ?? "");
    if (request.url().endsWith("/attachment.upload"))
      uploads.push(request.postDataJSON().name);
  });
  const write = (scope: Locator) =>
    scope.getByRole("tab", { name: "Write", exact: true });
  const ai = (scope: Locator) =>
    scope.getByRole("tab", { name: "Write with AI" });
  const input = (scope: Locator) =>
    scope
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .first();
  const send = (scope: Locator) =>
    scope.getByRole("button", { name: "Send", exact: true });
  const card = (scope: Locator, name: string) =>
    input(scope).getByRole("button", { name: `Download ${name}` });
  const notice = (scope: Locator) =>
    scope.locator('[data-slot="composer-notice"]');
  try {
    await sql`create schema qa`;
    await sql`create table qa.notes(id integer primary key)`;
    await sql`insert into qa.notes values (1)`;
    await installRowReadGuard(sql);
    await invoke(page.request, rdbCommands.refreshStructure, {
      rdbId: registration.expectedWorkspaceId,
    });
    await invoke(page.request, c.createThread, {
      body: "Table comment",
      data_channel: {
        rdb: registration.expectedWorkspaceId,
        schema: "qa",
        table: "notes",
      },
    });
    await page.goto("/data/workspace/schemas/qa/tables/notes");
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    let drawer = page.locator('[data-slot="drawer-tab"]:visible');
    await input(drawer).click();
    await ai(drawer).click();
    await input(drawer).fill("Keep this comment");
    await pasteFile(input(drawer), "private.txt", "private bytes", false);
    await expect(
      input(drawer).locator('[data-state="uploading"]'),
    ).toBeVisible();
    await write(drawer).click();
    await expect(send(drawer)).toBeDisabled();
    gate.resolve();
    await expect(
      drawer.locator('[data-slot="composer-upload"][data-state=uploading]'),
    ).toHaveCount(0);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 920 });
      await expect(
        drawer.getByText(/only on this device|This upload expired/).first(),
      ).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`drawer-${width}.png`),
      });
    }
    await expect(notice(drawer)).toContainText("only on this device");
    await expect(card(drawer, "private.txt")).toBeVisible();
    await expect(input(drawer)).toContainText("Keep this comment");
    await input(drawer).press("Enter");
    await expect(send(drawer)).toBeDisabled();
    await page.setViewportSize({ width: 1424, height: 920 });
    await page.reload();
    // The comments URL can reload as an independent tab. Verify that the
    // same channel restores the device original there, too.
    drawer = page.locator("main").filter({ hasText: "Table comment" });
    await input(drawer).click();
    await expect(notice(drawer)).toContainText("only on this device");
    await ai(drawer).click();
    await expect(card(drawer, "private.txt")).toBeVisible();
    await expect(send(drawer)).toBeEnabled();
    await write(drawer).click();
    expect(serverCalls.join("")).not.toContain("private.txt");
    expect(uploads).toEqual([]);
    // A mixed draft can be restored even if the local store is temporarily
    // offline. A known server upload does not depend on the device probe.
    // Put the caret in the text. Clicking the center of the editor can
    // select the entire existing attachment, which a paste replaces.
    await input(drawer).click({ position: { x: 4, y: 6 } });
    await input(drawer).press("Home");
    await expect(
      input(drawer).locator(".ProseMirror-selectednode"),
    ).toHaveCount(0);
    await pasteFile(input(drawer), "posted.txt", "visible bytes", false);
    await expect(card(drawer, "posted.txt")).toBeVisible();
    await expect(send(drawer)).toBeDisabled();
    await ai(drawer).click();
    await expect(card(drawer, "private.txt")).toBeVisible();
    await expect(card(drawer, "posted.txt")).toBeVisible();
    await expect(send(drawer)).toBeEnabled();
    await write(drawer).click();
    const probe = "**/api/commands/local.agent.attachment.get";
    const privateIds = new Set<string>();
    await page.route(probe, (route) => {
      privateIds.add(route.request().postDataJSON().id);
      return route.abort();
    });
    await page.reload();
    await expect(notice(drawer)).toContainText("Couldn't check");
    await expect(card(drawer, "posted.txt")).toBeVisible();
    await expect(send(drawer)).toBeDisabled();
    expect(privateIds.size).toBe(1);
    await page.unroute(probe);
    await notice(drawer).getByRole("button", { name: "Try again" }).click();
    await expect(notice(drawer)).toContainText("only on this device");
    await expect(card(drawer, "private.txt")).toBeVisible();
    await notice(drawer).getByRole("button", { name: "Remove" }).click();
    await expect(input(drawer)).toContainText("Keep this comment");
    await expect(input(drawer)).not.toContainText("private.txt");
    await expect(card(drawer, "posted.txt")).toBeVisible();
    for (const id of privateIds) expect(serverCalls.join("")).not.toContain(id);
    await send(drawer).click();
    await expect(
      drawer
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: "Keep this comment" }),
    ).toContainText("posted.txt");
    await expect
      .poll(
        async () =>
          (
            await sql`select id from work_system_internal.thread_attachments where name='posted.txt' and thread_id is not null`
          ).length,
      )
      .toBe(1);
    const [posted] =
      await sql`select id from work_system_internal.thread_attachments where name='posted.txt'`;
    expect(
      (await invoke(page.request, c.download, { id: posted.id, offset: 0 }))
        .data,
    ).toBe(Buffer.from("visible bytes").toString("base64"));
    await expect(
      drawer
        .locator('[data-slot="thread-row"]')
        .filter({ hasText: "Keep this comment" })
        .getByRole("button", { name: "Download posted.txt" }),
    ).toBeEnabled();
    await page.screenshot({ path: info.outputPath("comment-posted.png") });
    await openGeneral(page);
    const composer = page.locator('[data-slot="composer"]').first();
    await input(composer).click();
    await ai(composer).click();
    await input(composer).fill("Read locally");
    await pasteFile(input(composer), "device.txt", "local original", false);
    await expect(card(composer, "device.txt")).toBeVisible();
    await write(composer).click();
    await expect(notice(composer)).toContainText("only on this device");
    await ai(composer).click();
    await expect(send(composer)).toBeEnabled();
    expect(uploads).toEqual(["posted.txt"]);
    expect(
      await sql`select id from work_system_internal.thread_attachments where name in ('device.txt','private.txt')`,
    ).toHaveLength(0);
    await send(composer).click();
    await expect.poll(() => starts.length).toBe(1);
    const threadId = starts[0].threadId;
    await expect
      .poll(async () => (await read(threadId)).runs.at(-1)?.state)
      .toBe("waiting_approval");
    const body = prompt;
    const id = /attachment:\/\/([\da-f-]{36})/i.exec(body)?.[1];
    expect(id).toBeTruthy();
    expect(body).toContain("Read locally");
    expect(
      await runtime.command("local.agent.attachment.read", {
        ...registration,
        id,
        offset: 0,
      }),
    ).toMatchObject({ data: Buffer.from("local original").toString("base64") });
    await page.goto(`/#/thread/${threadId}`);
    const resume = page.locator('[data-slot="composer"]:visible').last();
    await input(resume).fill("Next request");
    await pasteFile(input(resume), "queue.txt", "queued bytes", false);
    await expect(card(resume, "queue.txt")).toBeVisible();
    await resume
      .getByRole("button", { name: "Queue next", exact: true })
      .click();
    const edit = resume
      .getByRole("list", { name: "Queued prompts" })
      .getByRole("listitem")
      .first()
      .getByRole("button", { name: "Edit", exact: true });
    await expect(edit).toBeVisible();
    await input(resume).fill("Other draft");
    await pasteFile(input(resume), "draft.txt", "draft bytes", false);
    await expect(card(resume, "draft.txt")).toBeVisible();
    await edit.click();
    await expect(card(resume, "queue.txt")).toBeVisible();
    await page.screenshot({ path: info.outputPath("queued-edit.png") });
    await page
      .getByRole("button", { name: "Cancel", exact: true })
      .last()
      .click();
    await expect(input(resume)).toContainText("Other draft");
    await expect(card(resume, "draft.txt")).toBeVisible();
    await page.screenshot({ path: info.outputPath("restored.png") });
  } finally {
    gate.resolve();
    await sql.end();
    await device.close();
  }
});
