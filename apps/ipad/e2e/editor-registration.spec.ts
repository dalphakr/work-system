import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { type Scenario, test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST || !process.env.WORK_SYSTEM_REFERENCE_PACKAGES,
  "Use the Swift host and included editors.",
);

async function openFile(page: Page, scenario: Scenario) {
  page.setDefaultTimeout(14000);
  const menu = page.getByRole("button", {
    name: "Workspace menu",
    exact: true,
  });
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  // Use two different accounts for one server, with the editor in slot two.
  await connect(page, {
    origin: scenario.origin,
    email: scenario.peerEmail,
    password: scenario.peerPassword,
  });
  await menu.tap();
  await item("Add workspace").tap();
  await connect(page, scenario);
  const asset = (
    await readdir(new URL("../dist/assets/", import.meta.url))
  ).find((name) => /^dispatch-.*\.js$/.test(name));
  if (!asset) throw new Error("Missing device command bundle.");
  await page.evaluate(
    async ({ asset, projectId, expectedMemberId }) => {
      const api = await import(`/assets/${asset}`);
      await api.tabletCommand("local.connectFolder", {
        projectId,
        expectedMemberId,
        method: "clone",
        grantId: "picker",
      });
    },
    {
      asset,
      projectId: scenario.projectId,
      expectedMemberId: scenario.memberId,
    },
  );
  await page.getByRole("button", { name: "Project Files", exact: true }).tap();
  await page
    .locator('[data-slot="file-tree"] [data-tree-path="README.md"]:visible')
    .tap();
  const doc = page
    .frameLocator("iframe:visible")
    .last()
    .frameLocator('iframe[title="Plugin content"]')
    .locator('.ProseMirror[contenteditable="true"]');
  await expect(doc).toContainText("Northwind", { timeout: 16000 });
  const peer = page
    .getByRole("menuitem")
    .filter({ hasText: scenario.peerEmail });
  const write = async (value: string) => {
    await doc.locator("h1").first().tap();
    await expect(doc).toBeFocused();
    await page.keyboard.insertText(value);
    await expect(doc).toContainText(value);
  };
  return { doc, menu, item, peer, write };
}

test("a Markdown conflict holds the workspace for the guest shortcut, Add, address, removal and a menu row", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  const file = join(host.work, "Documents", "fixture", "README.md");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 140)));
  try {
    const { doc, menu, item, peer, write } = await openFile(page, scenario);
    const initial = await doc.elementHandle();
    const attempts: string[] = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (
        [
          "/__ipad/choose",
          "/__ipad/registration/address",
          "/__ipad/registration/remove",
        ].includes(path)
      )
        attempts.push(path);
    });
    const draft = "Keep the campaign draft";
    const replacement = "# Newer edit in Files\n";
    await write(draft);
    await writeFile(file, replacement);
    const conflict = page.getByRole("button", {
      name: "Keep my changes",
      exact: true,
    });
    await expect(conflict).toBeVisible({ timeout: 12000 });
    const warning = page
      .getByRole("alert")
      .filter({ hasText: "Resolve the unsaved changes" });
    await doc.locator("h1").first().tap();
    await page.keyboard.press("Control+Shift+Digit1");
    await expect(warning).toBeVisible();
    await warning.getByRole("button", { name: "Dismiss" }).tap();
    await expect(doc).toContainText(draft);
    console.log(
      "The guest keyboard shortcut retained the editor and reported the unresolved conflict.",
    );
    await menu.tap();
    await item("Add workspace").tap();
    await expect(warning).toBeVisible();
    await expect(page.getByLabel("Server address")).toHaveCount(0);
    await expect(conflict).toBeVisible();
    const blocked = await page.evaluate(async () => {
      const bridge = window.workSystemWorkspaces;
      if (
        !bridge?.countLocalWork ||
        !bridge.removeIfUnchanged ||
        !bridge.updateAddress
      )
        throw Error("Missing recovery bridge.");
      const current = await fetch("/__ipad/registrations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const { active, registrations } = (await current.json()).value;
      const row = registrations.find((v: { id: string }) => v.id === active);
      const totals = await bridge.countLocalWork(row);
      const results = [];
      for (const action of [
        () => bridge.updateAddress?.(row, location.origin),
        () =>
          bridge.removeIfUnchanged?.(row, { dataChanges: 0, agentThreads: 0 }),
      ]) {
        try {
          await action();
          results.push("changed");
        } catch (e) {
          results.push(e instanceof Error ? e.name : "unknown");
        }
      }
      return { counted: !!totals, results };
    });
    expect(blocked).toEqual({
      counted: true,
      results: ["WorkspaceSaveBlocked", "WorkspaceSaveBlocked"],
    });
    console.log(
      "Add, active removal and address change stayed local. The work count remained readable.",
    );
    await menu.tap();
    await peer.tap();
    const chooser = page.getByRole("navigation", { name: "Saved workspaces" });
    console.log("After selecting the second account", {
      editorVisible: await conflict.isVisible(),
      workspaceHidden:
        (await page.locator(".ipad-workspace").getAttribute("hidden")) !== null,
      chooserVisible: await chooser.isVisible(),
      reportedUnreachable: await page
        .getByText("Couldn't reach this server.", { exact: true })
        .isVisible(),
      nativeChanges: attempts.length,
    });
    await expect(conflict).toBeVisible();
    await expect(chooser).toHaveCount(0);
    await expect(
      page.getByText("Couldn't reach this server.", { exact: true }),
    ).toHaveCount(0);
    if (await peer.isVisible()) await page.keyboard.press("Escape");
    await expect(doc).toContainText(draft);
    expect(await initial.evaluate((el) => el.isConnected)).toBe(true);
    expect(await readFile(file, "utf8")).toBe(replacement);
    expect(attempts).toEqual([]);
    await conflict.tap();
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 10000 })
      .toContain(draft);
    await expect(conflict).toHaveCount(0);
    await menu.tap();
    const changed = page.waitForResponse(
      (r) => r.url().endsWith("/me.get") && r.ok(),
    );
    await peer.tap();
    expect((await (await changed).json()).member.id).toBe(scenario.peerId);
    expect(attempts).toEqual(["/__ipad/choose"]);
    expect(await readFile(file, "utf8")).toContain(draft);
    expect(errors).toEqual([]);
    console.log(
      "The row preserved both versions. Explicit conflict resolution allowed one switch to the peer.",
    );
  } finally {
    await page.close().catch(() => {});
    await host.close();
  }
});

