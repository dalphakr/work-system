import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { fileCommands } from "@work-system/protocol/projects";
import { openDatabase } from "../../../packages/db/src/connection.ts";
import {
  members,
  session as sessions,
  user,
  workspaces,
} from "../../../packages/db/src/schema/account.ts";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "../../../packages/db/src/schema/projects.ts";
import { context } from "../../server/src/context.ts";
import { requests } from "../../server/src/modules/account/request.ts";
import { register as plugins } from "../../server/src/modules/plugins/index.ts";
import { stopAllPlugins } from "../../server/src/modules/plugins/runtime.ts";
import { readProject } from "../../server/src/modules/projects/access";
import { requireProject } from "../../server/src/modules/projects/access.ts";
import { registerPulls } from "../../server/src/modules/projects/pulls";
import { Registry } from "../../server/src/registry.ts";
import {
  connectTemplateDevice,
  exerciseTemplateCreation,
} from "./crm-template-flow";

test("CRM and Project Files use the same template dialog and open created Company files", async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), "ws-web-plugin-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const dbConnection = await openDatabase(dir);
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const crm = fileURLToPath(
    new URL(
      "../../local/skills/work-system-plugin/examples/crm/",
      import.meta.url,
    ),
  );
  const registry = new Registry(),
    actor = {
      memberId: randomUUID(),
      workspaceId: randomUUID(),
      role: "owner" as const,
    },
    projectId = randomUUID();
  const member = {
    id: actor.memberId,
    name: "CRM tester",
    email: "crm@example.test",
    role: actor.role,
    active: true,
  };
  const workspace = { id: actor.workspaceId, name: "CRM workspace" };
  const customer = "Customers/Hanbit.company";
  const profile = JSON.stringify({
    name: "Hanbit",
    status: "Lead",
    owner: "CRM tester",
  });
  const files: Record<string, string> = {
    [`${customer}/profile.json`]: profile,
    [`${customer}/notes.md`]: "First meeting",
    [`${customer}/entity.json`]: "{}",
  };
  const service = createServer(async (req, res) => {
    try {
      const name = resolve(
        dist,
        `.${decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname)}`,
      );
      if (name !== resolve(dist) && !name.startsWith(resolve(dist) + sep)) {
        res.writeHead(404).end();
        return;
      }
      const path = name === resolve(dist) ? join(dist, "index.html") : name;
      const mime: Record<string, string> = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".woff2": "font/woff2",
        ".svg": "image/svg+xml",
      };
      res
        .writeHead(200, {
          "content-type": mime[extname(path)] ?? "application/octet-stream",
        })
        .end(await readFile(path));
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
  let device: Awaited<ReturnType<typeof connectTemplateDevice>> | undefined;
  try {
    const db = dbConnection.db;
    await db.insert(workspaces).values(workspace);
    await db
      .insert(user)
      .values({ id: member.id, name: member.name, email: member.email });
    await db
      .insert(members)
      .values({ id: member.id, workspaceId: workspace.id, role: "owner" });
    await db.insert(projects).values({
      id: projectId,
      workspaceId: workspace.id,
      name: "CRM project",
      identifier: "CRM",
      repositoryId: "crm",
      repository: "fixture/crm",
      visibility: "public",
      defaultBranch: "main",
    });
    await db
      .insert(projectMembers)
      .values({ projectId, userId: member.id, role: "owner" });
    await db.insert(repositoryGrants).values({
      projectId,
      memberId: member.id,
      state: "granted",
      login: "fixture-owner",
    });
    const project = await db.transaction((tx) =>
      readProject(tx, actor, projectId),
    );
    if (!project) throw Error("Missing readable project");
    registerPulls(registry);
    registry.register(fileCommands.listTree, async ({ projectId: id }, ctx) => {
      await requireProject(ctx, id);
      return { revision: "1".repeat(40), paths: Object.keys(files) };
    });
    registry.register(
      fileCommands.read,
      async ({ projectId: id, path }, ctx) => {
        await requireProject(ctx, id);
        const content = files[path];
        if (content === undefined) throw new Error("Missing fixture file");
        return { revision: "1".repeat(40), path, encoding: "utf8", content };
      },
    );
    const packageFiles = await Promise.all(
      (await readdir(crm, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const path = join(entry.parentPath, entry.name);
          return { path: relative(crm, path), bytes: await readFile(path) };
        }),
    );
    plugins(registry, {
      fileIndex: async (ctx, id) => {
        await requireProject(ctx, id);
        return {
          paths: Object.keys(files),
          modifiedAt: async () => "2026-11-28T00:00:00Z",
        };
      },
      candidates: async (ctx, id) => {
        await requireProject(ctx, id);
        return ["plugins/crm"];
      },
      read: async (ctx, source) => {
        await requireProject(ctx, source.projectId);
        return {
          projectId,
          path: "plugins/crm",
          commitSha: "1".repeat(40),
          treeSha: "1".repeat(40),
          files: packageFiles,
        };
      },
    });
    const session = {
      sessionId: randomUUID(),
      secret: randomUUID(),
      setupCode: randomUUID(),
      headers: new Headers(),
      responseHeaders: new Headers(),
      address: "127.0.0.1",
      origin: "http://127.0.0.1",
    };
    await db.insert(sessions).values({
      id: session.sessionId,
      userId: member.id,
      token: randomUUID(),
      client: "desktop",
      expiresAt: new Date(Date.now() + 3600000),
    });
    const invoke = async (name: string, input: unknown) => {
      if (name === "me.get")
        return {
          member,
          workspace,
          preferences: { navigation: {}, sidebarOpenMode: "preview" },
        };
      if (name === "projects.get") return project;
      return requests.run(session, () =>
        db.transaction(async (tx) => {
          const cmd = registry.commands.get(name);
          if (!cmd) throw new Error(`Unknown command: ${name}`);
          return cmd.run(input, context(tx, actor));
        }),
      );
    };
    await invoke("plugin.add", {
      projectId,
      path: "plugins/crm",
      runOn: "server",
      env: {},
    });
    const catalog = pluginCommands.list.output.parse(
      await invoke("plugin.list", {}),
    );
    const plugin = catalog.plugins[0];
    expect(plugin?.displayName).toBe("CRM");
    if (!plugin) throw new Error("Missing CRM");
    await page.route("**/api/commands/*", async (route) => {
      const name = decodeURIComponent(
        new URL(route.request().url()).pathname.split("/").pop() ?? "",
      );
      if (name.startsWith("local.")) return route.continue();
      try {
        let value: unknown;
        if (registry.commands.has(name) || name === "me.get")
          value = await invoke(name, route.request().postDataJSON());
        else if (name === "server.getInfo")
          value = {
            workspace,
            workspaceModelRequired: false,
            setupRequired: false,
            setup_state: "ready",
            setupCodeRequired: false,
            emailEnabled: false,
            version: "0.1",
          };
        else if (name === "unread.getSummary")
          value = {
            home: 0,
            dm: 0,
            threads: 0,
            notifications: 0,
            dock: 0,
            channels: [],
            unreadChannelIds: [],
            unreadThreadIds: [],
          };
        else if (name === "projects.list" || name === "projects.browse")
          value = { projects: [project] };
        else if (name === "projects.get") value = project;
        else if (name === "member.list") value = { members: [member] };
        else if (name === "navigation.checkLocations") {
          const locations =
            (route.request().postDataJSON()?.locations as unknown[]) ?? [];
          value = { readable: locations.map(() => true) };
        } else value = [];
        await route.fulfill({ json: value });
      } catch (e) {
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: "fixture_error",
              message: e instanceof Error ? e.message : "Command failed.",
            },
          },
        });
      }
    });
    service.listen(0, "127.0.0.1");
    await once(service, "listening");
    const address = service.address();
    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const base = `http://127.0.0.1:${address.port}`;
    device = await connectTemplateDevice({
      page,
      base,
      dir,
      crm,
      projectId,
      workspaceId: workspace.id,
      memberId: member.id,
      invoke,
    });
    await page.goto(base);
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    await page.getByRole("button", { name: "CRM", exact: true }).click();
    const guest = page
      .frameLocator('iframe[title="CRM"]')
      .frameLocator('iframe[title="Plugin content"]');
    const hanbitRow = guest
      .getByRole("row")
      .filter({ has: guest.getByRole("button", { name: /^Hanbit/ }) })
      .first();
    await expect(hanbitRow).toBeVisible({ timeout: 15000 });
    await expect(hanbitRow.getByText("Lead", { exact: true })).toBeVisible();
    await expect(
      hanbitRow.getByText(/Customers\/Hanbit\.company/),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("crm-global.png") });
    await exerciseTemplateCreation(page, guest, device.root, crm, info);
    // 07 CF-07/CF-26 (P-144): custom folder files open from the linked local folder.
    const file = {
      source: "installed",
      pluginId: plugin.id,
      entrypoint: "file",
      projectId,
      filePath: customer,
      fileSource: "local",
    };
    await page.goto(
      `${base}/#/plugin/${encodeURIComponent(JSON.stringify(file))}`,
    );
    await page.reload();
    const fileGuest = page
      .frameLocator('iframe[title="Hanbit.company"]')
      .frameLocator('iframe[title="Plugin content"]');
    await expect(
      fileGuest.getByText("Hanbit", { exact: true }).first(),
    ).toBeVisible({ timeout: 15000 });
    const notes = fileGuest.getByRole("textbox", {
      name: "Notes",
      exact: true,
    });
    await expect(notes).toHaveValue("# Notes\n");
    await expect(notes).toBeEditable();
    await page.screenshot({ path: info.outputPath("crm-file.png") });
  } finally {
    await device?.close();
    service.closeAllConnections();
    if (service.listening)
      await new Promise<void>((done) => service.close(() => done()));
    await stopAllPlugins();
    await dbConnection.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
