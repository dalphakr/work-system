import { once } from "node:events";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { loadServerIdentity } from "../../server/src/server-identity.ts";
import { connect, tablet } from "./host";

test.skip(!process.env.PAD_TEST_HOST, "Build the Swift iPad test host first.");

// Give the same isolated command fixture a second address and simulate a
// disconnected workspace without taking down the iPad's own HTTP transport.
async function workspaceAddress(target: string, directory: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target))
    throw Error("Expected loopback.");
  const identity = loadServerIdentity(directory);
  let origin = "";
  let online = true;
  const server = createServer((req, res) => {
    if (!online) return res.destroy();
    const path = req.url ?? "/";
    if (path.startsWith("/.well-known/")) {
      const url = new URL(path, origin);
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify(
          url.pathname.endsWith("/proof")
            ? identity.proof(origin, url.searchParams.get("nonce") ?? "")
            : identity.identity,
        ),
      );
    }
    if (!path.startsWith("/api/commands/")) return res.writeHead(404).end();
    const forward = request(
      target + path,
      {
        method: "POST",
        headers: { ...req.headers, host: new URL(target).host, origin: target },
      },
      (reply) => {
        res.writeHead(reply.statusCode ?? 500, reply.headers);
        reply.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    req.pipe(forward);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test address.");
  origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    setOnline(value: boolean) {
      online = value;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function capture(page: Page, info: TestInfo, name: string) {
  if (!process.env.PAD_RECOVERY_CAPTURE) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    // WebKit dispatches the color-scheme change before painting the new tokens.
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations === 1)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await page.screenshot({
    path: info.outputPath(`${name}.png`),
    animations: "disabled",
  });
}

test("a mounted server form releases the native opening view even if WebKit stops drawing frames", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let next = 0;
    const pending = new Map<number, FrameRequestCallback>();
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      pending.set(++next, callback);
      return next;
    };
    window.cancelAnimationFrame = (id) => {
      pending.delete(id);
    };
    window.addEventListener(
      "resume-frames",
      () => {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
        for (const callback of pending.values()) request(callback);
        pending.clear();
      },
      { once: true },
    );
  });
  const host = await tablet(page);
  try {
    await expect(page.getByLabel("Server address")).toBeAttached();
    await expect.poll(host.entrySignals).toBe(1);
    await page.evaluate(async () => {
      window.dispatchEvent(new Event("resume-frames"));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    expect(host.entrySignals()).toBe(1);
    await expect(page.getByLabel("Server address")).toBeVisible();
  } finally {
    await host.close();
  }
});

test("a silent local registration read offers a retry without restarting the app", async ({
  page,
}, info) => {
  // Simulate a live HTTP listener with an unanswered request, not a refusal.
  await page.route("**/__ipad/registrations", () => {}, { times: 1 });
  const host = await tablet(page);
  try {
    await expect(page.getByText("Opening workspace…")).toBeVisible();
    expect(host.entrySignals()).toBe(0);
    await expect(page.getByText("Couldn't load saved workspaces.")).toBeVisible(
      {
        timeout: 16000,
      },
    );
    await capture(page, info, "registration-timeout");
    await expect.poll(host.entrySignals).toBe(1);
    await page.getByRole("button", { name: "Try again" }).tap();
    await expect(page.getByLabel("Server address")).toBeVisible();
    expect(host.entrySignals()).toBe(1);
  } finally {
    await host.close();
  }
});

test("a stalled cold session read preserves the saved account and permits retry", async ({
  page,
  scenario,
}, info) => {
  const host = await tablet(page);
  try {
    await connect(page, scenario);
    await page.route("**/api/commands/me.get", () => {}, { times: 1 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("Opening workspace…")).toBeVisible();
    const previous = page
      .getByRole("listitem")
      .filter({ hasText: scenario.email });
    await expect(previous).toContainText("Couldn't reach this server.", {
      timeout: 35000,
    });
    await capture(page, info, "session-timeout");
    await previous.getByRole("button", { name: "Try again" }).tap();
    await expect(
      page.getByText("discussion", { exact: true }).first(),
    ).toBeVisible({
      timeout: 25000,
    });
    await expect(page.getByText("Opening workspace…")).toHaveCount(0);
  } finally {
    await host.close();
  }
});

test("an unreadable list can be retried before adding the first workspace", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 710, height: 650 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.route("**/__ipad/registrations", (route) => route.abort(), {
    times: 1,
  });
  const host = await tablet(page);
  try {
    await expect(
      page.getByText("Couldn't load saved workspaces."),
    ).toBeVisible();
    await capture(page, info, "list-error-710-dark");
    await page.getByRole("button", { name: "Try again" }).tap();
    await expect(page.getByLabel("Server address")).toBeVisible();
    await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);
  } finally {
    await host.close();
  }
});

