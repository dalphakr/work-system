import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expect,
  type Frame,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { builtinMarkdown } from "../../../tests/e2e/builtin-document.fixture.mjs";
import { startGithub } from "../../../tests/e2e/project-flow/github";
import {
  createRepository,
  repositoryName,
} from "../../../tests/e2e/project-flow/repository";
import { listen } from "../../local/src/http";
import { git } from "../../local/src/lifetime";
import { Runtime } from "../../local/src/runtime";
import { openExternalRdbFixture } from "../../server/test/external-rdb.fixture.mjs";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const path = "query-report.md";
const source =
  '# Report\n\n```sql report_labels\nselect label from {{ "/queries/labels" }} q order by label\n```\n';
const sharedSql = "select label from public.web_input";
const warehouseSql = "select label from sales.orders order by id";

async function verifyMenu(
  page: Page,
  info: TestInfo,
  kind: "device" | "remote",
  url: string,
  branch: string,
  rdb: string,
) {
  const run = page.waitForResponse((response) => {
    const req = response.request();
    return kind === "device"
      ? response.url().endsWith("/local.plugin.runDocumentQuery")
      : response.url().endsWith("/plugin.hostCommand") &&
          req.postDataJSON()?.name === "docQuery.run";
  });
  await page.goto(url);
  const response = await run;
  expect(response.ok(), await response.text()).toBe(true);
  const result = await response.json();
  expect(result).toMatchObject({
    branch,
    rdb,
    rows: kind === "device" ? [["Existing"]] : [["first"], [null], ["last"]],
  });
  expect(result.sql).toContain(kind === "device" ? sharedSql : warehouseSql);
  expect(result.sql).not.toContain("{{");
  let frame: Frame | undefined;
  await expect
    .poll(async () => {
      for (const f of page.frames()) {
        if (
          await f.getByRole("button", { name: "Query actions" }).isVisible()
        ) {
          frame = f;
          return true;
        }
      }
      return false;
    })
    .toBe(true);
  if (!frame) throw Error("Missing the Markdown File query menu");
  if (kind === "remote")
    await expect(
      frame.getByRole("button", { name: /report_labels/ }),
    ).toContainText("Warehouse");
  const actions = frame.getByRole("button", { name: "Query actions" });
  await actions.click();
  const action = frame.getByRole("menuitem", { name: "Open in SQL editor" });
  await expect(action).toBeEnabled();
  await page.screenshot({ path: info.outputPath(kind + "-menu.png") });
  if (kind === "device") {
    // The same registered File can return cached rows from an older Runtime.
    const endpoint = "**/local.plugin.runDocumentQuery";
    await page.route(
      endpoint,
      async (route) => {
        const response = await route.fetch();
        const legacy = await response.json();
        delete legacy.rdb;
        await route.fulfill({ response, json: legacy });
      },
      { times: 1 },
    );
    const refreshAction = frame.getByRole("menuitem", { name: "Refresh" });
    const resultHeader = frame.getByRole("button", { name: /report_labels/ });
    const refresh = async () => {
      const reply = page.waitForResponse(
        (r) =>
          r.url().endsWith("/local.plugin.runDocumentQuery") &&
          r.request().postDataJSON()?.fresh === true,
      );
      await refreshAction.click();
      const response = await reply;
      expect(response.ok(), await response.text()).toBe(true);
      await expect(resultHeader).toContainText("1 row");
      await actions.click();
      return response.json();
    };
    expect(await refresh()).not.toHaveProperty("rdb");
    await expect(action).toBeDisabled();
    await page.screenshot({ path: info.outputPath("legacy-result-menu.png") });
    expect(await refresh()).toMatchObject({ rdb, branch, sql: result.sql });
    await expect(action).toBeEnabled();
  }
  const executions: string[] = [];
  page.on("request", (req) => {
    if (
      /\/(?:data\.(?:query|execute)|local\.plugin\.runDocumentQuery)$/.test(
        req.url(),
      ) ||
      (req.url().endsWith("/plugin.hostCommand") &&
        req.postDataJSON()?.name === "docQuery.run")
    )
      executions.push(req.url());
  });
  await action.click();
  const editor = page.locator('[data-slot="sql-editor-screen"]:visible');
  await expect(editor.getByRole("textbox", { name: "SQL" })).toHaveValue(
    result.sql,
  );
  await expect(
    editor
      .getByRole("combobox", { name: "Database" })
      .filter({ visible: true }),
  ).toContainText(kind === "device" ? "Workspace" : "Warehouse");
  const issueBadge = editor
    .getByText("FLOW-001", { exact: true })
    .filter({ visible: true });
  if (kind === "device") await expect(issueBadge).toBeVisible();
  else await expect(issueBadge).toHaveCount(0);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/data/${rdb}/sql` && !!url.searchParams.get("draft"),
  );
  for (const width of [1424, 1014, 784]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(editor.getByRole("textbox", { name: "SQL" })).toBeVisible();
    await page.screenshot({
      path: info.outputPath(kind + "-editor-" + width + ".png"),
    });
  }
  expect(executions).toEqual([]);
}

test("open a Markdown File query in the SQL editor on its device Issue and remote Original", async ({
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withInsertFixture(
    async ({
      a,
      db,
      host,
      databaseDir,
      rdb,
      branch,
      origin,
      projectId,
      invoke,
    }) => {
      const root = await mkdtemp(join(tmpdir(), "file-query-editor-"));
      const deviceData = await mkdtemp(join(tmpdir(), "file-query-runtime-"));
      const previousData = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      const previousServer = process.env.WORK_SYSTEM_DATA_DIR;
      process.env.WORK_SYSTEM_DATA_DIR = root;
      const previousPackages = process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
      const originalFetch = globalThis.fetch;
      process.env.WORK_SYSTEM_LOCAL_DATA_DIR = deviceData;
      process.env.WORK_SYSTEM_REFERENCE_PACKAGES = fileURLToPath(
        new URL("../../server/dist/included-plugins", import.meta.url),
      );
      const runtime = new Runtime();
      const options = {
        colorScheme: "light" as const,
        viewport: { width: 1424, height: 900 },
      };
      const context = await browser.newContext(options);
      // A connected folder routes even a pinned Git file through the device.
      const remoteContext = await browser.newContext(options);
      let warehouse:
        | Awaited<ReturnType<typeof openExternalRdbFixture>>
        | undefined;
      let github: Awaited<ReturnType<typeof startGithub>> | undefined;
      let sidecar: Awaited<ReturnType<typeof listen>> | undefined;
      try {
        await writeFile(join(root, "auth.secret"), a.state.secret, {
          mode: 0o600,
        });
        const repo = await createRepository(root);
        await writeFile(
          join(repo.worktree, path),
          [
            "# Report",
            "",
            "```sql report_labels connection=warehouse",
            warehouseSql,
            "```",
            "",
          ].join("\n"),
        );
        await git(repo.worktree, "add", "--", path);
        await git(repo.worktree, "commit", "-m", "Add query");
        await git(repo.worktree, "push", repo.bare, "main");
        await git(repo.worktree, "switch", "-c", "flow-001");
        await mkdir(join(repo.worktree, "queries"));
        await writeFile(join(repo.worktree, path), source);
        await writeFile(join(repo.worktree, "queries/labels.sql"), sharedSql);
        await git(repo.worktree, "add", "--", path, "queries/labels.sql");
        await git(
          repo.worktree,
          "commit",
          "-m",
          "Use the workspace on the Issue",
        );
        warehouse = await openExternalRdbFixture({ host, dir: databaseDir });
        const { rdbId: warehouseId } = await invoke(a, "rdb.connect", {
          name: "warehouse",
          display_name: "Warehouse",
          connection: warehouse.reader,
          visibility: "private",
          included_schemas: ["sales"],
        });
        const api = await startGithub(repo);
        github = api;
        globalThis.fetch = (input, init) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          if (["api.github.com", "github.com"].includes(url.hostname))
            return originalFetch(
              new Request(api.url + url.pathname + url.search, request),
            );
          return originalFetch(request);
        };
        await db.$client`update work_system_internal.projects set repository=${repositoryName}, repository_id='703', repository_installed=true where id=${projectId}`;
        await db.$client`update work_system_internal.project_issues set branch='flow-001' where thread_id=${branch}`;
        await invoke(a, "projects.github.configure", {
          ...api.config,
          callback: new URL("/github/callback", origin).href,
        });
        const auth = new URL(
          (await invoke(a, "projects.github.authorize", {})).url,
        );
        await invoke(a, "projects.github.connect", {
          state: auth.searchParams.get("state"),
          code: api.code(
            "author",
            auth.searchParams.get("code_challenge") ?? "",
          ),
        });
        const plugin = await builtinMarkdown({ db, rdb, a, invoke });
        const deviceKey = randomBytes(32).toString("hex");
        const deviceId = createHash("sha256").update(deviceKey).digest("hex");
        await db.$client`insert into work_system_internal.ws_session_registration(session_id, device_id)
        select id, ${deviceId} from work_system_internal.ws_session where user_id = ${a.id}
        on conflict do nothing`;
        await runtime.parent({
          type: "bind",
          serverOrigin: origin,
          accountId: a.id,
          sessionCookie: a.state.headers.get("cookie"),
          workspaceId: rdb,
          documentDevice: { deviceId, deviceKey },
        });
        const grant = await runtime.parent({
          type: "folder",
          path: repo.worktree,
        });
        await runtime.command("local.connectFolder", {
          ...grant,
          projectId,
          repository: repositoryName,
          defaultBranch: "main",
          method: "existing",
        });
        await runtime.command("local.setCurrentIssue", {
          projectId,
          issueKey: "FLOW-001",
          branch: "flow-001",
        });
        sidecar = await listen(origin, (name, input) =>
          runtime.command(name, input),
        );
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          sidecar.discovery,
        );

        await verifyMenu(
          page,
          info,
          "device",
          origin +
            "/#/file/" +
            encodeURIComponent(JSON.stringify({ projectId, path })),
          branch,
          "workspace",
        );
        expect(await readFile(join(repo.worktree, path), "utf8")).toBe(source);
        const target = {
          source: "installed",
          pluginId: plugin.id,
          projectId,
          entrypoint: "file",
          filePath: path,
          fileSource: "remote",
          ref: await repo.ref("main"),
          refOrigin: { kind: "project" },
        };
        const remote = await openSession(
          remoteContext,
          origin,
          a.state.headers,
        );
        await verifyMenu(
          remote,
          info,
          "remote",
          origin + "/#/plugin/" + encodeURIComponent(JSON.stringify(target)),
          "original",
          warehouseId,
        );
      } finally {
        await remoteContext.close();
        await context.close();
        if (sidecar) {
          const server = sidecar.server;
          await new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          });
        }
        runtime.close();
        if (github) await github.close();
        if (warehouse) await warehouse.close();
        globalThis.fetch = originalFetch;
        if (previousData === undefined)
          delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
        else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previousData;
        if (previousServer === undefined)
          delete process.env.WORK_SYSTEM_DATA_DIR;
        else process.env.WORK_SYSTEM_DATA_DIR = previousServer;
        if (previousPackages === undefined)
          delete process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
        else process.env.WORK_SYSTEM_REFERENCE_PACKAGES = previousPackages;
        await rm(root, { recursive: true, force: true });
        await rm(deviceData, { recursive: true, force: true });
      }
    },
    { liveEvents: true },
  );
});
