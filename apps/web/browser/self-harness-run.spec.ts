import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { z } from "zod";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { listen } from "../../local/src/http.ts";
import { Runtime } from "../../local/src/runtime.ts";

// One chat completions chunk from the scripted model.
function chunk(delta: object, finish: string | null) {
  return `data: ${JSON.stringify({
    id: "fixture",
    object: "chat.completion.chunk",
    model: "fixture-chat",
    created: 1,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

test(
  "the Work System harness offers its skills, shows its command approval card, to-do list and work log on the actual device run",
  {
    tag: "@self-harness",
  },
  async ({ browser, workspaceURL, workspaceDataDir, modelProvider }, info) => {
    test.skip(process.platform !== "darwin", "Device models use the keychain");
    const owner = await browser.newContext({
      baseURL: workspaceURL,
      colorScheme: "light",
      viewport: { width: 1424, height: 920 },
    });
    const member = await browser.newContext({ baseURL: workspaceURL });
    const steps: (string | { name: string; args: object }[])[] = [
      [{ name: "bash", args: { command: "touch approved.txt" } }],
      [
        {
          name: "update_plan",
          args: {
            plan: [
              { step: "Create the file", status: "completed" },
              { step: "Report back", status: "in_progress" },
            ],
          },
        },
      ],
      "Created approved.txt.",
      [{ name: "write", args: { path: "full.txt", content: "full\n" } }],
      "Created full.txt.",
      JSON.stringify({
        findings: [
          {
            title: "[P2] Remove the empty marker file",
            body: "full.txt is empty and nothing reads it.",
            confidence_score: 0.7,
            priority: 2,
            code_location: {
              absolute_file_path: "full.txt",
              line_range: { start: 1, end: 1 },
            },
          },
        ],
        overall_correctness: "patch is correct",
        overall_explanation: "The change only adds marker files.",
        overall_confidence_score: 0.7,
      }),
    ];
    const prompts: string[] = [];
    const provider = createServer(async (req, res) => {
      if (req.url === "/v1/models") {
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ data: [{ id: "fixture-chat" }] }));
        return;
      }
      let body = "";
      for await (const part of req) body += part;
      // Answers the key check that local.models.connect sends before saving the connection.
      if (!JSON.parse(body).stream) {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "OK" } }],
          }),
        );
        return;
      }
      prompts.push(body);
      const step = steps.shift() ?? "Done.";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (typeof step === "string") {
        res.write(chunk({ role: "assistant", content: step }, null));
        res.write(chunk({}, "stop"));
      } else {
        res.write(
          chunk(
            {
              role: "assistant",
              content: null,
              tool_calls: step.map((call, index) => ({
                index,
                id: `call_${randomUUID().slice(0, 8)}`,
                type: "function",
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              })),
            },
            null,
          ),
        );
        res.write(chunk({}, "tool_calls"));
      }
      res.end("data: [DONE]\n\n");
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const port = z.object({ port: z.number() }).parse(provider.address()).port;
    const env = {
      WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
      // The run reads no MCP servers from this Mac's own Codex configuration.
      CODEX_HOME: join(workspaceDataDir, "codex"),
    };
    const previous = Object.fromEntries(
      Object.keys(env).map((name) => [name, process.env[name]]),
    );
    Object.assign(process.env, env);
    const runtime = new Runtime();
    let endpoint: Awaited<ReturnType<typeof listen>> | undefined;
    let modelId: string | undefined;
    try {
      await setupAccounts(owner.request, member.request, modelProvider);
      const page = await owner.newPage();
      const session = await invoke(
        page.request,
        accountCommands.getSession,
        {},
      );
      const list = await owner.request.post("/api/commands/channel.list", {
        data: { joinedOnly: true },
      });
      const channel = (await list.json()).find(
        (row: { isDefault: boolean }) => row.isDefault,
      );
      await runtime.parent({
        type: "bind",
        accountId: session.member.id,
        workspaceId: session.workspace.id,
        serverOrigin: workspaceURL,
        sessionCookie: (await owner.cookies())
          .map(({ name, value }) => `${name}=${value}`)
          .join("; "),
      });
      // A model registered on this device, as Add model does without workspace access.
      const model = await invoke(owner.request, aiModelCommands.create, {
        method: "api_key",
        provider: "compatible",
        scope: "personal",
        models: [{ modelId: "fixture-chat", alias: "Fixture" }],
      });
      modelId = model.id;
      const draft = await runtime.command("local.models.connect", {
        method: "api_key",
        provider: "compatible",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: randomUUID(),
      });
      await runtime.command("local.models.save", {
        modelId,
        connectionId: z.object({ connectionId: z.string() }).parse(draft)
          .connectionId,
      });
      const scope = {
        expectedMemberId: session.member.id,
        expectedWorkspaceId: session.workspace.id,
      };
      const folder = await runtime.command("local.agent.workspaceFolder.get", {
        workspaceName: session.workspace.name,
      });
      const folderPath = z.object({ path: z.string() }).parse(folder).path;
      // A project skill the / menu offers for this harness.
      const skillFolder = join(
        folderPath,
        ".agents",
        "skills",
        "release-notes",
      );
      mkdirSync(skillFolder, { recursive: true });
      // A git folder also offers Review in the / menu (04 4-15).
      execFileSync("git", ["init", "-q"], { cwd: folderPath });
      writeFileSync(
        join(skillFolder, "SKILL.md"),
        "---\nname: release-notes\ndescription: Write release notes for a change.\n---\nWrite short release notes.\n",
      );
      endpoint = await listen(workspaceURL, (name, input) =>
        runtime.command(name, input),
      );
      await page.addInitScript((discovery) => {
        Object.assign(window, {
          workSystemLocal: { discovery: async () => discovery },
        });
      }, endpoint.discovery);
      // Register from the dialog with a personal device model and no ChatGPT plan.
      await page.goto("/#/agents");
      await page
        .locator('[data-slot="tab-header"]:visible')
        .getByRole("button", { name: "Add agent", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Add agent" });
      await dialog.getByRole("combobox", { name: "Harness" }).click();
      await page
        .getByRole("option", { name: "Work System", exact: true })
        .click();
      const fixture = dialog.getByRole("checkbox", { name: /^Fixture/ });
      await expect(fixture).toBeChecked();
      await dialog.getByRole("button", { name: "Add", exact: true }).click();
      await expect(dialog).toBeHidden();
      const saved = await runtime.command(
        "local.agent.registrations.get",
        scope,
      );
      expect(
        z.object({ agents: z.array(z.unknown()) }).parse(saved).agents,
      ).toContainEqual(
        expect.objectContaining({
          harness: "work-system",
          model: "fixture-chat",
          aiModelId: modelId,
        }),
      );
      await page.goto(`/#/channel/${channel.id}`);
      const field = page
        .locator('[data-slot="composer-input"] [contenteditable="true"]')
        .first();
      await field.click();
      await page.getByRole("tab", { name: "Write with AI" }).first().click();
      await field.click();
      // The menu reads the skills only after the device's Agent selection has loaded.
      await expect(page.getByText("Fixture").first()).toBeVisible();
      // The / menu opens at the start of an empty line (04 4-15).
      await page.keyboard.type("/release");
      const skill = page.getByRole("option", { name: /release-notes/ });
      await expect(skill).toBeVisible({ timeout: 15000 });
      await page.screenshot({ path: info.outputPath("skill-menu-1424.png") });
      await skill.click();
      // The chip brings its own space, so the prompt's words stay apart.
      await page.keyboard.type("Create approved.txt");
      await expect(
        page.getByRole("button", { name: "Send", exact: true }).first(),
      ).toBeEnabled();
      await page.keyboard.press("Enter");
      const allow = page.getByRole("button", { name: /Allow once/ }).first();
      await expect(allow).toBeVisible({ timeout: 30000 });
      // The chip reaches the model as the skill's instructions.
      expect(prompts[0]).toContain("release-notes");
      expect(prompts[0]).toContain("Write short release notes.");
      expect(prompts[0]).toContain("/release-notes Create approved.txt");
      await expect(page.getByText("touch approved.txt").first()).toBeVisible();
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 920 });
        await expect(allow).toBeVisible();
        await page.screenshot({
          path: info.outputPath(`approval-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1424, height: 920 });
      await allow.click();
      await expect(page.getByText("Created approved.txt.").first()).toBeVisible(
        {
          timeout: 30000,
        },
      );
      await page.screenshot({ path: info.outputPath("answer-1424.png") });
      // The run worked in the workspace folder on this device.
      expect(existsSync(join(folderPath, "approved.txt"))).toBe(true);
      for (const width of [710, 480]) {
        await page.setViewportSize({ width, height: 920 });
        await page.screenshot({ path: info.outputPath(`answer-${width}.png`) });
      }
      await page.setViewportSize({ width: 1424, height: 920 });
      // A Full access reply runs the command without an approval card (#2216).
      await page
        .getByRole("button", { name: /^Thread permissions/ })
        .last()
        .click();
      await page.getByRole("menuitemradio", { name: "Full access" }).click();
      await page.getByRole("button", { name: "Use full access" }).click();
      const reply = page
        .locator('[data-slot="composer-input"] [contenteditable="true"]')
        .last();
      await reply.click();
      await page.keyboard.type("Create full.txt");
      await page.keyboard.press("Enter");
      await expect(
        page.getByText("Created full.txt.").filter({ visible: true }).first(),
      ).toBeVisible({ timeout: 30000 });
      await expect(
        page.getByRole("button", { name: /Allow once/ }),
      ).toHaveCount(0);
      expect(existsSync(join(folderPath, "full.txt"))).toBe(true);
      // The thread keeps Full access for the next prompt (04 4-7).
      await expect(
        page
          .getByRole("button", { name: "Thread permissions, Full access" })
          .last(),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath("full-access-1424.png") });
      // Undo file changes puts back what the run's write tool changed (04 4-14).
      const undoButtons = page
        .getByRole("button", { name: "Undo file changes" })
        .filter({ visible: true });
      const undoCount = await undoButtons.count();
      const restoreDialog = page.getByRole("dialog", {
        name: "Undo file changes?",
      });
      // The layout changes with the width, so the preview opens at each width.
      for (const width of [480, 710, 1424]) {
        await page.setViewportSize({ width, height: 920 });
        await undoButtons.last().click();
        await expect(restoreDialog.getByText("full.txt")).toBeVisible();
        await page.screenshot({
          path: info.outputPath(`restore-${width}.png`),
        });
        if (width !== 1424) await page.keyboard.press("Escape");
        await expect(restoreDialog).toHaveCount(width === 1424 ? 1 : 0);
      }
      // A file changed after the run is never overwritten, and the reply says why.
      writeFileSync(join(folderPath, "full.txt"), "changed by a person\n");
      await restoreDialog
        .getByRole("button", { name: "Restore files" })
        .click();
      await expect(restoreDialog).toHaveCount(0);
      await expect(
        page.getByText(
          "These files changed after this run, so they can’t be restored: full.txt.",
        ),
      ).toBeVisible();
      expect(readFileSync(join(folderPath, "full.txt"), "utf8")).toBe(
        "changed by a person\n",
      );
      await page.screenshot({
        path: info.outputPath("restore-changed-1424.png"),
      });
      // Once the file holds what the run wrote again, the run can be restored.
      writeFileSync(join(folderPath, "full.txt"), "full\n");
      await page.reload();
      await expect(undoButtons).toHaveCount(undoCount, { timeout: 30000 });
      await undoButtons.last().click();
      await expect(restoreDialog.getByText("full.txt")).toBeVisible();
      await restoreDialog
        .getByRole("button", { name: "Restore files" })
        .click();
      await expect(restoreDialog).toHaveCount(0);
      expect(existsSync(join(folderPath, "full.txt"))).toBe(false);
      // The restored run has nothing left to restore.
      await expect(undoButtons).toHaveCount(undoCount - 1);
      await page.screenshot({ path: info.outputPath("restored-1424.png") });
      // Compact context names the Work System harness as its source (04 4-16).
      await reply.click();
      await page.keyboard.type("/comp");
      const compactOption = page
        .getByRole("listbox")
        .getByRole("option", { name: /^Compact context/ });
      await expect(compactOption).toBeVisible({ timeout: 15000 });
      await expect(compactOption).toContainText("Work System");
      await page.screenshot({ path: info.outputPath("compact-menu-1424.png") });
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      // Review runs Codex's reviewer on the folder's git changes (04 4-15).
      await reply.click();
      await page.keyboard.type("/rev");
      const review = page
        .getByRole("listbox")
        .getByRole("option", { name: /^Review/ });
      await expect(review).toBeVisible({ timeout: 15000 });
      await page.screenshot({ path: info.outputPath("review-menu-1424.png") });
      await review.click();
      const targets = page.getByRole("dialog", { name: "Review target" });
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 920 });
        await expect(targets).toBeVisible();
        await page.screenshot({
          path: info.outputPath(`review-targets-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1424, height: 920 });
      await targets
        .getByRole("option", { name: /Uncommitted changes/ })
        .click();
      await expect(
        page
          .getByText("The change only adds marker files.")
          .filter({ visible: true })
          .first(),
      ).toBeVisible({ timeout: 30000 });
      await expect(
        page
          .getByText("[P2] Remove the empty marker file", { exact: false })
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      expect(prompts.at(-1)).toContain("# Review guidelines:");
      for (const width of [1424, 710, 480]) {
        await page.setViewportSize({ width, height: 920 });
        await page.screenshot({
          path: info.outputPath(`review-answer-${width}.png`),
        });
      }
      await page.setViewportSize({ width: 1424, height: 920 });
      // The same run in a floating tab, then in the Drawer.
      const tab = page
        .locator(".ws-top .ws-tab")
        .filter({ hasText: "Create approved.txt" });
      await tab.getByRole("button").first().click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Move to floating tab" })
        .click();
      const floating = page.locator('[data-slot="floating-tab-dialog"]');
      await expect(
        floating
          .getByText("Created approved.txt.")
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath("floating-1424.png") });
      await floating.getByRole("button", { name: "Minimize" }).click();
      await expect(floating).toHaveCount(0);
      const floatingTab = page
        .getByRole("toolbar", { name: "Floating tabs" })
        .locator(".ws-tab")
        .getByRole("button")
        .first();
      const from = await floatingTab.boundingBox();
      const pane = await page.locator(".ws-pane:visible").first().boundingBox();
      if (!from || !pane) throw Error("Expected the floating tab and the pane");
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        pane.x + pane.width * 0.995,
        pane.y + pane.height / 2,
        { steps: 18 },
      );
      await page.mouse.up();
      const drawer = page.locator('[data-slot="drawer-tab"]:visible');
      await expect(
        drawer
          .getByText("Created approved.txt.")
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
      await page.screenshot({ path: info.outputPath("drawer-1424.png") });
    } finally {
      if (modelId)
        await runtime
          .command("local.models.remove", { modelId })
          .catch(() => {});
      await owner.close();
      await member.close();
      if (endpoint) {
        endpoint.server.closeAllConnections();
        await new Promise<void>((resolve) =>
          endpoint?.server.close(() => resolve()),
        );
      }
      await runtime.shutdown();
      provider.closeAllConnections();
      provider.close();
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  },
);