test("account recovery preserves the shell, verifies moves and retries only the failed registration", async ({
  page,
  scenario,
}, info) => {
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const host = await tablet(page);
  const first = await workspaceAddress(
    scenario.origin,
    join(host.work, "source"),
  );
  const next = await workspaceAddress(
    scenario.origin,
    join(host.work, "source"),
  );
  const other = await workspaceAddress(
    scenario.origin,
    join(host.work, "separate"),
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  const menu = button("Workspace menu");
  const list = page.getByRole("navigation", { name: "Saved workspaces" });
  const owner = list.getByRole("listitem").filter({ hasText: scenario.email });
  const guest = list
    .getByRole("listitem")
    .filter({ hasText: scenario.peerEmail });
  const more = (email: string) =>
    button(`More options for Northwind, ${email}`);
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  const address = page.getByLabel("New address", { exact: true });
  const dialog = page.getByRole("dialog", { name: "Update server address" });
  const removal = page.getByRole("alertdialog");
  const current = async () => {
    const response = await page.request.post(
      `${host.origin}/__ipad/registrations`,
      { data: {}, headers: { origin: host.origin } },
    );
    return (await response.json()).value;
  };
  try {
    await connect(page, { ...scenario, origin: first.origin });
    await expect
      .poll(async () => (await current()).registrations[0]?.hasServerIdentity)
      .toBe(true);
    await page.getByText("discussion", { exact: true }).first().tap();
    const shell = await page.locator(".ws-shell").first().elementHandle();
    await menu.tap();
    await item("Add workspace").tap();
    await expect(page.getByLabel("Server address")).toBeEmpty();
    await page.getByLabel("Server address").focus();
    await page.keyboard.press("Meta+k");
    await button("Back").tap();
    await expect(
      page.getByText("Redesign the client dashboard").first(),
    ).toBeVisible();
    expect(await shell.evaluate((el) => el.isConnected)).toBe(true);
    await menu.tap();
    await item("Add workspace").tap();
    await connect(page, {
      origin: first.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await button("Account menu").first().tap();
    await item("Sign out").tap();
    await expect(email).toHaveValue(scenario.peerEmail);
    await expect(password).toBeEmpty();
    await expect(
      page.getByText("Your session has ended. Sign in again."),
    ).toHaveCount(0);
    await password.fill("discard on switching");
    await button("Use a different server").tap();
    await expect(guest).toContainText("Signed out");
    await expect(button("Back")).toHaveCount(0);
    await owner.getByText(scenario.email).tap();
    await expect(menu).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 1366, height: 980 });
    await menu.tap();
    await expect(item("Manage workspaces")).toBeVisible();
    await capture(page, info, "workspace-menu-1366-dark");
    await item("Manage workspaces").tap();
    await expect(owner.getByLabel("Current workspace")).toBeVisible();
    await expect(guest).toContainText("Signed out");
    await capture(page, info, "manage-1366-dark");
    await button("Back").tap();

    await menu.tap();
    first.setOnline(false);
    await page.getByRole("menuitem").filter({ hasText: "Signed out" }).tap();
    await expect(guest.getByRole("alert")).toHaveText(
      "Couldn't reach this server.",
    );
    await expect(owner.getByRole("alert")).toHaveCount(0);
    await expect(button("Back")).toHaveCount(0);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1194, height: 790 });
    await capture(page, info, "unreachable-1194");
    const selected = (await current()).active;
    const retry = guest.getByRole("button", { name: "Try again" });
    await retry.focus();
    const pending = Promise.withResolvers<void>();
    await page.route(
      "**/__ipad/choose",
      async (route) => {
        await pending.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const reload = page.waitForEvent("domcontentloaded");
    await page.keyboard.press("Enter");
    try {
      await expect(retry).toBeDisabled();
      await expect(guest.locator('button[aria-busy="true"]')).toHaveCount(1);
      await expect(button("Add a workspace")).toBeDisabled();
      await capture(page, info, "retrying-1194");
    } finally {
      pending.resolve();
    }
    await reload;
    await expect(guest.getByRole("alert")).toBeVisible();
    expect((await current()).active).toBe(selected);
    first.setOnline(true);
    await guest.getByRole("button", { name: "Try again" }).tap();
    await expect(email).toHaveValue(scenario.peerEmail);
    await expect(password).toBeEmpty();
    await expect(page.getByText(first.origin, { exact: true })).toBeVisible();
    await capture(page, info, "signed-out-1194");
    await button("Use a different server").tap();

    await more(scenario.email).tap();
    await expect(item("Update server address")).toBeVisible();
    await capture(page, info, "options-1194");
    await item("Update server address").tap();
    await expect(dialog).toContainText(scenario.email);
    await expect(dialog).toContainText(first.origin);
    await address.focus();
    await expect(address).toHaveCSS("height", "44px");
    await capture(page, info, "update-1194");
    await address.fill(other.origin);
    await address.press("Enter");
    await expect(dialog).toContainText("Couldn't verify this workspace.");
    await expect(address).toHaveValue(other.origin);
    expect((await current()).registrations[0].origin).toBe(first.origin);
    await capture(page, info, "mismatch-1194");
    await dialog.getByRole("button", { name: "Add a workspace" }).tap();
    const input = page.getByLabel("Server address");
    await expect(input).toHaveValue(other.origin);
    await capture(page, info, "prefilled-1194");
    other.setOnline(false);
    await button("Continue").tap();
    await expect(
      page.getByText(
        "Couldn't reach this server. Check the address and try again.",
      ),
    ).toBeVisible();
    await expect(input).toHaveValue(other.origin);
    await capture(page, info, "add-error-1194");
    await button("Back").tap();

    await page.emulateMedia({ colorScheme: "dark" });
    await more(scenario.email).tap();
    await item("Update server address").tap();
    await address.fill(other.origin);
    await page.setViewportSize({ width: 480, height: 423 });
    await address.press("Enter");
    await expect(dialog).toContainText(
      "Couldn't reach the new server address.",
    );
    const footer = dialog.locator('[data-slot="dialog-footer"]');
    await expect(address).toBeInViewport({ ratio: 1 });
    await expect(footer).toBeInViewport({ ratio: 1 });
    await expect(address).toHaveCSS("font-size", "16px");
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCSS(
      "height",
      "44px",
    );
    for (const [width, height] of [
      [480, 423],
      [710, 490],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(dialog.getByText(/Your sign-in isn't sent/)).toBeInViewport({
        ratio: 1,
      });
      await expect(address).toBeInViewport({ ratio: 1 });
      await expect(address).toHaveCSS("height", "44px");
      for (const control of await footer.getByRole("button").all()) {
        await expect(control).toBeInViewport({ ratio: 1 });
        await expect(control).toHaveCSS("height", "44px");
      }
      await expect
        .poll(() =>
          dialog.evaluate((el) => {
            const body = el.querySelector('[data-slot="dialog-body"]');
            const field = el.querySelector('[data-slot="field"]');
            const footer = el.querySelector('[data-slot="dialog-footer"]');
            if (!body || !field || !footer) return false;
            const box = field.getBoundingClientRect();
            return (
              box.top >= body.getBoundingClientRect().top - 1 &&
              box.bottom <= footer.getBoundingClientRect().top + 1 &&
              el.scrollWidth <= el.clientWidth &&
              footer.scrollWidth <= footer.clientWidth
            );
          }),
        )
        .toBe(true);
      await capture(page, info, `keyboard-${width}-dark`);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(more(scenario.email)).toBeFocused();
    await more(scenario.email).tap();
    await item("Update server address").tap();
    await address.fill(next.origin);
    await button("Verify address").tap();
    await expect(owner).toContainText(next.origin);
    await expect(guest).toContainText(first.origin);
    await expect(owner.getByRole("button").first()).toBeFocused();
    expect((await current()).active).toBe(selected);
    await page.setViewportSize({ width: 480, height: 710 });
    await capture(page, info, "updated-480-dark");
    await owner.getByText(scenario.email).tap();
    await expect(email).toHaveValue(scenario.email);
    await expect(password).toBeEmpty();
    await expect(
      page.getByText("Your session has ended. Sign in again."),
    ).toBeVisible();
    await page.setViewportSize({ width: 834, height: 1150 });
    await page.emulateMedia({ colorScheme: "light" });
    await capture(page, info, "expired-834");
    await button("Use a different server").tap();

    await more(scenario.peerEmail).tap();
    await item("Remove from this app").tap();
    await expect(removal).toContainText(scenario.peerEmail);
    await expect(removal).toContainText(first.origin);
    await expect(button("Remove from this app")).toBeEnabled();
    await capture(page, info, "remove-834");
    await button("Remove from this app").tap();
    await expect(guest).toHaveCount(0);
    await expect(owner).toBeVisible();
    await owner.getByText(scenario.email).tap();
    await expect(email).toHaveValue(scenario.email);
    await page.setViewportSize({ width: 1194, height: 790 });
    await password.fill(scenario.password);
    await button("Sign in").tap();
    await expect(menu).toBeVisible();
    const registered = (await current()).registrations[0];
    const scope = {
      expectedMemberId: scenario.memberId,
      expectedWorkspaceId: registered.workspaceId,
    };
    const journal = async (data: object = {}) => {
      const response = await page.request.post(
        `${host.origin}/__ipad/journal`,
        {
          data: { ...scope, ...data },
          headers: { origin: host.origin },
        },
      );
      expect(response.status()).toBe(200);
      return (await response.json()).value;
    };
    const change = (count: number, expectedRevision: string | null) =>
      journal({
        expectedRevision,
        value: {
          ...scope,
          version: 1,
          rows: Array.from({ length: count }, (_, i) => ({
            change: { amount: i + 10 },
          })),
        },
      });
    const before = await change(2, (await journal()).revision);
    await menu.tap();
    await item("Manage workspaces").tap();
    await page.route("**/__ipad/registration/work", (route) => route.abort(), {
      times: 1,
    });
    await more(scenario.email).tap();
    await item("Remove from this app").tap();
    const remove = button("Remove from this app");
    await expect(removal).toContainText(
      "Couldn't check this device for local changes.",
    );
    await expect(remove).toBeDisabled();
    await capture(page, info, "count-error-1194");
    await removal.getByRole("button", { name: "Try again" }).tap();
    await expect(removal).toContainText("2 local data changes");
    await expect(remove).toBeEnabled();
    await capture(page, info, "remove-1194");
    const latest = await change(3, before.revision);
    await remove.tap();
    await expect(removal).toContainText("The count changed. Check it again.");
    await expect(removal).toContainText("3 local data changes");
    expect((await journal()).revision).toBe(latest.revision);
    expect((await current()).active).toBe(registered.id);
    await page.setViewportSize({ width: 834, height: 1150 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(remove).toBeInViewport({ ratio: 1 });
    await capture(page, info, "count-changed-834-dark");
    await remove.tap();
    await expect(page.getByLabel("Server address")).toBeEmpty();
    await expect(button("Back")).toHaveCount(0);
    await page.setViewportSize({ width: 480, height: 667 });
    await page.emulateMedia({ colorScheme: "light" });
    await capture(page, info, "last-480");
    expect((await current()).registrations).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    first.close();
    other.close();
    next.close();
    await host.close();
  }
});

test.describe("local account navigation", () => {
  // The second server has no owner. Its setup code stays on that server.
  test.use({ serverEnv: { WORK_SYSTEM_INTEGRATED: "1" } });

  test("setup and sign-in can leave the wrong server offline and repick a saved account", async ({
    page,
    scenario,
    workspaceURL,
  }, info) => {
    test.setTimeout(150_000);
    page.setDefaultTimeout(12000);
    const host = await tablet(page);
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const address = page.getByLabel("Server address");
    const menu = button("Workspace menu");
    const saved = page.getByRole("navigation", { name: "Saved workspaces" });
    const setup = page.getByRole("heading", { name: "Set up your workspace" });
    const account = async () => {
      const response = await page.request.post(
        `${host.origin}/__ipad/registrations`,
        {
          data: {},
          headers: { origin: host.origin },
        },
      );
      expect(response.ok()).toBe(true);
      return (await response.json()).value;
    };
    const open = async (origin: string) => {
      await address.fill(origin);
      await button("Continue").tap();
    };
    const add = async () => {
      await menu.tap();
      await page
        .getByRole("menuitem", { name: "Add workspace", exact: true })
        .tap();
    };
    const offline = async () => {
      await page.context().setOffline(true);
      await expect
        .poll(() => page.evaluate(() => navigator.onLine))
        .toBe(false);
    };
    const repick = async (id: string) => {
      await expect(saved.getByRole("listitem")).toHaveCount(1);
      await expect(saved).toContainText(scenario.email);
      await expect(saved).toContainText(scenario.origin);
      await expect(saved).not.toContainText(workspaceURL);
      await expect(button("Back")).toHaveCount(0);
      await page.context().setOffline(false);
      await saved.getByText(scenario.email).tap();
      await expect(menu).toBeVisible({ timeout: 20000 });
      expect((await account()).active).toBe(id);
    };
    const submitted: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/setup.createOwner") || path.endsWith("/auth.signIn"))
        submitted.push(path);
    });
    try {
      await open(workspaceURL);
      await expect(setup).toBeVisible();
      await expect(
        page.getByLabel("Setup code", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText(workspaceURL, { exact: true })).toBeVisible();
      await expect(button("Back")).toHaveCSS("height", "44px");
      await capture(page, info, "setup-back-1194");
      await offline();
      await button("Back").tap();
      await expect(address).toBeEmpty();
      await expect(button("Back")).toHaveCount(0);
      await page.context().setOffline(false);
      await connect(page, scenario);
      const original = await account();
      expect(original.registrations).toMatchObject([
        { memberId: scenario.memberId, signedIn: true },
      ]);
      await add();
      await open(workspaceURL);
      await expect(setup).toBeVisible();
      await page.setViewportSize({ width: 480, height: 423 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page
        .getByLabel("Workspace name", { exact: true })
        .fill("Abandoned setup");
      await offline();
      await expect(button("Back")).toBeInViewport({ ratio: 1 });
      await capture(page, info, "setup-offline-480-dark");
      await button("Back").tap();
      await expect(saved).toBeVisible();
      await page.setViewportSize({ width: 1194, height: 790 });
      await repick(original.active);

      // Adding the same address is an anonymous sign-in, never a silent switch.
      await add();
      await open(scenario.origin);
      await expect(page.getByLabel("Email", { exact: true })).toBeEmpty();
      await page.getByLabel("Email", { exact: true }).fill(scenario.peerEmail);
      await offline();
      await button("Use a different server").tap();
      await repick(original.active);
      expect(submitted).toEqual(["/api/commands/auth.signIn"]);
      expect((await account()).registrations).toHaveLength(1);
    } finally {
      await page.context().setOffline(false);
      await host.close();
    }
  });
});
