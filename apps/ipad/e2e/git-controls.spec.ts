import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test.skip(
  !process.env.PAD_TEST_HOST,
  "Use the Swift test host with its isolated Git remote.",
);

async function capture(page: Page, name: string) {
  const target = process.env.IPAD_GE_CAPTURE;
  if (target === "1" || target === name)
    await page.screenshot({
      path: test.info().outputPath(`${name}.png`),
      animations: "disabled",
    });
}

// Cut the fixture's workspace connection, leaving the Swift loopback available.
// WebKit's context-wide offline mode would also stop on-device disk requests.
async function workspaceLink(page: Page, origin: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error("Expected a loopback fixture.");
  let online = true;
  const sockets = new Set<Socket>();
  const relay = createServer((client) => {
    if (!online) {
      client.destroy();
      return;
    }
    const upstream = createConnection(
      Number(new URL(origin).port),
      "127.0.0.1",
    );
    const close = () => {
      sockets.delete(client);
      upstream.destroy();
      client.destroy();
    };
    sockets.add(client);
    upstream.on("error", close).on("close", close);
    client.on("error", close).on("close", close);
    client.pipe(upstream).pipe(client);
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw Error("No loopback port.");
  function drop() {
    for (const socket of sockets) socket.destroy();
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    async setConnected(next: boolean) {
      online = next;
      if (!online) drop();
      await page.evaluate((value) => {
        if (!value)
          Object.defineProperty(navigator, "onLine", {
            value: false,
            configurable: true,
          });
        else Reflect.deleteProperty(navigator, "onLine");
        window.dispatchEvent(new Event(value ? "online" : "offline"));
      }, next);
    },
    async close() {
      drop();
      await new Promise<void>((resolve) => relay.close(() => resolve()));
    },
  };
}

function controls(page: Page) {
  page.setDefaultTimeout(9000);
  const button = (name: string) =>
    page
      .getByRole("button", { name, exact: true })
      .filter({ visible: true })
      .first();
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  const stage = (path: string) =>
    page.getByRole("checkbox", { name: `Stage ${path}`, exact: true });
  const panel = page.locator("[data-ipad-repository]:visible").first();
  const idle = () =>
    expect(panel).toHaveAttribute("aria-busy", "false", { timeout: 16000 });
  async function menu(name: string) {
    await idle();
    await button("Git actions").click();
    await item(name).click();
  }
  async function clone(record: boolean | "recovery" = false) {
    await page
      .locator('button[data-app-id="project-files"]:visible')
      .first()
      .click();
    const entry = page
      .getByRole("navigation", { name: "Project actions" })
      .getByRole("button", { name: "Git", exact: true });
    if (record === true) {
      await page.setViewportSize({ width: 1194, height: 451 });
      await expect(entry).toBeVisible();
      await entry.scrollIntoViewIfNeeded();
      await expect(entry).toBeInViewport();
      await capture(page, "files-short");
    }
    await entry.tap();
    if (record === true)
      await page.setViewportSize({ width: 1194, height: 790 });
    await button("Link local folder…").click();
    const dialog = page.getByRole("dialog", {
      name: "Link a local folder for Dashboard",
    });
    await expect(
      dialog.getByText("On My iPad / Work System / fixture"),
    ).toBeVisible();
    async function checkAlignment(choice: string) {
      // The shared dialog scales in from 95%. Measure the settled touch rows.
      await expect
        .poll(() =>
          dialog
            .locator("label")
            .first()
            .evaluate((label) => label.getBoundingClientRect().height),
        )
        .toBeGreaterThanOrEqual(44);
      const positions = await dialog
        .locator('[data-slot="field"]')
        .evaluateAll((fields) =>
          fields.map((field) => {
            const radio = field.querySelector('[role="radio"]');
            const label = field.querySelector("label");
            const picker = field.querySelector('[data-slot="button"]');
            if (!radio || !label || !picker)
              throw Error("Expected a radio, label and folder picker.");
            const range = document.createRange();
            range.selectNodeContents(label);
            const rect = range.getBoundingClientRect();
            const circle = radio.getBoundingClientRect();
            return {
              name: label.textContent,
              offset: Math.abs(
                circle.top + circle.height / 2 - rect.top - rect.height / 2,
              ),
              labelHeight: label.getBoundingClientRect().height,
              gap:
                picker.getBoundingClientRect().top -
                label.getBoundingClientRect().bottom,
            };
          }),
        );
      expect(positions).toHaveLength(2);
      for (const row of positions) {
        expect(row.offset).toBeLessThanOrEqual(1);
        expect(row.labelHeight).toBeGreaterThanOrEqual(44);
        expect(row.gap).toBeGreaterThanOrEqual(0);
      }
      console.log(choice, positions);
    }
    if (record) {
      await checkAlignment("Clone repository");
      await capture(page, "clone");
      await dialog.getByText("Choose existing folder", { exact: true }).tap();
      await expect(
        dialog.getByRole("button", { name: "Choose folder", exact: true }),
      ).toBeEnabled();
      await checkAlignment("Choose existing folder");
      await capture(page, "link");
      await dialog.getByText("Clone repository", { exact: true }).tap();
    }
    await dialog.getByRole("button", { name: "Link folder" }).click();
    await expect(button("Switch branch, main")).toBeVisible({ timeout: 20000 });
    await expect(
      panel.locator("summary").filter({ hasText: "Add mobile review samples" }),
    ).toBeVisible({ timeout: 12000 });
  }
  async function commit(path: string, message: string, record = false) {
    await idle();
    await stage(path).check();
    await page.getByLabel("Commit message", { exact: true }).fill(message);
    if (record) await capture(page, "selection-offline");
    await button("Commit").click();
    await expect(
      panel.locator("summary").filter({ hasText: message }),
    ).toBeVisible({
      timeout: 14000,
    });
    await idle();
  }
  return { button, item, stage, panel, idle, menu, clone, commit };
}

test("Git in Files keeps a partial commit local, retries only its push and restores parked edits", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const bare = projectFlow.repository.bare;
  const host = await tablet(page, bare);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  const { button, item, stage, panel, idle, menu, clone, commit } =
    controls(page);
  const root = join(host.work, "Documents", "fixture");
  const branch = "tablet/forecast";
  const relay = await workspaceLink(page, scenario.origin);
  try {
    await connect(page, { ...scenario, origin: relay.origin });
    await clone(true);
    await capture(page, "git");
    // Preserve the picked folder’s SSH spelling. All network calls still
    // go through the verified HTTPS adapter in the isolated Swift host.
    const config = join(root, ".git", "config");
    const initial = await readFile(config, "utf8");
    const source = "https://github.com/project-flow/fixture.git";
    expect(initial).toContain(source);
    const ssh = "git@github.com:Project-Flow/Fixture.git";
    await writeFile(config, initial.replace(source, ssh));
    await menu("Fetch");
    await idle();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await button("Switch branch, main").click();
    await expect(item("Create branch…")).toBeVisible();
    await capture(page, "branches");
    await item("Create branch…").click();
    await page.getByLabel("Branch name", { exact: true }).fill(branch);
    await capture(page, "create-branch");
    await button("Create branch").click();
    await expect(button(`Switch branch, ${branch}`)).toBeVisible({
      timeout: 15000,
    });
    const text = "# June forecast\n\n서울 캠페인\n";
    await writeFile(join(root, "README.md"), text);
    await writeFile(join(root, "keep.md"), "This stays on my branch.");
    await menu("Refresh");
    await expect(stage("keep.md")).toBeVisible();
    await idle();
    await capture(page, "changes");
    await button("View changes to README.md").click();
    await expect(button("Open file")).toBeVisible();
    await expect(
      page.getByText("Local changes", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-slot="local-change-diff"]:visible'),
    ).toContainText("README.md");
    await expect(page.locator("diffs-container:visible").first()).toBeVisible();
    await capture(page, "diff");
    await page.getByText("Local changes", { exact: true }).first().click();
    await relay.setConnected(false);
    await expect(panel.getByText("Offline", { exact: true })).toBeVisible();
    await commit("README.md", "docs: revise the June forecast", true);
    await expect(button("Push 1")).toBeDisabled();
    await capture(page, "commit-offline");
    await relay.setConnected(true);
    await expect(button("Push 1")).toBeEnabled({ timeout: 15000 });
    await capture(page, "commit");
    await expect(stage("keep.md")).not.toBeChecked();
    await expect(panel.getByText("Local", { exact: true })).toBeVisible();
    await page.route(
      "**/__ipad/git",
      (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "network", message: "GitHub is unavailable." },
          }),
        }),
      { times: 1 },
    );
    await button("Push 1").click();
    await expect(button("Fetch and check")).toBeEnabled({ timeout: 12000 });
    await expect(button("Retry push")).toHaveCount(0);
    await button("Fetch and check").tap();
    await expect(button("Retry push")).toBeEnabled({ timeout: 12000 });
    await expect(panel.getByText("1 to push")).toBeVisible();
    await capture(page, "push-error");
    await button("Retry push").click();
    await expect(button("Push")).toBeDisabled({ timeout: 15000 });
    await idle();
    await expect(panel.getByText("Local", { exact: true })).toHaveCount(0);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", bare, ...args], { encoding: "utf8" });
    await capture(page, "pushed");
    expect(await readFile(config, "utf8")).toContain(ssh);
    expect(git("show", `${branch}:README.md`)).toBe(text);
    expect(git("rev-list", "--count", `main..${branch}`).trim()).toBe("1");
    expect(git("ls-tree", "--name-only", branch)).not.toContain("keep.md");
    await idle();
    await button(`Switch branch, ${branch}`).click();
    await item("main").click();
    await page
      .getByText(`Leave my changes on ${branch}`, { exact: true })
      .click();
    await capture(page, "switch");
    await button("Switch").click();
    await expect(button("Switch branch, main")).toBeVisible({ timeout: 12000 });
    await expect(stage("keep.md")).toHaveCount(0);
    await button("Switch branch, main").click();
    await item(branch).click();
    await expect(stage("keep.md")).toBeVisible({ timeout: 15000 });
    expect(await readFile(join(root, "keep.md"), "utf8")).toBe(
      "This stays on my branch.",
    );
    await button("Changes to keep.md").click();
    await item("Discard changes…").click();
    await expect(button("Discard changes")).toBeEnabled();
    await capture(page, "discard");
    await writeFile(join(root, "keep.md"), "A newer draft.");
    await button("Discard changes").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "changed",
    );
    expect(await readFile(join(root, "keep.md"), "utf8")).toBe(
      "A newer draft.",
    );
    await capture(page, "discard-stale");
    await button("Cancel").click();
    await idle();
    const asset = (
      await readdir(new URL("../dist/assets/", import.meta.url))
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("Missing tablet commands");
    const verify = () =>
      page.evaluate(
        async ({ asset, projectId, expectedWorkspaceId, expectedMemberId }) => {
          const { tabletCommand } = await import(`/assets/${asset}`);
          try {
            await tabletCommand("local.fetch", {
              projectId,
              expectedMemberId,
              expectedWorkspaceId,
            });
            return "ok";
          } catch (e) {
            return e instanceof Error && "code" in e
              ? String(e.code)
              : "unexpected";
          }
        },
        {
          asset,
          projectId: scenario.projectId,
          expectedWorkspaceId: scenario.database,
          expectedMemberId: scenario.memberId,
        },
      );
    for (const spelling of [
      "ssh://git@github.com/project-flow/fixture",
      "https://github.com/PROJECT-FLOW/fixture",
    ]) {
      await writeFile(config, initial.replace(source, spelling));
      expect(await verify()).toBe("ok");
    }
    const network: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/__ipad/git") network.push(r.method());
    });
    for (const other of [
      "git@github.com:project-flow/other.git",
      "git@github.com.example.test:project-flow/fixture.git",
      "ssh://other@github.com/project-flow/fixture.git",
      `${source}?other`,
      `${source}\n  url = ${source}`,
    ]) {
      await writeFile(config, initial.replace(source, other));
      expect(await verify()).toBe("wrong_repository");
    }
    expect(network).toEqual([]);
    console.log(
      "The SSH origin survived authenticated fetch and push. Both alternate spellings matched. All five rejected origins made zero Git transport requests.",
    );
    expect(errors).toEqual([]);
  } catch (error) {
    console.log(
      "App errors",
      errors,
      (await page.locator("body").textContent())?.slice(-1100),
    );
    throw error;
  } finally {
    await host.close();
    await relay.close();
  }
});

