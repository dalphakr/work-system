import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { test } from "../../../tests/e2e/project-flow/fixture";
import { repositoryName } from "../../../tests/e2e/project-flow/repository";
import { invoke } from "../../../tests/e2e/setup-accounts";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/projects";
import { Runtime } from "../../local/src/runtime";
import { layoutKey } from "../src/features/account/shell-storage";
import { pluginLocation } from "../src/features/plugins/location";
import { setupProjectPair } from "./project-pair";

test("04 15-3: replacing a CRM File replaces its chip and only the current document reaches the device run", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  projectFlow: { github, repository },
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(workspaceDataDir, "device"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("../../local/test/fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_SETTINGS: "1",
    WS_FIXTURE_PLAN: "default",
    WS_FIXTURE_PLUGIN_SKILLS: "[]",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  const runtime = new Runtime();
  let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    const { ownerSession: session, project } = await setupProjectPair(
      owner.request,
      peer.request,
      workspaceURL,
      modelProvider,
      github,
    );
    const crm = fileURLToPath(
      new URL(
        "../../local/skills/work-system-plugin/examples/crm/",
        import.meta.url,
      ),
    );
    await cp(crm, join(repository.worktree, "plugins/crm"), {
      recursive: true,
    });
    const names = ["Alpha", "Bravo"];
    for (const name of names) {
      const folder = join(repository.worktree, `${name}.company`);
      await cp(join(crm, "templates/company"), folder, { recursive: true });
      await writeFile(
        join(folder, "profile.json"),
        JSON.stringify({ name, status: "Lead", owner: "", contacts: [] }),
      );
    }
    await git(
      repository.worktree,
      "add",
      "--",
      "plugins",
      ...names.map((name) => `${name}.company`),
    );
    await git(
      repository.worktree,
      "commit",
      "-m",
      "Add CRM and two company records",
    );
    await git(repository.worktree, "push", repository.bare, "main");
    const plugin = await invoke(owner.request, pluginCommands.add, {
      projectId: project.id,
      path: "plugins/crm",
      commitSha: await repository.ref("main"),
      runOn: "server",
      env: {},
    });
    const channels = await owner.request.post("/api/commands/channel.list", {
      data: { joinedOnly: true },
    });
    const channelId = (await channels.json()).find(
      (v: { isDefault: boolean }) => v.isDefault,
    ).id;
    const thread = await invoke(
      owner.request,
      conversationCommands.createThread,
      { channelId, body: "Review the current company" },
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
        .map((c) => `${c.name}=${c.value}`)
        .join("; "),
    });
    if (!runtime.projects || !runtime.agents)
      throw Error("Missing authenticated device");
    await runtime.projects.command("local.connectFolder", {
      projectId: project.id,
      repository: repositoryName,
      defaultBranch: "main",
      method: "existing",
      ...(await runtime.projects.grant(repository.worktree)),
    });
    process.env.WS_FIXTURE_PLUGIN_SKILLS = JSON.stringify(
      (await runtime.agents.pluginSkills?.()) ?? [],
    );
    const choice = {
      connectionId: runtime.agents.connection("codex"),
      model: "fixture-model",
      effort: "",
    };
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
    sidecar = await listen(workspaceURL, (name, input) =>
      runtime.command(name, input),
    );
    const page = await owner.newPage();
    // Observe the normal sandbox-proxy exchange without changing its transport.
    const acknowledgements: string[] = [];
    page.on("console", (message) => {
      if (message.text().startsWith("crm-context-ack:"))
        acknowledgements.push(message.text());
    });
    await page.addInitScript(() => {
      if (window === window.top) return;
      const pending = new Map<number, string>();
      window.addEventListener("message", ({ data, source }) => {
        if (data?.jsonrpc !== "2.0" || typeof data.id !== "number") return;
        if (
          source !== window.parent &&
          data.method === "ui/update-model-context"
        ) {
          const name = data.params?.structuredContent?.name;
          if (name === "Alpha" || name === "Bravo") pending.set(data.id, name);
        } else if (
          source === window.parent &&
          pending.has(data.id) &&
          ("result" in data || "error" in data)
        ) {
          console.debug(
            `crm-context-ack:${pending.get(data.id)}:${data.error ? "error" : "ok"}`,
          );
          pending.delete(data.id);
        }
      });
    });
    const state = {
      frames: {
        left: {
          id: "left",
          index: 0,
          entries: [
            { kind: "thread", id: thread.id, title: "Review", scroll: 0 },
          ],
        },
        right: {
          id: "right",
          index: 0,
          entries: names.map((name) => ({
            ...pluginLocation(
              {
                pluginId: plugin.id,
                entrypoint: "file",
                projectId: project.id,
                filePath: `${name}.company`,
                fileSource: "local",
              },
              `${name}.company`,
            ),
            scroll: 0,
          })),
        },
      },
      tabs: [
        { id: "main", panes: ["left", "right"], selected: "right", ratio: 0.5 },
      ],
      active: "main",
      focus: "right",
      floating: [],
      dialog: null,
      drawers: {},
      visits: [],
      closed: [],
      collapsed: true,
      app: "home",
    };
    await page.addInitScript(
      ({ discovery, key, state }) => {
        if (window !== window.top) return;
        Object.assign(window, {
          workSystemLocal: { discovery: async () => discovery },
        });
        if (!sessionStorage.getItem("crm-file-context")) {
          sessionStorage.setItem("crm-file-context", "1");
          localStorage.setItem(key, JSON.stringify(state));
        }
      },
      {
        discovery: sidecar.discovery,
        key: layoutKey(session.workspace.id, session.member.id),
        state,
      },
    );
    await page.goto("/");
    const left = page.locator('[data-frame="left"]');
    const right = page.locator('[data-frame="right"]');
    const file = right
      .frameLocator("iframe")
      .frameLocator('iframe[title="Plugin content"]');
    const input = left.locator(
      '[data-slot="composer-input"] [contenteditable="true"]',
    );
    await input.click();
    const exclude = left.getByRole("button", { name: "Don't include" });
    await expect(
      file.getByText("Alpha", { exact: true }).first(),
    ).toBeVisible();
    await expect(exclude).toHaveCount(0);
    await left.getByRole("tab", { name: "Write with AI" }).click();
    await expect(
      file.getByText("Alpha", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      left.getByText("Alpha · Lead", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(
      left.getByRole("button", { name: "Don't include" }),
    ).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("alpha-chip.png") });
    const fileTab = (name: string) =>
      page
        .getByRole("button", { name: `Close ${name}.company`, exact: true })
        .locator("..")
        .getByRole("button", { name: `${name}.company`, exact: true });
    await fileTab("Alpha").click();
    await expect(fileTab("Alpha")).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "Forward", exact: true }).click();
    await expect(
      file.getByText("Bravo", { exact: true }).first(),
    ).toBeVisible();
    await input.click();
    await expect(
      left.getByText("Bravo · Lead", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(left.getByText("Alpha · Lead", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      left.getByRole("button", { name: "Don't include" }),
    ).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("bravo-chip.png") });
    await input.fill("Review the selected company.");
    const started = page.waitForResponse(
      (response) =>
        response.url().endsWith("/local.agent.start") &&
        response.request().method() === "POST",
    );
    await left.getByRole("button", { name: "Send", exact: true }).click();
    const response = await started;
    expect(response.status()).toBe(200);
    const first = z
      .object({ runId: z.uuid(), threadId: z.uuid() })
      .parse(await response.json());
    const { pluginContexts } = response.request().postDataJSON();
    expect(pluginContexts).toEqual([
      expect.objectContaining({
        plugin: "crm",
        entrypoint: "file",
        file: "PRJA:Bravo.company",
        resource: "ui://crm/company",
        content: [{ type: "text", text: "Bravo · Lead" }],
        structuredContent: expect.objectContaining({
          name: "Bravo",
          resourceUri: "ws-file://PRJA/Bravo.company",
        }),
      }),
    ]);
    // Reopen the original Agent thread in Write. The adjacent File remains
    // in the same tab, as it does when the signed app restores this layout.
    const runList = z.object({
      runs: z.array(z.object({ id: z.uuid(), state: z.string() })),
    });
    await expect
      .poll(async () => {
        const snapshot = runList.parse(
          await runtime.command("local.agent.read", {
            ...registration,
            threadId: first.threadId,
          }),
        );
        return snapshot.runs.find((run) => run.id === first.runId)?.state;
      })
      .toBe("completed");
    await page.addInitScript(
      ({ key, state, threadId }) => {
        if (window !== window.top) return;
        state.frames.left.entries = [
          {
            kind: "local-agent-thread",
            id: threadId,
            title: "Review",
            scroll: 0,
          },
        ];
        state.frames.right.index = 1;
        state.tabs[0].selected = "left";
        state.focus = "left";
        localStorage.setItem(key, JSON.stringify(state));
      },
      {
        key: layoutKey(session.workspace.id, session.member.id),
        state,
        threadId: first.threadId,
      },
    );
    await page.goto("/");
    await expect(
      left.locator(`[data-conversation-thread="${first.threadId}"]`),
    ).toBeVisible();
    await input.click();
    await expect(
      left.getByRole("tab", { name: "Write", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      left.getByText("Bravo · Lead", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await exclude.click();
    await expect(exclude).toHaveCount(0);
    await fileTab("Bravo").click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      left.getByText("Alpha · Lead", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await expect(left.getByText("Bravo · Lead", { exact: true })).toHaveCount(
      0,
    );
    await input.fill("Continue with this company.");
    const next = page.waitForResponse(
      (r) =>
        r.url().endsWith("/local.agent.start") &&
        r.request().method() === "POST",
    );
    await left.getByRole("button", { name: "Send", exact: true }).click();
    const resumed = await next;
    expect(resumed.status()).toBe(200);
    expect((await resumed.json()).threadId).toBe(first.threadId);
    expect(resumed.request().postDataJSON().remoteThreadId).toBe(
      first.threadId,
    );
    expect(resumed.request().postDataJSON().pluginContexts).toEqual([
      expect.objectContaining({
        file: "PRJA:Alpha.company",
        content: [{ type: "text", text: "Alpha · Lead" }],
      }),
    ]);

    expect(acknowledgements).toContain("crm-context-ack:Alpha:ok");
    expect(acknowledgements).toContain("crm-context-ack:Bravo:ok");
    await info.attach("crm-context-acknowledgements", {
      body: acknowledgements.join("\n"),
      contentType: "text/plain",
    });
    await info.attach("device-start-contexts", {
      body: JSON.stringify(pluginContexts),
      contentType: "application/json",
    });
  } finally {
    await owner.close();
    await peer.close();
    if (sidecar) {
      sidecar.server.closeAllConnections();
      await new Promise<void>((done) => sidecar?.server.close(() => done()));
    }
    await runtime.shutdown();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
