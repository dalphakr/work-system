import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http.ts";
import { Runtime } from "../../local/src/runtime.ts";
import { layoutKey } from "../src/features/account/shell-storage";
import { pluginLocation } from "../src/features/plugins/location";

const guest = `<!doctype html><meta charset="utf-8">
<button>Report selection</button><output>Connecting</output><script>
const out = document.querySelector("output");
const send = (message) => parent.postMessage({jsonrpc:"2.0", ...message}, "*");
const initial = ${JSON.stringify("ALPHA private screen selection")};
let update = 0, revision = 0;
addEventListener("message", ({source,data}) => {
  if (source !== parent || !data) return;
  if (data.id === 1 && data.result) {
    send({method:"ui/notifications/initialized"});
    out.textContent = data.result.hostContext["openai/modelContext"]?.content?.[0]?.text || "Ready";
  }
  if (data.id === update && data.result) out.textContent = "Reported " + revision;
  if (data.method === "ui/notifications/host-context-changed" &&
    data.params["openai/modelContext"]?.content?.length === 0) out.textContent = "Cleared by host";
  if (data.method === "ui/resource-teardown") send({id:data.id,result:{}});
});
document.querySelector("button").onclick = () => {
  revision++;
  const text = revision === 1 ? initial : revision === 2 ? "BETA screen selection" : "Long context" + "\\n" + "😀".repeat(20020);
  send({id:update = 1 + revision, method:"ui/update-model-context",
    params:{content:[{type:"text",text}], structuredContent:{revision}}});
};
send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",
  appInfo:{name:"Context fixture",version:"1.0.0"},appCapabilities:{}}});
</script>`;

const pluginId = randomUUID();
const releaseId = randomUUID();
const pluginName = "Context fixture";
const alpha = "ALPHA private screen selection";
const beta = "BETA screen selection";
const resource = "ui://context/screen";

async function wireGuest(page: Page) {
  const session = await invoke(page.request, accountCommands.getSession, {});
  const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
  await page.route("**/api/commands/plugin.*", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    const input = route.request().postDataJSON();
    if (name === pluginCommands.list.name)
      return route.fulfill({
        json: {
          plugins: [
            {
              id: pluginId,
              name: "context-fixture",
              displayName: pluginName,
              version: "1.0.0",
              description: "",
              icon: null,
              fileTypes: [],
              menu: [],
              entrypoints: [
                { type: "global", toolName: null, resourceUri: resource },
                { type: "thread", toolName: null, resourceUri: resource },
              ],
              envKeys: [],
              skillCount: 0,
              csp,
              runOn: null,
              status: "enabled",
              addedBy: session.member.id,
              builtIn: false,
              source: "project",
              canManage: false,
              activeReleaseId: releaseId,
              latestReleaseId: releaseId,
              updateAvailable: false,
            },
          ],
        },
      });
    if (name === pluginCommands.open.name)
      return route.fulfill({
        json: {
          viewId: randomUUID(),
          pluginId,
          releaseId,
          entrypoint: input.entrypoint,
          toolName: null,
          input: {},
          result: null,
          csp,
          resource: { uri: resource, mimeType: "text/html", text: guest },
          hostContext: {
            workspace: session.workspace,
            member: session.member,
            path: "/",
            threadId: input.threadId,
          },
        },
      });
    if (name === pluginCommands.viewStatus.name)
      return route.fulfill({
        json: {
          state: "active",
          writable: false,
          canComment: false,
          attachment: false,
        },
      });
    if (name === pluginCommands.closeView.name)
      return route.fulfill({ json: { ok: true } });
    return route.fallback();
  });
  return session;
}

