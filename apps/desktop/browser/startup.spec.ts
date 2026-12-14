import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { build, type PreviewServer, preview } from "vite";

const root = fileURLToPath(new URL("../register", import.meta.url));
let server: PreviewServer;
let address: string;
let outDir: string;

test.beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), "workspace-startup-"));
  const config = {
    root,
    configFile: join(root, "vite.config.ts"),
    build: { outDir, emptyOutDir: true },
    preview: { host: "127.0.0.1", port: 0 },
  };
  await build(config);
  server = await preview(config);
  const bound = server.httpServer.address();
  if (!bound || typeof bound === "string") throw Error("Missing test port.");
  address = `http://127.0.0.1:${bound.port}`;
});

test.afterAll(async () => {
  if (server) await server.close();
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

const origin = "https://workspace.example.test";
const member = {
  origin,
  workspaceId: "design",
  memberId: "member",
  workspaceName: "Design",
  memberEmail: "member@example.test",
  lastUsedAt: 200,
};
const owner = {
  ...member,
  memberId: "owner",
  memberEmail: "owner@example.test",
  lastUsedAt: 100,
};
type Invoke = (name: string, args: Record<string, unknown>) => unknown;

async function launch(
  page: Page,
  invoke: Invoke,
  embeddedStatus: () => unknown = () => null,
) {
  await page.exposeFunction(
    "desktopCommand",
    (name: string, args: Record<string, unknown>) =>
      name === "embedded_status" ? embeddedStatus() : invoke(name, args),
  );
  await page.addInitScript(() => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: { invoke: Reflect.get(window, "desktopCommand") },
    });
  });
  await page.goto(address);
}

test("cold restore keeps both forms out of the first render and does not retry on focus", async ({
  page,
}) => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let attempts = 0;
  await launch(page, (name, args) => {
    if (name === "registration_list")
      return { rows: [owner, member], active: false };
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      expect(args).toEqual({ address: origin, resume: true });
      attempts++;
      return gate;
    }
    throw Error(name);
  });
  await expect.poll(() => attempts).toBe(1);
  await expect(page.getByRole("status")).toHaveText("Opening workspace…");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("textbox")).toHaveCount(0);
  finish();
  // Native hides this window before resolving connect. The menu can show it again.
  await expect(
    page.getByRole("heading", { name: "Choose a workspace" }),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(attempts).toBe(1);
});

test("denied keychain access keeps both registrations and waits for a user choice", async ({
  page,
}, info) => {
  let restores = 0;
  const selected: unknown[] = [];
  await launch(page, (name, args) => {
    if (name === "registration_list")
      return { rows: [owner, member], active: false };
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      restores++;
      // The native app serializes the automatic restore sentinel as a string.
      return Promise.reject("registration_locked");
    }
    if (name === "select_registration") {
      selected.push(args.key);
      return;
    }
    throw Error(name);
  });
  const list = page.getByRole("navigation", { name: "Saved workspaces" });
  const other = list.getByRole("button", { name: /^Design member@/ });
  await expect(page.getByRole("alert")).toContainText(
    "can't access the saved account",
  );
  await expect(
    list.getByRole("button", { name: /^Design owner@/ }),
  ).toBeEnabled();
  await expect(list.getByRole("alert")).toHaveCount(0);
  await expect(other).toBeEnabled();
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(other).toBeEnabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath(`keychain-${width}.png`) });
  }
  expect(restores).toBe(1);
  expect(selected).toEqual([]);
  await other.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(selected).toEqual([member]);
});

