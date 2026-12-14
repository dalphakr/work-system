import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";

test.skip(
  !existsSync(new URL("../../desktop/native/host-proof.mjs", import.meta.url)),
  "This test runs on integration branches, which include the embedded server code (P-248).",
);

const previous = "https://previous.workspace.test";
test.use({
  serverEnv: async ({ workspaceDataDir }, use) => {
    await writeFile(
      join(workspaceDataDir, "shared-address.json"),
      JSON.stringify({ publicAddress: previous }),
    );
    execFileSync(
      "openssl",
      [
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-x509",
        "-days",
        "1",
        "-subj",
        "/CN=share.workspace.test",
        "-addext",
        "subjectAltName=DNS:share.workspace.test",
        "-keyout",
        join(workspaceDataDir, "gateway.key"),
        "-out",
        join(workspaceDataDir, "gateway.crt"),
      ],
      { stdio: "ignore" },
    );
    await use({
      WORK_SYSTEM_INTEGRATED: "1",
      NODE_EXTRA_CA_CERTS: join(workspaceDataDir, "gateway.crt"),
      NODE_OPTIONS:
        "--import " +
        new URL(
          "../../../apps/server/test/network-loopback.fixture.mjs",
          import.meta.url,
        ).href,
    });
  },
});

async function hostRegistration(
  browser: Browser,
  upstream: string,
  slot: string,
  proof: string,
) {
  const { gateway } = await import("../../desktop/native/gateway.mjs");
  const { webHostTickets } = await import(
    "../../desktop/native/host-proof.mjs"
  );
  const tickets = webHostTickets(proof);
  const host = await gateway(
    new URL(upstream),
    fileURLToPath(new URL("../dist", import.meta.url)),
    async () => null,
    () => {},
    slot,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
    tickets.headers,
  );
  const context = await browser.newContext({
    baseURL: host.origin,
    permissions: ["clipboard-read", "clipboard-write"],
    extraHTTPHeaders: { origin: host.origin },
  });
  // Chromium substitutes only the native invoke. The gateway owns the boot proof.
  await context.exposeBinding(
    "issueHostTicket",
    ({ frame, page }, command: string) => {
      if (
        frame !== page.mainFrame() ||
        new URL(frame.url()).origin !== host.origin
      )
        throw Error("Inactive registration");
      return tickets.issue(command);
    },
  );
  await context.addInitScript(
    ({ origin, upstream }) => {
      if (window !== window.top || location.origin !== origin) return;
      const binding = Reflect.get(window, "issueHostTicket");
      Object.defineProperty(window, "workSystemWorkspaces", {
        value: {
          origin: upstream,
          isIntegratedServer: true,
          async hostRequestHeaders(command: string) {
            if (
              ![
                "server.getInfo",
                "setup.createOwner",
                "server.getNetworkSettings",
                "server.setPublicAddress",
              ].includes(command)
            )
              return {};
            return { "x-work-system-host-ticket": await binding(command) };
          },
        },
      });
    },
    { origin: host.origin, upstream },
  );
  return {
    context,
    ticket: (command: string) => ({
      "x-work-system-host-ticket": tickets.issue(command),
    }),
    async close() {
      try {
        await context.close();
      } finally {
        host.close();
      }
    },
  };
}
test("only the integrated Owner can check, save and copy a new workspace address", async ({
  workspaceURL,
  hostBootProof,
  workspaceDataDir,
  browser,
  modelProvider,
}, info) => {
  const { port } = new URL(workspaceURL);
  if (!Number(port) || workspaceURL !== `http://127.0.0.1:${port}`)
    throw Error("Expected an HTTP fixture on a loopback port.");
  const gateway = createServer(
    {
      key: await readFile(join(workspaceDataDir, "gateway.key")),
      cert: await readFile(join(workspaceDataDir, "gateway.crt")),
    },
    async (req, res) => {
      try {
        const forwardedHost = `share.workspace.test:${req.socket.localPort}`;
        if (
          req.method !== "GET" ||
          req.headers.host !== forwardedHost ||
          !req.url ||
          !/^\/\.well-known\/work-system\/address-check\/[\w-]{43}$/.test(
            req.url,
          )
        ) {
          res.writeHead(404).end();
          return;
        }
        const target = new URL(`http://127.0.0.1:${port}/`);
        target.pathname = req.url;
        const proof = await fetch(target, {
          redirect: "error",
          headers: { "x-forwarded-host": forwardedHost },
        });
        res
          .writeHead(proof.status, Object.fromEntries(proof.headers))
          .end(Buffer.from(await proof.arrayBuffer()));
      } catch {
        res.writeHead(502).end();
      }
    },
  );
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  if (!hostBootProof) throw new Error("Expected an integrated server");
  const ownerHost = await hostRegistration(
    browser,
    workspaceURL,
    "owner-registration",
    hostBootProof,
  );
  const memberHost = await hostRegistration(
    browser,
    workspaceURL,
    "member-registration",
    hostBootProof,
  );
  const owner = ownerHost.context,
    member = memberHost.context;
  try {
    const addr = gateway.address();
    if (!addr || typeof addr === "string") throw Error("Expected a TLS port");
    const next = "https://share.workspace.test:" + addr.port;
    const { ownerPassword } = await setupAccounts(
      owner.request,
      member.request,
      modelProvider,
      ownerHost.ticket(accountCommands.createOwner.name),
    );
    const settingsPath =
      "/api/commands/" + accountCommands.getNetworkSettings.name;
    expect(
      (await owner.request.post(settingsPath, { data: {} })).status(),
    ).toBe(403);
    expect(
      (
        await member.request.post(settingsPath, {
          data: {},
          headers: memberHost.ticket(accountCommands.getNetworkSettings.name),
        })
      ).status(),
    ).toBe(403);
    const otherSlot = await owner.request.post(settingsPath, {
      data: {},
      headers: memberHost.ticket(accountCommands.getNetworkSettings.name),
    });
    expect(otherSlot.status()).toBe(403);
    const page = await owner.newPage();
    await page.goto("/");
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: /^Settings(?:\s|$)/ }).click();
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Server", exact: true })
      .click();
    const field = page.getByLabel("Public address", { exact: true });
    const saved = page.getByLabel("Workspace address", { exact: true });
    const check = page.getByRole("button", {
      name: "Test connection",
      exact: true,
    });
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(saved).toHaveValue(previous);
    await field.fill("https://localhost");
    await check.click();
    await expect(
      page.getByRole("region", { name: "Server settings" }).getByRole("alert"),
    ).toBeVisible();
    await expect(saved).toHaveValue(previous);
    await expect(save).toBeDisabled();
    await field.fill(next);
    await check.click();
    await expect(save).toBeEnabled();
    // Before saving: the address new links use, and the GitHub App URLs to update (02 Public address).
    await expect(page.getByLabel("Callback URL", { exact: true })).toHaveValue(
      next + "/github/callback",
    );
    await expect(page.getByLabel("Webhook URL", { exact: true })).toHaveValue(
      next + "/github/webhook",
    );
    for (const width of [1424, 784, 710]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: info.outputPath(`public-address-tested-${width}.png`),
        fullPage: true,
      });
    }
    await expect(saved).toHaveValue(previous);
    await save.click();
    await expect(saved).toHaveValue(next);
    await page.getByRole("button", { name: "Copy Workspace address" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      next,
    );
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(saved).toBeVisible();
      await info.attach("Owner settings " + width, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    }
    const link = await invoke(member.request, accountCommands.getInfo, {
      includeShareOrigin: true,
    });
    expect(link.shareOrigin).toBe(next);
    // Clear shows what changes first, then returns to the local network address (02 A-62).
    await page.setViewportSize({ width: 1424, height: 900 });
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    const clearDialog = page.getByRole("alertdialog", {
      name: "Clear the public address?",
    });
    await expect(clearDialog).toContainText(
      "Links you already shared with " + next,
    );
    await expect(clearDialog).toContainText("GitHub App");
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath("clear-confirm-1424.png") });
    await clearDialog.getByRole("button", { name: "Clear address" }).click();
    await expect(field).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "Clear", exact: true }),
    ).toHaveCount(0);
    const cleared = await invoke(member.request, accountCommands.getInfo, {
      includeShareOrigin: true,
    });
    expect(cleared.shareOrigin).not.toBe(next);
    const deny = "This page doesn't exist or you don't have access.";
    const peer = await member.newPage();
    await peer.goto("/#/profile/workspace-server");
    await expect(peer.getByText(deny, { exact: true })).toBeVisible();
    await expect(
      peer.getByLabel("Public address", { exact: true }),
    ).toHaveCount(0);
    const remote = await browser.newContext({
      baseURL: workspaceURL,
    });
    try {
      await invoke(remote.request, accountCommands.signIn, {
        email: "owner@example.test",
        password: ownerPassword,
      });
      expect(
        (await remote.request.post(settingsPath, { data: {} })).status(),
      ).toBe(403);
      const client = await remote.newPage();
      await client.goto("/#/profile/workspace-server");
      await client.reload();
      await expect(client.getByText(deny, { exact: true })).toBeVisible();
      await expect(
        client.getByLabel("Public address", { exact: true }),
      ).toHaveCount(0);
    } finally {
      await remote.close();
    }
  } finally {
    await ownerHost.close();
    await memberHost.close();
    gateway.closeAllConnections();
    await new Promise<void>((done) => gateway.close(() => done()));
  }
});
