import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { conversationCommands } from "@work-system/protocol/conversations";
import { z } from "zod";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http";
import { Runtime } from "../../local/src/runtime";

test("04 Path 1 adds a model in place and restricts workspace credentials to its owner", async ({
  browser,
  workspaceURL: origin,
  workspaceDataDir,
  modelProvider,
}, info) => {
  test.skip(
    process.platform !== "darwin",
    "Uses the fixture device's macOS Keychain.",
  );
  test.setTimeout(120_000);
  await mkdir(info.outputDir, { recursive: true });
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/side-harness.mjs", import.meta.url),
    ),
    WS_SIDE_NO_MODELS: "1",
    WS_SIDE_MODEL_PROOF: "1",
    WS_SIDE_TRACE: info.outputPath("harness.ndjson"),
  };
  const old = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const apiKey = randomUUID();
  const calls: string[] = [];
  const provider = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      res.writeHead(401).end();
      return;
    }
    calls.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models")
      res.end(
        JSON.stringify({
          data: [
            {
              id: "fixture-compatible",
              display_name: "Fixture Compatible",
              efforts: ["high"],
            },
          ],
        }),
      );
    else if (req.url === "/v1/chat/completions")
      res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
    else if (req.url === "/llm/v1/models")
      res.end(JSON.stringify({ data: [{ id: "fixture-no-tools" }] }));
    else if (req.url === "/llm/api/show")
      res.end(JSON.stringify({ capabilities: ["completion"] }));
    else if (req.url === "/v1/responses") res.end("{}");
    else res.writeHead(404).end();
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture address.");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const contextA = await browser.newContext({
      baseURL: origin,
      colorScheme: "light",
      viewport: { width: 1424, height: 900 },
    });
    const contextB = await browser.newContext({
      baseURL: origin,
      colorScheme: "light",
      viewport: { width: 1424, height: 900 },
    });
    await setupAccounts(contextA.request, contextB.request, modelProvider);
    const a = await invoke(contextA.request, accountCommands.getSession, {});
    const b = await invoke(contextB.request, accountCommands.getSession, {});
    async function bind(context: BrowserContext, identity: typeof a) {
      const runtime = new Runtime();
      const cookie = (await context.cookies(origin))
        .map(({ name, value }) => `${name}=${value}`)
        .join("; ");
      await runtime.parent({
        type: "bind",
        serverOrigin: origin,
        accountId: identity.member.id,
        workspaceId: identity.workspace.id,
        sessionCookie: cookie,
      });
      const endpoint = await listen(origin, (name, input, signal) =>
        runtime.command(name, input, { signal }),
      );
      return {
        discovery: endpoint.discovery,
        async close() {
          await runtime.shutdown();
          endpoint.server.closeAllConnections();
          await new Promise<void>((resolve) =>
            endpoint.server.close(() => resolve()),
          );
        },
      };
    }
    let author = await bind(contextA, a);
    const reader = await bind(contextB, b);
    const local = (who: typeof author, name: string, body: object) =>
      fetch(`${who.discovery.baseUrl}/api/commands/${name}`, {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${who.discovery.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    async function open(context: BrowserContext, who: typeof author) {
      await context.addInitScript((discovery) => {
        if (window === window.top)
          Object.defineProperty(window, "workSystemLocal", {
            value: { discovery: async () => discovery },
          });
      }, who.discovery);
      return context.newPage();
    }
    const saved: string[] = [];
    async function register(page: Page, alias: string) {
      const dialog = page.getByRole("dialog", { name: "Add model" });
      await dialog.getByRole("tab", { name: "API key" }).click();
      await dialog.getByRole("combobox", { name: "Provider" }).click();
      await page.getByRole("option", { name: /OpenAI.compatible/i }).click();
      await dialog.getByRole("textbox", { name: "Base URL" }).fill(baseUrl);
      await dialog.getByLabel("API key", { exact: true }).fill(apiKey);
      await dialog
        .getByRole("button", { name: "Connect", exact: true })
        .click();
      await dialog
        .getByRole("textbox", { name: "Alias for Fixture Compatible" })
        .fill(alias);
      const result = page.waitForResponse((response) =>
        response.url().endsWith("/api/commands/aiModel.create"),
      );
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      const response = await result;
      expect(response.status()).toBe(200);
      const model = aiModelCommands.create.output.parse(await response.json());
      expect(model.models[0]).toMatchObject({
        modelId: "fixture-compatible",
        alias,
        displayName: "Fixture Compatible",
        efforts: ["high"],
      });
      saved.push(model.id);
      await expect(dialog).toBeHidden();
      return model;
    }
    const openAddAgent = (page: Page) =>
      page
        .locator('[data-slot="tab-header"]:visible')
        .getByRole("button", { name: "Add agent", exact: true })
        .click();
    const shot = (page: Page, label: string) =>
      page.screenshot({
        path: info.outputPath(`${label}.png`),
        animations: "disabled",
      });
    try {
      const pageA = await open(contextA, author);
      const pageB = await open(contextB, reader);
      const credential = {
        method: "local_llm",
        provider: "ollama",
        baseUrl: baseUrl.replace(/\/v1$/, "/llm/v1"),
        apiKey,
      };
      const preview = await local(reader, "local.models.connect", credential);
      expect(preview.status).toBe(200);
      const { connectionId } = z
        .object({ connectionId: z.uuid() })
        .parse(await preview.json());
      const localLlm = await invoke(contextB.request, aiModelCommands.create, {
        scope: "personal",
        method: credential.method,
        provider: credential.provider,
        models: [{ modelId: "fixture-no-tools", alias: "No tool calls" }],
      });
      saved.push(localLlm.id);
      const savedLlm = await local(reader, "local.models.save", {
        connectionId,
        modelId: localLlm.id,
      });
      expect(savedLlm.status).toBe(200);

      await pageB.goto(`${origin}/#/agents`);
      await openAddAgent(pageB);
      const agentDialog = pageB.getByRole("dialog", { name: "Add agent" });
      const incompatible = agentDialog.getByRole("checkbox", {
        name: /^No tool calls/,
      });
      await expect(incompatible).toBeDisabled();
      await expect(
        agentDialog.getByText("Codex can't run this model.", { exact: true }),
      ).toBeVisible();
      expect(calls).toContain("POST /llm/api/show");
      await shot(pageB, "incompatible-model");
      await agentDialog.getByRole("button", { name: "Add model" }).click();
      await invoke(contextB.request, aiModelCommands.remove, {
        aiModelId: localLlm.id,
      });
      const personal = await register(pageB, "Private Endpoint");
      expect(personal.scope).toBe("personal");
      await expect(
        agentDialog.getByText("Private Endpoint", { exact: true }),
      ).toBeVisible();
      for (const width of [1424, 710, 480]) {
        await pageB.setViewportSize({ width, height: 900 });
        await shot(pageB, `${width}-add-agent`);
      }
      await agentDialog
        .getByRole("button", { name: "Add", exact: true })
        .click();
      await expect(agentDialog).toBeHidden();
      const scopeB = {
        expectedWorkspaceId: b.workspace.id,
        expectedMemberId: b.member.id,
      };
      const registration = await local(
        reader,
        "local.agent.registrations.get",
        scopeB,
      );
      expect(registration.status).toBe(200);
      const { agents } = z
        .object({
          agents: z.array(
            z.object({
              aiModelId: z.uuid(),
              connectionId: z.string(),
              model: z.string(),
            }),
          ),
        })
        .parse(await registration.json());
      expect(agents).toHaveLength(1);
      expect(agents[0]?.aiModelId).toBe(personal.id);
      const channel = await invoke(
        contextB.request,
        conversationCommands.createChannel,
        {
          name: "path-one-verification",
        },
      );
      const started = await local(reader, "local.agent.start", {
        ...scopeB,
        ...agents[0],
        harness: "codex",
        projectId: null,
        parentThreadId: null,
        channelId: channel.id,
        model: "fixture-compatible",
        prompt: "Verify the direct provider.",
      });
      expect(started.status).toBe(200);
      const { threadId } = z
        .object({ threadId: z.uuid() })
        .parse(await started.json());
      await expect
        .poll(async () => {
          const trace = await readFile(env.WS_SIDE_TRACE, "utf8");
          return trace
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .filter((receipt) => receipt.method === "fixture/modelRoute");
        })
        .toEqual([
          expect.objectContaining({
            ok: true,
            dedicatedKey: true,
            excluded: true,
          }),
        ]);
      expect(calls).toContain("POST /v1/responses");
      await expect
        .poll(async () => {
          const { records } = await invoke(
            contextB.request,
            aiModelCommands.listUsage,
            { aiModelId: personal.id },
          );
          return records;
        })
        .toEqual([
          expect.objectContaining({
            purpose: "agent_run",
            modelId: "fixture-compatible",
            targetId: threadId,
            memberId: b.member.id,
            inputTokens: null,
            outputTokens: null,
          }),
        ]);

      await pageB.setViewportSize({ width: 1424, height: 900 });
      await pageB.goto(`${origin}/#/sent`);
      await pageB
        .getByRole("toolbar", { name: "Floating tabs" })
        .getByRole("button", { name: "New floating tab" })
        .click();
      await pageB.evaluate(() => location.assign("#/agents"));
      const floating = pageB.locator(
        '[data-slot="floating-tab-dialog"]:visible',
      );
      await floating.getByRole("button", { name: "Add agent" }).click();
      await expect(
        agentDialog.getByText("Private Endpoint", { exact: true }),
      ).toBeVisible();
      await shot(pageB, "floating-add-agent");
      await agentDialog.getByRole("button", { name: "Cancel" }).click();
      await floating
        .getByRole("button", { name: "Close", exact: true })
        .first()
        .click();
      await pageB.goto(`${origin}/#/agents`);
      const tab = pageB
        .locator(".ws-top .ws-tab")
        .filter({ hasText: "Agents" })
        .first();
      const tabBox = await tab.boundingBox();
      const paneBox = await pageB.locator(".ws-pane").first().boundingBox();
      if (!tabBox || !paneBox) throw new Error("Missing Agents drag surface.");
      await pageB.mouse.move(
        tabBox.x + tabBox.width / 2,
        tabBox.y + tabBox.height / 2,
      );
      await pageB.mouse.down();
      await pageB.mouse.move(
        paneBox.x + paneBox.width * 0.995,
        paneBox.y + paneBox.height / 2,
        { steps: 18 },
      );
      await pageB.mouse.up();
      const drawer = pageB.locator('[data-slot="drawer-tab"]:visible');
      await drawer.getByRole("button", { name: "Add agent" }).click();
      await expect(
        agentDialog.getByText("Private Endpoint", { exact: true }),
      ).toBeVisible();
      await shot(pageB, "drawer-add-agent");
      await agentDialog.getByRole("button", { name: "Cancel" }).click();

      await pageA.goto(`${origin}/#/workspace-models`);
      await pageA
        .locator(".ws-pane:visible header")
        .getByRole("button", { name: "Add model" })
        .click();
      const shared = await register(pageA, "Workspace Endpoint");
      expect(shared.scope).toBe("workspace");
      const scopeA = {
        expectedWorkspaceId: a.workspace.id,
        expectedMemberId: a.member.id,
      };
      await author.close();
      author = await bind(contextA, a);
      const aOptions = await local(author, "local.models.agentOptions", scopeA);
      expect(aOptions.ok).toBe(true);
      expect(await aOptions.json()).toEqual({
        options: [{ aiModelId: shared.id }],
      });
      const bOptions = await local(reader, "local.models.agentOptions", scopeB);
      expect(await bOptions.json()).toEqual({
        options: [{ aiModelId: personal.id }],
      });
      const denied = await local(reader, "local.models.saveWorkspace", {
        ...scopeB,
        aiModelId: shared.id,
        credential: {
          provider: "compatible",
          method: "api_key",
          baseUrl,
          apiKey,
        },
      });
      expect(denied.status).toBe(404);
      const { models: visible } = await invoke(
        contextB.request,
        aiModelCommands.list,
        {},
      );
      expect(visible.find(({ id }) => id === shared.id)?.keyLast4).toBe(
        apiKey.slice(-4),
      );
      expect(JSON.stringify(visible)).not.toContain(apiKey);
      expect(calls).toEqual(
        expect.arrayContaining(["GET /v1/models", "POST /v1/chat/completions"]),
      );
    } finally {
      for (const id of saved) {
        await local(author, "local.models.remove", { modelId: id });
        await local(reader, "local.models.remove", { modelId: id });
      }
      await author.close();
      await reader.close();
      await contextA.close();
      await contextB.close();
    }
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