test("a failed save must be retried before a keyboard workspace switch can complete", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  const file = join(host.work, "Documents", "fixture", "README.md");
  const release = Promise.withResolvers<void>();
  try {
    const { doc, write } = await openFile(page, scenario);
    const initial = await readFile(file, "utf8");
    const saved = "Confirmed handoff";
    const later = "Approved after retry";
    let writes = 0;
    let choose = 0;
    let hold = false;
    let beforeSwitch: Promise<string> | undefined;
    let writing = false;
    page.on("request", (r) => {
      if (r.url().endsWith("/__ipad/choose")) {
        choose++;
        beforeSwitch = readFile(file, "utf8");
      }
    });
    await page.route("**/__ipad/disk", async (route) => {
      const { op, path } = route.request().postDataJSON();
      if (op === "writeFile" && path.endsWith(".tmp")) {
        writes++;
        if (writes === 1)
          return route.fulfill({
            status: 500,
            json: {
              error: {
                code: "unavailable",
                message: "Could not save to this folder.",
              },
            },
          });
        if (hold) {
          writing = true;
          await release.promise;
        }
      }
      await route.continue();
    });
    await write(saved);
    const retry = page
      .locator('[data-slot="file-banner"]')
      .getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible({ timeout: 13000 });
    await page.keyboard.press("Control+Shift+Digit1");
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "Resolve the unsaved changes" });
    await expect(alert).toBeVisible();
    expect(choose).toBe(0);
    expect(writes).toBe(1);
    await expect(doc).toContainText(saved);
    expect(await readFile(file, "utf8")).toBe(initial);
    await alert.getByRole("button", { name: "Dismiss" }).tap();
    await retry.tap();
    await expect.poll(() => readFile(file, "utf8")).toContain(saved);
    await expect(retry).toHaveCount(0);
    hold = true;
    await write(later);
    const switched = page.waitForResponse(
      (r) => r.url().endsWith("/__ipad/choose"),
      { timeout: 15000 },
    );
    const peer = page.waitForResponse(
      (r) => r.url().endsWith("/me.get") && r.ok(),
      { timeout: 20000 },
    );
    await page.keyboard.press("Control+Shift+Digit1");
    await expect.poll(() => writing, { timeout: 9000 }).toBe(true);
    expect(choose).toBe(0);
    expect(await readFile(file, "utf8")).not.toContain(later);
    release.resolve();
    expect((await switched).ok()).toBe(true);
    expect(await beforeSwitch).toContain(later);
    expect((await (await peer).json()).member.id).toBe(scenario.peerId);
    expect(choose).toBe(1);
    console.log(
      "A failed write stayed pending until Try again. The next guest shortcut waited for the delayed working-file replacement.",
    );
  } finally {
    release.resolve();
    await page.close().catch(() => {});
    await host.close();
  }
});

test("the workspace row waits for the active file and preserves it on return to the original account", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const host = await tablet(page, projectFlow.repository.bare);
  const release = Promise.withResolvers<void>();
  try {
    const { menu, peer, write } = await openFile(page, scenario);
    const file = join(host.work, "Documents", "fixture", "README.md");
    const value = "File before switching";
    let replaced = false;
    let writing = false;
    let selected = false;
    const snapshots: Promise<string>[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/__ipad/choose")) {
        selected = true;
        snapshots.push(readFile(file, "utf8"));
      }
    });
    await page.route("**/__ipad/disk", async (route) => {
      const { op, to } = route.request().postDataJSON();
      if (!replaced && op === "rename" && to === "/repo/README.md") {
        writing = true;
        await release.promise;
        replaced = true;
      }
      await route.continue();
    });
    await write(value);
    await menu.tap();
    await peer.tap();
    await expect.poll(() => writing, { timeout: 10000 }).toBe(true);
    expect(selected).toBe(false);
    expect(await readFile(file, "utf8")).not.toContain(value);
    const peerSession = page.waitForResponse(
      (r) => r.url().endsWith("/me.get") && r.ok(),
    );
    release.resolve();
    expect((await (await peerSession).json()).member.id).toBe(scenario.peerId);
    expect(snapshots).toHaveLength(1);
    expect(await snapshots[0]).toContain(value);
    await expect(menu).toBeVisible();
    await menu.tap();
    const ownerSession = page.waitForResponse(
      (r) => r.url().endsWith("/me.get") && r.ok(),
    );
    await page.getByRole("menuitem").filter({ hasText: scenario.email }).tap();
    expect((await (await ownerSession).json()).member.id).toBe(
      scenario.memberId,
    );
    expect(await readFile(file, "utf8")).toContain(value);
    console.log(
      "The row waited for the atomic replacement. The first switch read the new text and the return preserved it.",
    );
  } finally {
    release.resolve();
    await page.close().catch(() => {});
    await host.close();
  }
});