test("a second iPad changes the same line before pull and the chosen result survives a merge and push", async ({
  page,
  browser,
  scenario,
  projectFlow,
}) => {
  const bare = projectFlow.repository.bare;
  const peerPage = await browser.newPage({
    viewport: { width: 1194, height: 790 },
    hasTouch: true,
    isMobile: true,
  });
  const owner = await tablet(page, bare);
  const remote = await tablet(peerPage, bare);
  const a = controls(page);
  const b = controls(peerPage);
  try {
    await connect(page, scenario);
    await a.clone();
    await connect(peerPage, {
      origin: scenario.origin,
      email: scenario.peerEmail,
      password: scenario.peerPassword,
    });
    await b.clone();
    const file = join(owner.work, "Documents", "fixture", "README.md");
    await writeFile(file, "# Forecast\n\nSearch: 9000\n");
    await a.menu("Refresh");
    await a.commit("README.md", "docs: set a local budget");
    await writeFile(
      join(remote.work, "Documents", "fixture", "README.md"),
      "# Forecast\n\nSearch: 12000\n",
    );
    await b.menu("Refresh");
    await b.commit("README.md", "docs: update the shared budget");
    await b.button("Push 1").click();
    await expect(b.button("Push")).toBeDisabled({ timeout: 15000 });
    await a.menu("Pull");
    await expect(a.button("Resolve")).toBeEnabled({ timeout: 15000 });
    await expect(a.button("Push 1")).toBeDisabled();
    await page.setViewportSize({ width: 480, height: 530 });
    await page.emulateMedia({ colorScheme: "dark" });
    await capture(page, "conflict");
    await a.button("Resolve").click();
    const dialog = page.getByRole("dialog", { name: "Resolve conflict" });
    await expect(dialog.getByText(/Search: 9000/).first()).toBeVisible();
    await capture(page, "resolve-short");
    await dialog.getByRole("button", { name: /Incoming/ }).click();
    const result = dialog.getByLabel("Result", { exact: true });
    await expect(result).toHaveValue(/12000/);
    const final = "# Forecast\n\nSearch: 11000\n";
    await result.fill(final);
    await expect(
      dialog.getByRole("button", { name: "Mark resolved" }),
    ).toBeInViewport();
    await capture(page, "resolve-edited");
    await dialog.getByRole("button", { name: "Mark resolved" }).click();
    await expect(a.button("Complete merge")).toBeEnabled();
    await capture(page, "merge-staged");
    await a.button("Complete merge").click();
    await expect(a.button("Push 2")).toBeEnabled({ timeout: 14000 });
    expect(await readFile(file, "utf8")).toBe(final);
    await a.button("Push 2").click();
    await expect(a.button("Push")).toBeDisabled({ timeout: 15000 });
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", bare, ...args], { encoding: "utf8" });
    expect(git("show", "main:README.md")).toBe(final);
    expect(
      git("show", "-s", "--format=%P", "main").trim().split(" "),
    ).toHaveLength(2);
    await b.menu("Pull");
    await expect
      .poll(
        () =>
          readFile(
            join(remote.work, "Documents", "fixture", "README.md"),
            "utf8",
          ),
        { timeout: 16000 },
      )
      .toBe(final);
  } finally {
    await remote.close();
    await owner.close();
    await peerPage.close();
  }
});

