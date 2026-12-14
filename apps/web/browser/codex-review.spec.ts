import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http.ts";
import { Runtime } from "../../local/src/runtime.ts";

test("04 4-15: Review picks a target, keeps the draft, and runs Codex review/start", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 920 },
  });
  const member = await browser.newContext({ baseURL: workspaceURL });
  const trace = join(workspaceDataDir, "review-turns.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_TURN_TRACE: trace,
    WS_FIXTURE_PLAN: "default",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, env);
  const runtime = new Runtime();
  let endpoint: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    await setupAccounts(owner.request, member.request, modelProvider);
    const page = await owner.newPage();
    const session = await invoke(page.request, accountCommands.getSession, {});
    const list = await owner.request.post("/api/commands/channel.list", {
      data: { joinedOnly: true },
    });
    const channel = (await list.json()).find(
      (row: { isDefault: boolean }) => row.isDefault,
    );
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
    // The workspace folder is a git working tree with one uncommitted change.
    const folder = folderPath(
      await runtime.command("local.agent.workspaceFolder.get", {
        workspaceName: session.workspace.name,
      }),
    );
    await mkdir(folder, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });
    git("init", "-q");
    await writeFile(
      join(folder, "add.js"),
      "export const add = (a, b) => a + b;\n",
    );
    git("add", ".");
    git(
      "-c",
      "user.name=QA",
      "-c",
      "user.email=qa@example.com",
      "commit",
      "-qm",
      "Add add",
    );
    await writeFile(
      join(folder, "add.js"),
      "export const add = (a, b) => a - b;\n",
    );
    endpoint = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    await page.addInitScript((discovery) => {
      Object.assign(window, {
        workSystemLocal: { discovery: async () => discovery },
      });
    }, endpoint.discovery);
    await page.goto(`/#/channel/${channel.id}`);
    const field = page
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .first();
    await field.click();
    await page.getByRole("tab", { name: "Write with AI" }).first().click();
    await field.click();
    await page.keyboard.type("Keep this draft");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("/rev");
    const menu = page.getByRole("listbox");
    await expect(menu.getByRole("group", { name: "Commands" })).toBeVisible();
    const review = menu.getByRole("option", { name: /^Review/ });
    await expect(review).toBeVisible();
    await page.screenshot({ path: info.outputPath("slash-review-1424.png") });
    await review.click();
    const targets = page.getByRole("dialog", { name: "Review target" });
    await expect(targets.getByRole("option")).toHaveText([
      /Uncommitted changes/,
      /Last commit.*Add add/,
    ]);
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 920 });
      await expect(targets).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`review-targets-${width}.png`),
      });
    }
    await page.setViewportSize({ width: 1424, height: 920 });
    await targets.getByRole("option", { name: /Uncommitted changes/ }).click();
    await expect(
      page.getByText("No findings for uncommittedChanges").first(),
    ).toBeVisible({ timeout: 20000 });
    await expect(
      page.getByText("Review uncommitted changes").first(),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("review-answer-1424.png") });
    const requests = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(requests.map((request) => request.method)).toContain("review/start");
    expect(requests.map((request) => request.method)).not.toContain(
      "turn/start",
    );
    // The draft stays in the channel's composer, without the slash and query.
    await page.goto(`/#/channel/${channel.id}`);
    await expect(field).toContainText("Keep this draft");
    await expect(field).not.toContainText("/rev");
  } finally {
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
  }
});

function folderPath(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("path" in value) ||
    typeof value.path !== "string"
  )
    throw new Error("Missing workspace folder");
  return value.path;
}