test("04 15-3: a plugin screen contributes private, removable context to the actual device run", async ({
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
  const member = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
  });
  const trace = join(workspaceDataDir, "plugin-context-turns.jsonl");
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_TURN_TRACE: trace,
    WS_FIXTURE_SETTINGS: "1",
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
    const reader = await member.newPage();
    const session = await wireGuest(page);
    await wireGuest(reader);
    const list = await owner.request.post("/api/commands/channel.list", {
      data: { joinedOnly: true },
    });
    expect(list.status()).toBe(200);
    const channelId = (await list.json()).find(
      (channel: { isDefault: boolean }) => channel.isDefault,
    ).id;
    const root = await invoke(
      owner.request,
      conversationCommands.createThread,
      { channelId, body: "Public review parent" },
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
    const starts: { threadId: string; runId: string }[] = [];
    endpoint = await listen(workspaceURL, async (name, input) => {
      const result = await runtime.command(name, input);
      if (name === "local.agent.start") {
        if (
          !result ||
          typeof result !== "object" ||
          !("threadId" in result) ||
          !("runId" in result) ||
          typeof result.threadId !== "string" ||
          typeof result.runId !== "string"
        )
          throw new Error("Missing run receipt");
        starts.push({ threadId: result.threadId, runId: result.runId });
      }
      return result;
    });
    await page.addInitScript((discovery) => {
      Object.assign(window, {
        workSystemLocal: { discovery: async () => discovery },
      });
    }, endpoint.discovery);
    const publicThread = {
      kind: "thread",
      id: root.id,
      title: "Public review parent",
      scroll: 0,
    };
    const plugin = {
      ...pluginLocation({ pluginId, entrypoint: "global" }, pluginName),
      scroll: 0,
    };
    const threadPlugin = {
      ...pluginLocation(
        { pluginId, entrypoint: "thread", threadId: root.id },
        "Linked context",
      ),
      scroll: 0,
    };
    const frame = (id: string, entry: object) => ({
      id,
      entries: [entry],
      index: 0,
    });
    const state = {
      frames: {
        left: frame("left", publicThread),
        right: frame("right", plugin),
        drawer: frame("drawer", plugin),
        float: frame("float", threadPlugin),
      },
      tabs: [
        { id: "main", panes: ["left", "right"], selected: "left", ratio: 0.5 },
      ],
      active: "main",
      focus: "left",
      floating: ["float"],
      dialog: null,
      drawers: { right: "drawer" },
      visits: [],
      closed: [],
      collapsed: true,
      app: "home",
    };
    await page.addInitScript(
      ({ key, state }) => {
        if (
          window.top !== window ||
          sessionStorage.getItem("plugin-context-seeded")
        )
          return;
        sessionStorage.setItem("plugin-context-seeded", "1");
        localStorage.setItem(key, JSON.stringify(state));
      },
      { key: layoutKey(session.workspace.id, session.member.id), state },
    );
    await page.goto("/");
    await reader.goto(`/#/thread/${root.id}`);
    const left = page.locator('[data-frame="left"]');
    const drawer = page.locator('[data-slot="drawer-tab"]');
    const inner = (frameId: string) =>
      page
        .locator(`[data-frame="${frameId}"]`)
        .frameLocator("iframe")
        .frameLocator('iframe[title="Plugin content"]');
    const report = (id: string) =>
      inner(id).getByRole("button", { name: "Report selection" });
    const write = left.getByRole("tab", { name: "Write with AI" });
    const chip = left.getByRole("button", { name: "Don't include" });
    await left
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .click();
    await write.click();
    await expect(chip).toHaveCount(0);
    await expect(inner("drawer").locator("output")).toHaveText("Ready");
    await report("drawer").click();
    await expect(inner("drawer").locator("output")).toHaveText("Reported 1");
    await expect(chip).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("drawer-1424.png") });
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(chip).toHaveCount(0);
    await expect(inner("right").locator("output")).toHaveText("Ready");
    await report("right").click();
    await expect(chip).toHaveCount(1);
    await expect(
      left.getByText(alpha, { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    for (const width of [1424, 710, 480]) {
      await page.setViewportSize({ width, height: 920 });
      await expect(
        left.getByText(alpha, { exact: true }).filter({ visible: true }),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath(`split-${width}.png`) });
    }
    await page.setViewportSize({ width: 1424, height: 920 });
    await chip.click();
    await expect(inner("right").locator("output")).toHaveText(
      "Cleared by host",
    );
    await expect(chip).toHaveCount(0);
    await report("right").click();
    await expect(
      left.getByText(beta, { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      left.getByText(alpha, { exact: true }).filter({ visible: true }),
    ).toHaveCount(0);
    await report("right").click();
    await expect(
      left.getByText("Long context", { exact: true }).filter({ visible: true }),
    ).toBeVisible();

    const floating = page.locator('[data-slot="floating-tab-dialog"]');
    await page
      .getByRole("button", { name: "Linked context", exact: true })
      .click();
    await expect(floating).toBeVisible();
    await expect(inner("float").locator("output")).toHaveText("Ready");
    await report("float").click();
    await expect(
      left.getByText(alpha, { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(chip).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("floating-1424.png") });
    await floating
      .getByRole("button", { name: "Minimize", exact: true })
      .click();
    await expect(floating).not.toBeVisible();
    await expect(chip).toHaveCount(2);
    await page
      .getByRole("button", { name: "Linked context", exact: true })
      .click();
    await expect(inner("float").locator("output")).toHaveText(
      /^(Reported 1|ALPHA private screen selection)$/,
    );
    await floating.getByRole("button", { name: "Close", exact: true }).click();
    await expect(chip).toHaveCount(1);
    await expect(
      left.getByText(alpha, { exact: true }).filter({ visible: true }),
    ).toHaveCount(0);

    const prompt = "Review this selection.";
    await left
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .fill(prompt);
    await left.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => starts.length).toBe(1);
    const run = starts[0];
    await expect
      .poll(async () => {
        const { runs } = (await runtime.command("local.agent.read", {
          ...registration,
          threadId: run.threadId,
        })) as { runs: { state: string; error: string | null }[] };
        const lastRun = runs.at(-1);
        if (lastRun?.state === "failed") {
          await info.attach("native-input", {
            path: trace,
            contentType: "application/x-ndjson",
          });
          throw new Error(lastRun.error ?? "The device run failed.");
        }
        return lastRun?.state;
      })
      .toBe("completed");
    const messages = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      messages.filter((entry) => entry.method === "thread/inject_items"),
    ).toEqual([]);
    const turn = messages.filter((entry) => entry.method === "turn/start");
    expect(turn).toHaveLength(1);
    const text = turn[0].input[0].text;
    expect(text).toContain(
      '<plugin_context plugin="context-fixture" title="Context fixture" entrypoint="global" resource="ui://context/screen">',
    );
    expect(text).toContain(`Long context\n${"😀".repeat(19_987)}\n<omitted>`);
    expect(text).toMatch(
      /<omitted>\d+<\/omitted>\n<\/plugin_context>\n<request>\nReview this selection\.\n<\/request>/,
    );
    expect(text).not.toContain(alpha);
    expect(text).not.toContain(beta);

    await expect
      .poll(async () => {
        const owned = await owner.request.post("/api/commands/thread.get", {
          data: { threadId: run.threadId },
        });
        return owned.ok() ? (await owned.json()).thread?.body : undefined;
      })
      .toBe(prompt);
    const publish = await owner.request.post("/api/commands/thread.publish", {
      data: { threadId: run.threadId, scope: "thread_only" },
    });
    expect(publish.status()).toBe(200);
    await reader.goto(`/#/thread/${run.threadId}`);
    await expect(
      reader.getByText(prompt, { exact: true }).first(),
    ).toBeVisible();
    await expect(reader.getByText("Long context", { exact: true })).toHaveCount(
      0,
    );
    const visible = await reader.request.post("/api/commands/thread.get", {
      data: { threadId: run.threadId },
    });
    expect(visible.status()).toBe(200);
    expect(await visible.text()).not.toMatch(
      /plugin_context|ALPHA private screen selection|Long context/,
    );

    await chip.click();
    await expect(inner("right").locator("output")).toHaveText(
      "Cleared by host",
    );
    await expect(chip).toHaveCount(0);
    const withoutContext = "Review without a selection.";
    await left
      .locator('[data-slot="composer-input"] [contenteditable="true"]')
      .fill(withoutContext);
    await left.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => starts.length).toBe(2);
    const second = starts[1];
    await expect
      .poll(async () => {
        const { runs } = (await runtime.command("local.agent.read", {
          ...registration,
          threadId: second.threadId,
        })) as { runs: { state: string; error: string | null }[] };
        const lastRun = runs.at(-1);
        if (lastRun?.state === "failed") {
          await info.attach("native-input", {
            path: trace,
            contentType: "application/x-ndjson",
          });
          throw new Error(lastRun.error ?? "The device run failed.");
        }
        return lastRun?.state;
      })
      .toBe("completed");
    const finalMessages = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      finalMessages.filter((entry) => entry.method === "thread/inject_items"),
    ).toEqual([]);
    const secondTurn = finalMessages.filter(
      (entry) => entry.method === "turn/start",
    )[1];
    expect(secondTurn.input[0].text).toContain(withoutContext);
    expect(secondTurn.input[0].text).not.toContain("<plugin_context");
    await writeFile(
      info.outputPath("receipt.json"),
      JSON.stringify(
        {
          contextRun: run,
          noContextRun: second,
          contributorVisible: visible.status(),
          contextCharacters: Array.from(
            text.match(/Long context.*?(?=\n<omitted>)/s)?.[0] ?? "",
          ).length,
        },
        null,
        2,
      ),
    );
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