test("Git checks the remote before retry and reconciles a lost push receipt without sending again", async ({
  page,
  scenario,
  projectFlow,
}) => {
  const { repository } = projectFlow;
  const host = await tablet(page, repository.bare);
  const { clone, button, item, menu, commit, panel, idle } = controls(page);
  const branch = "tablet/receipt";
  const root = join(host.work, "Documents", "fixture");
  let writes = 0,
    checks = 0,
    requests = 0;
  const check = button("Fetch and check"),
    retry = button("Retry push");
  const regular = panel.getByRole("button", { name: /^Push(?: \d+)?$/ });
  const alert = panel.getByRole("alert");
  async function onlyCheck() {
    await expect(check).toBeEnabled({ timeout: 16000 });
    await expect(alert.getByRole("button")).toHaveCount(1);
    await expect(regular).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(alert).not.toContainText("Your local commit is saved.");
    await expect(panel.getByText("1 to push", { exact: true })).toBeVisible();
  }
  try {
    await connect(page, scenario);
    await clone("recovery");
    await button("Switch branch, main").tap();
    await item("Create branch…").tap();
    await page.getByLabel("Branch name", { exact: true }).fill(branch);
    await button("Create branch").tap();
    await expect(button(`Switch branch, ${branch}`)).toBeEnabled({
      timeout: 15000,
    });
    const content = "# Revised forecast\n\nThe campaign starts on Thursday.\n";
    await writeFile(join(root, "README.md"), content);
    await menu("Refresh");
    const message = "docs: update the campaign forecast";
    await commit("README.md", message);
    const sha = (
      await readFile(join(root, ".git", "refs", "heads", branch), "utf8")
    ).trim();
    const original = await repository.ref("main");
    expect(sha).not.toBe(original);
    await page.route("**/__ipad/git", async (route) => {
      const { service, method } = route.request().postDataJSON();
      const unavailable = () =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "network",
              message: "The fixture connection stopped.",
            },
          }),
        });
      if (service === "git-upload-pack") {
        if (method === "GET" && ++checks === 1) return unavailable();
        return route.continue();
      }
      if (method === "GET") {
        if (++requests === 1) return unavailable();
        return route.continue();
      }
      // The peer accepts this push. Drop the response before WebKit sees it.
      writes++;
      const result = await route.fetch();
      expect(result.ok()).toBe(true);
      await route.abort("failed");
    });
    await button("Push 1").tap();
    await onlyCheck();
    await expect(
      page.getByText("Committed on this iPad", { exact: true }),
    ).toHaveCount(0, { timeout: 12000 });
    await capture(page, "push-unconfirmed");
    await check.tap();
    await onlyCheck();
    await expect(alert).toContainText("Couldn’t check GitHub.");
    await capture(page, "check-failed");
    expect([requests, checks, writes]).toEqual([1, 1, 0]);
    await check.tap();
    await expect(retry).toBeEnabled({ timeout: 16000 });
    await expect(alert.getByRole("button")).toHaveCount(1);
    await expect(regular).toHaveCount(0);
    await expect(check).toHaveCount(0);
    expect([requests, checks, writes]).toEqual([1, 2, 0]);
    await capture(page, "retry-push");
    await retry.tap();
    await onlyCheck();
    expect(await repository.ref(branch)).toBe(sha);
    await capture(page, "receipt-lost");
    expect([requests, checks, writes]).toEqual([2, 2, 1]);
    await check.tap();
    await idle();
    await expect(button("Push")).toBeDisabled({ timeout: 16000 });
    await expect(alert).toHaveCount(0);
    // A loading history has no Local badge either. Wait for this exact commit.
    await expect(
      panel.locator("summary").filter({ hasText: message }),
    ).toBeVisible({ timeout: 15000 });
    await expect(panel.getByText("Local", { exact: true })).toHaveCount(0);
    await expect(panel.getByText("1 to push", { exact: true })).toHaveCount(0);
    await expect(
      page.getByText(`Confirmed on ${branch}`, { exact: true }),
    ).toBeVisible();
    await capture(page, "push-confirmed");
    expect([requests, checks, writes]).toEqual([2, 3, 1]);
    expect(await repository.ref(branch)).toBe(sha);
    expect(await repository.ref("main")).toBe(original);
    expect(await repository.changedPaths(original, sha)).toEqual(["README.md"]);
    console.log(
      "Three explicit checks. Zero Git writes before Retry push. One accepted receive-pack POST and no re-push after the lost receipt.",
      sha,
    );
  } finally {
    await host.close();
  }
});