test("failed restore stays on the chooser until explicit add, update, removal or account selection", async ({
  page,
}, info) => {
  let attempts = 0;
  const selected: unknown[] = [];
  let rows = [owner, member];
  await launch(page, (name, args) => {
    if (name === "registration_list") return { rows, active: false };
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      attempts++;
      throw Error("unreachable");
    }
    if (name === "select_registration") {
      selected.push(args.key);
      return;
    }
    if (name === "update_server_address") {
      expect(args.key).toEqual({
        origin,
        workspaceId: owner.workspaceId,
        memberId: owner.memberId,
      });
      const moved = { ...owner, origin: String(args.newAddress) };
      rows = [moved, member];
      return { ok: true, origin: moved.origin, sessionValid: true };
    }
    if (name === "count_local_work") return { dataChanges: 0, agentThreads: 0 };
    if (name === "remove_if_unchanged") {
      rows = [member];
      return { removed: true };
    }
    throw Error(name);
  });
  await expect(page.getByRole("alert")).toContainText("Couldn't reopen");
  const list = page.getByRole("navigation", { name: "Saved workspaces" });
  await expect(list.getByRole("button")).toHaveCount(4);
  await expect(page.getByRole("textbox")).toHaveCount(0);
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 720 });
    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    );
    expect(overflows).toBe(false);
    const path = info.outputPath(`chooser-${width}.png`);
    await page.screenshot({ path });
    await info.attach(`chooser-${width}`, {
      path,
      contentType: "image/png",
    });
  }
  const options = list.getByRole("button", {
    name: "More options for Design, owner@example.test",
  });
  await options.click();
  await page.getByRole("menuitem", { name: "Update server address" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByLabel("New address").fill("https://moved.example.test");
  await page.getByRole("button", { name: "Verify address" }).click();
  await expect(list.getByText("https://moved.example.test")).toBeVisible();
  await options.click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText(owner.memberEmail);
  await expect(confirmation).toContainText("https://moved.example.test");
  await expect(confirmation).not.toContainText(member.memberEmail);
  await page.getByRole("button", { name: "Remove from this app" }).click();
  await expect(options).toHaveCount(0);
  await page.getByRole("button", { name: "Add a workspace" }).click();
  await expect(page.getByRole("textbox")).toHaveValue("");
  await page.getByRole("button", { name: "Back" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await list
    .getByRole("button", { name: /^Design member@example.test/ })
    .click();
  expect(selected).toEqual([member]);
  expect(attempts).toBe(1);
});

test("an empty registry opens Add and a cold deep link uses the most recent matching account", async ({
  page,
}) => {
  let rows = [owner, member];
  let links = [`${origin}/#/thread/qa`];
  let attempts = 0;
  const selected: unknown[] = [];
  await launch(page, (name, args) => {
    if (name === "registration_list") return { rows, active: false };
    if (name === "last_workspace") return rows.length ? origin : null;
    if (name === "take_received_addresses") return links;
    if (name === "select_registration") {
      selected.push(args);
      return;
    }
    if (name === "connect") attempts++;
    if (name === "manage_registrations") return;
    throw Error(name);
  });
  await expect.poll(() => selected.length).toBe(1);
  expect(selected[0]).toEqual({
    key: member,
    path: "/#/thread/qa",
    wait: true,
  });
  rows = [];
  links = [];
  await page.reload();
  await expect(page.getByRole("textbox")).toHaveValue("");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  links = ["https://other.example.test/#/thread/new"];
  await page.reload();
  await expect(page.getByRole("textbox")).toHaveValue(
    "https://other.example.test",
  );
  expect(attempts).toBe(0);
});

test("one saved account opens at a time, including during refresh, failure and retry", async ({
  page,
}, info) => {
  const chosen: unknown[] = [];
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const reasons = [
    { code: "unreachable", reason: "Can't reach the server." },
    { code: "server_denied", reason: "The server denied access." },
    { code: "server_timeout", reason: "The server took too long to respond." },
    {
      code: "registration_locked",
      reason:
        "This Mac can't access the saved account. Try again when keychain access is available.",
    },
    {
      code: "workspace_busy",
      reason: "A workspace operation is already in progress.",
    },
    {
      code: "workspace_save_failed",
      reason:
        "Couldn't save your current tabs. Return to the workspace to check them.",
    },
  ];
  await launch(page, async (name, args) => {
    if (name === "registration_list")
      return { rows: [owner, member], active: true };
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "select_registration") {
      chosen.push(args.key);
      if (chosen.length === 1) await gate;
      const failure = reasons[chosen.length - 1];
      if (failure) throw failure;
      return;
    }
    throw Error(name);
  });
  const list = page.getByRole("navigation");
  const first = list.getByRole("button", { name: /^Design owner@/ });
  const second = list.getByRole("button", { name: /^Design member@/ });
  await first.click();
  await expect(page.getByRole("status")).toHaveText("Opening Design…");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("work-system:registrations-changed")),
  );
  await expect(first).toHaveAttribute("aria-busy", "true");
  await expect(second).toBeDisabled();
  await expect(page.getByRole("button", { name: "Back" })).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Add a workspace" }),
  ).toBeDisabled();
  await expect(
    list.getByRole("button", { name: /More options/ }).first(),
  ).toBeDisabled();
  await second.dispatchEvent("click");
  expect(chosen).toEqual([owner]);
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 720 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`opening-${width}.png`),
    });
  }
  finish();
  for (const [index, failure] of reasons.entries()) {
    if (index) await first.click();
    await expect(page.getByRole("status")).toHaveCount(0);
    const message =
      failure.code === "registration_locked"
        ? failure.reason
        : `Couldn't open the workspace. ${failure.reason}`;
    await expect(list.getByRole("alert")).toHaveText(message);
    await expect(first).toHaveAccessibleDescription(
      new RegExp(failure.reason.replaceAll(".", "\\.")),
    );
    await expect(second).not.toHaveAccessibleDescription(message);
    await expect(second).toBeEnabled();
    if (!index)
      await page.screenshot({ path: info.outputPath("unreachable.png") });
  }
  await second.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(first).toBeEnabled();
  expect(chosen).toEqual([...reasons.map(() => owner), member]);
});

test("new registration distinguishes a server refusal from a transport failure without losing the address", async ({
  page,
}) => {
  let calls = 0;
  await launch(page, (name) => {
    if (name === "registration_list") return { rows: [], active: false };
    if (name === "last_workspace") return null;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      calls++;
      if (calls === 1)
        throw { code: "server_denied", reason: "The server denied access." };
      if (calls === 2)
        throw { code: "unreachable", reason: "Can't reach the server." };
      return;
    }
    throw Error(name);
  });
  await page.getByRole("textbox").fill(origin);
  const submit = page.getByRole("button", { name: "Continue" });
  await submit.click();
  await expect(page.getByText(/The server denied access/)).toBeVisible();
  await submit.click();
  await expect(page.getByText(/Couldn't reach this server/)).toBeVisible();
  await expect(page.getByText(/The server denied access/)).toHaveCount(0);
  await expect(page.getByRole("textbox")).toHaveValue(origin);
  await page.getByRole("textbox").fill("https://corrected.example.test");
  await expect(page.getByText(/Couldn't reach this server/)).toHaveCount(0);
  await submit.click();
  await expect.poll(() => calls).toBe(3);
});

test("an explicit Add arriving during restore wins and a stale list cannot erase saved rows", async ({
  page,
}) => {
  let finish!: () => void;
  const connecting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let slowRead: ((value: unknown) => void) | undefined;
  let reads = 0;
  let attempts = 0;
  await launch(page, (name) => {
    if (name === "registration_list") {
      if (++reads === 2)
        return new Promise((resolve) => {
          slowRead = resolve;
        });
      return { rows: [member], active: false };
    }
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      attempts++;
      return connecting;
    }
    if (name === "manage_registrations") return;
    throw Error(name);
  });
  await expect.poll(() => attempts).toBe(1);
  await page.evaluate(() =>
    Reflect.get(
      window,
      "__workSystemFillAddWorkspace",
    )("https://new.example.test"),
  );
  finish();
  await expect(page.getByRole("textbox")).toHaveValue(
    "https://new.example.test",
  );
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("work-system:registrations-changed"));
  });
  await expect.poll(() => reads).toBe(3);
  slowRead?.({ rows: [], active: false });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(
    page.getByRole("button", { name: /^Design member@example.test/ }),
  ).toBeVisible();
  expect(attempts).toBe(1);
});

test("a failed built-in start can retry and open this Mac without a saved registration", async ({
  page,
}) => {
  let ready = false;
  const connections: Record<string, unknown>[] = [];
  await launch(
    page,
    (name, args) => {
      if (name === "registration_list") return { rows: [], active: false };
      if (name === "take_received_addresses") return [];
      if (name === "last_workspace" || name === "embedded_origin")
        return origin;
      if (name === "embedded_retry") {
        ready = true;
        return;
      }
      if (name === "connect") {
        connections.push(args);
        return;
      }
      throw Error(name);
    },
    () =>
      ready
        ? { state: "ready" }
        : { state: "failed", reason: "The built-in server didn't start." },
  );
  await expect(page.getByRole("alert").first()).toContainText(
    "Server status: Error",
  );
  await expect(
    page.getByRole("button", { name: "View server log" }),
  ).toBeVisible();
  expect(connections).toHaveLength(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => connections.length).toBe(1);
  expect(connections[0]).toEqual({ address: origin, resume: true });
  await page.getByRole("button", { name: "Open this Mac's workspace" }).click();
  await expect.poll(() => connections.length).toBe(2);
  expect(connections[1]).toEqual({ address: origin });
});

test("a unique restore failure stays with that account and address verification can re-enter Add", async ({
  page,
}) => {
  const replacement = "https://new.example.test";
  const addresses: unknown[] = [];
  await launch(page, (name, args) => {
    if (name === "registration_list")
      return {
        rows: [owner, { ...member, origin: "https://other.example.test" }],
        active: false,
      };
    if (name === "last_workspace") return origin;
    if (name === "take_received_addresses") return [];
    if (name === "connect") {
      addresses.push(args.address);
      if (args.resume) throw Error("unreachable");
      return;
    }
    if (name === "update_server_address")
      return {
        ok: false,
        code: "identity_mismatch",
        reason: "Different server.",
      };
    throw Error(name);
  });
  const row = page.getByRole("listitem").filter({ hasText: owner.memberEmail });
  await expect(row.getByRole("alert")).toContainText("Couldn't reopen");
  await row.getByRole("button", { name: /More options/ }).click();
  await page.getByRole("menuitem", { name: "Update server address" }).click();
  await page.getByLabel("New address").fill(replacement);
  await page.getByRole("button", { name: "Verify address" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Different server/)).toBeVisible();
  await dialog.getByRole("button", { name: "Add a workspace" }).click();
  await expect(page.getByRole("textbox")).toHaveValue(replacement);
  await expect(page.getByText(/Couldn't reopen/)).toHaveCount(0);
  expect(addresses).toEqual([origin]);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => addresses).toEqual([origin, replacement]);
});
