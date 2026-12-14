import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { listen } from "../../../apps/local/src/http.ts";
import { Runtime } from "../../../apps/local/src/runtime.ts";
import { attachEvents } from "../../../apps/server/src/realtime.ts";
import { webClient } from "../../../apps/server/src/web-client.ts";
import { exerciseRowPreview } from "../../../apps/server/test/row-preview.fixture.mjs";
import { channelMembers } from "../../../packages/db/src/schema/conversations.ts";
import {
  projectMembers,
  repositoryGrants,
} from "../../../packages/db/src/schema/projects.ts";
import { installRowReadGuard } from "./rdb-fixture.ts";

async function signedPage(
  context: BrowserContext,
  origin: string,
  cookie: string | null,
  path: string,
  discovery: { baseUrl: string; token: string },
) {
  if (!cookie) throw new Error("Missing fixture session");
  const at = cookie.indexOf("=");
  await context.addCookies([
    { url: origin, name: cookie.slice(0, at), value: cookie.slice(at + 1) },
  ]);
  await context.addInitScript((info) => {
    Object.defineProperty(window, "workSystemLocal", {
      value: { discovery: async () => info },
    });
  }, discovery);
  const page = await context.newPage();
  await page.goto(origin + path);
  return page;
}

async function openNewTableDialog(page: Page) {
  const screen = page.locator('[data-slot="schema-screen"]');
  await screen.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "New table", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New table in public" });
  await expect(
    dialog.getByRole("heading", { name: "New table in public" }),
  ).toBeVisible();
  return dialog;
}

async function withReferencePickerFixture(
  exercise: (fixture: {
    origin: string;
    rdb: string;
    branch: string;
    cookie: string | null;
    discovery: { baseUrl: string; token: string };
    listLocalChanges: () => Promise<{ changes: unknown[] }>;
    runWriterSql: (sqlText: string) => Promise<void>;
    refreshStructure: () => Promise<void>;
  }) => Promise<void>,
) {
  const cleanup: (() => unknown)[] = [];
  const dir = await mkdtemp(join(tmpdir(), "table-ref-picker-"));
  const previous = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  try {
    await exerciseRowPreview(
      { after: (fn: () => unknown) => cleanup.push(fn) },
      undefined,
      async ({
        a,
        rdb,
        branch,
        db,
        host,
        registry,
        invoke,
        transport,
        channelId,
        projectId,
      }: {
        a: { id: string; state: { headers: Headers } };
        rdb: string;
        branch: string;
        db: {
          insert: (t: unknown) => { values: (v: unknown) => Promise<unknown> };
          $client: {
            begin: (
              fn: (tx: {
                (
                  strings: TemplateStringsArray,
                  ...values: unknown[]
                ): Promise<unknown>;
                unsafe: (query: string) => Promise<unknown>;
              }) => Promise<void>,
            ) => Promise<void>;
          } & ((
            strings: TemplateStringsArray,
            ...values: unknown[]
          ) => Promise<unknown>);
        };
        host: { listen: unknown };
        registry: unknown;
        invoke: (
          actor: unknown,
          command: string,
          input: unknown,
        ) => Promise<unknown>;
        transport: {
          origin: string;
          server: {
            listeners: (
              event: string,
            ) => ((req: unknown, res: unknown) => void)[];
            off: (
              event: string,
              fn: (req: unknown, res: unknown) => void,
            ) => void;
            on: (
              event: string,
              fn: (
                req: { method?: string; url?: string },
                res: unknown,
              ) => void,
            ) => void;
          };
        };
        channelId: string;
        projectId: string;
      }) => {
        cleanup.push(
          attachEvents(
            transport.server as never,
            db as never,
            registry as never,
            (a.state as unknown as { secret: string }).secret,
            host.listen as never,
          ),
        );
        const dist =
          process.env.WORK_SYSTEM_INSERT_WEB_DIST ??
          fileURLToPath(new URL("../dist/", import.meta.url));
        const site = await webClient(dist, join(dir, "web-assets"));
        const { getRequestListener } = createRequire(
          new URL("../../../apps/server/package.json", import.meta.url),
        )("@hono/node-server");
        const servePage = getRequestListener(site.fetch);
        const [serveCommands] = transport.server.listeners("request");
        transport.server.off("request", serveCommands);
        transport.server.on("request", (req, res) => {
          if (req.method === "GET" && !req.url?.startsWith("/api/"))
            return servePage(req as never, res as never);
          return serveCommands(req, res);
        });
        await db.insert(projectMembers).values({
          projectId,
          userId: a.id,
          role: "owner",
        });
        await db.insert(repositoryGrants).values({
          projectId,
          memberId: a.id,
          login: "author",
          state: "granted",
        });
        await db.insert(channelMembers).values({ channelId, userId: a.id });
        await db.$client`update work_system_internal.threads set published_at=created_at where id=${branch}`;
        const runWriterSql = async (sqlText: string) => {
          await db.$client.begin(async (tx) => {
            await tx`set local role ws_sql_writer`;
            await tx.unsafe(sqlText);
          });
        };
        await runWriterSql(`
          create table public.web_input (id bigint generated by default as identity primary key, label text not null);
          create table public.no_unique_tbl (note text);
          create table public.parent ("id" bigint generated by default as identity primary key, "id " bigint unique);
          create table public."parent " ("id" bigint generated by default as identity primary key, " id" bigint unique);
          create schema "a.b";
          create table "a.b"."c" (id bigint generated by default as identity primary key, code text unique);
          create table "a.b"."temp_target" (id bigint generated by default as identity primary key, code text unique);
          create schema "a";
          create table "a"."b.c" (id bigint generated by default as identity primary key, slug text unique);
        `);
        await installRowReadGuard(db.$client as never);
        await invoke(a, "rdb.refreshStructure", { rdbId: rdb });

        const runtime = new Runtime();
        await runtime.parent({
          type: "bind",
          serverOrigin: transport.origin,
          accountId: a.id,
          sessionCookie: a.state.headers.get("cookie") ?? "",
          workspaceId: rdb,
        });
        cleanup.push(() => runtime.close());
        const { server, discovery } = await listen(
          transport.origin,
          (name, input) => runtime.command(name, input),
        );
        cleanup.push(() => new Promise((resolve) => server.close(resolve)));

        await exercise({
          origin: transport.origin,
          rdb,
          branch,
          cookie: a.state.headers.get("cookie"),
          discovery,
          listLocalChanges: () =>
            runtime.command("local.data.getChanges", {
              rdb,
              branch,
              expectedMemberId: a.id,
              expectedWorkspaceId: rdb,
            }) as Promise<{ changes: unknown[] }>,
          runWriterSql,
          refreshStructure: async () => {
            await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
          },
        });
      },
      true,
    );
  } finally {
    try {
      for (const fn of cleanup.reverse()) await fn();
    } finally {
      if (previous === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
      else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = previous;
      await rm(dir, { recursive: true, force: true });
    }
  }
}

test("FK reference picker: dotted (a.b, c) vs (a, b.c), lazy on-demand describe, lookup errors, and refetch revocation", async ({
  browser,
}, info) => {
  await withReferencePickerFixture(
    async ({
      origin,
      rdb,
      branch,
      cookie,
      discovery,
      listLocalChanges,
      runWriterSql,
      refreshStructure,
    }) => {
      const context = await browser.newContext();
      try {
        const page = await signedPage(
          context,
          origin,
          cookie,
          "/data/workspace/schemas/public",
          discovery,
        );
        await expect(page.locator('[data-slot="schema-screen"]')).toContainText(
          "web_input",
        );

        // Select Issue branch FLOW-001.
        await page
          .getByRole("button", { name: "Structured Data", exact: true })
          .click();
        await page
          .locator('[data-slot="data-branch-selector"] button')
          .first()
          .click();
        await page.getByPlaceholder("Search issues").fill("FLOW-001");
        await page.getByRole("option", { name: /FLOW-001.*Preview/ }).click();

        const describeCalls: { schema: string; table: string }[] = [];
        const listCalls: string[] = [];
        const createCalls: unknown[] = [];
        let failNextListSchema: string | null = null;
        let failNextDescribe: { schema: string; table: string } | null = null;

        await page.route("**/api/commands/table.list", async (route) => {
          const body = route.request().postDataJSON() as { schema: string };
          listCalls.push(body.schema);
          if (failNextListSchema === body.schema) {
            failNextListSchema = null;
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: {
                  code: "internal",
                  message: "Simulated table.list error",
                },
              }),
            });
            return;
          }
          await route.continue();
        });

        await page.route("**/api/commands/table.describe", async (route) => {
          const body = route.request().postDataJSON() as {
            schema: string;
            table: string;
          };
          describeCalls.push({ schema: body.schema, table: body.table });
          if (
            failNextDescribe &&
            failNextDescribe.schema === body.schema &&
            failNextDescribe.table === body.table
          ) {
            failNextDescribe = null;
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: {
                  code: "internal",
                  message: "Simulated table.describe error",
                },
              }),
            });
            return;
          }
          await route.continue();
        });

        await page.route("**/api/commands/table.create", async (route) => {
          createCalls.push(route.request().postDataJSON());
          await route.continue();
        });

        // 1. Creating a table without using references fires 0 table.describe and 0 dialog table.list calls.
        describeCalls.length = 0;
        listCalls.length = 0;
        createCalls.length = 0;
        let dialog = await openNewTableDialog(page);
        await dialog.getByLabel("Name", { exact: true }).fill("local_parent");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect(describeCalls).toHaveLength(0);
        expect(listCalls).toHaveLength(0);
        expect(createCalls).toHaveLength(1);

        // 2. Open dialog with a simulated table.list failure for schema "a.b" -> error + Retry (not hidden).
        describeCalls.length = 0;
        listCalls.length = 0;
        createCalls.length = 0;
        failNextListSchema = "a.b";
        dialog = await openNewTableDialog(page);
        expect(describeCalls).toHaveLength(0);
        expect(listCalls).toHaveLength(0);

        await dialog.getByLabel("Name", { exact: true }).fill("dotted_links");
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(2).fill("ab_code");
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();

        const popover = page.locator('[data-slot="popover-content"]');
        await expect(popover.getByText("Couldn't load tables.")).toBeVisible();
        await expect(describeCalls).toHaveLength(0);

        // Retry recovers table.list for "a.b"; still 0 table.describe calls!
        await popover
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(popover.getByText("Couldn't load tables.")).toHaveCount(0);
        expect(describeCalls).toHaveLength(0);

        // Open Table select: both colliding dotted tables, local_parent, web_input, and 5 DB-06 anchors are distinct.
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        for (const label of [
          'a."b.c"',
          '"a.b".c',
          "public.local_parent",
          "public.web_input",
          "work_system.members",
          "work_system.projects",
          "work_system.channels",
          "work_system.threads",
          "work_system.issues",
        ]) {
          await expect(
            page.getByRole("option", { name: label, exact: true }),
          ).toBeVisible();
        }
        await expect(
          page.getByRole("option", { name: "work_system.pull_requests" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("option", { name: "work_system.project_members" }),
        ).toHaveCount(0);

        // 3. Selecting a work_system anchor or local device table triggers 0 table.describe calls.
        await page
          .getByRole("option", { name: "work_system.members", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "id", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        expect(describeCalls).toHaveLength(0);

        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "public.local_parent", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "id", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        expect(describeCalls).toHaveLength(0);

        // 4. Selecting ("a.b", "c") with a simulated table.describe failure shows error + Retry and blocks Create.
        failNextDescribe = { schema: "a.b", table: "c" };
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: '"a.b".c', exact: true })
          .click();
        await expect(
          popover.getByText("Simulated table.describe error"),
        ).toBeVisible();
        expect(describeCalls).toEqual([{ schema: "a.b", table: "c" }]);
        await page.screenshot({
          path: info.outputPath("reference-describe-error.png"),
        });

        // Closing popover keeps the error on the column row and blocks Create (0 table.create calls).
        await page.keyboard.press("Escape");
        await expect(
          dialog.getByText("Simulated table.describe error"),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect(createCalls).toHaveLength(0);

        // Reopen popover while describe is still failing, then click Retry -> succeeds and exposes id & code.
        failNextDescribe = { schema: "a.b", table: "c" };
        await dialog
          .getByRole("button", { name: 'References "a.b".c', exact: true })
          .click();
        await expect(
          popover.getByText("Simulated table.describe error"),
        ).toBeVisible();
        await popover
          .getByRole("button", { name: "Try again", exact: true })
          .click();
        await expect(
          popover.getByText("Simulated table.describe error"),
        ).toHaveCount(0);
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "id", exact: true }),
        ).toBeVisible();
        await page.getByRole("option", { name: "code", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await page
          .getByRole("option", { name: "Restrict", exact: true })
          .click();
        await page.keyboard.press("Escape");

        // 5. Add a second column pointing to ("a", "b.c").id, plus local_parent and work_system.members.
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(3).fill("a_bc_id");
        await dialog.getByLabel("Type").nth(3).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: 'a."b.c"', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await page
          .getByRole("option", { name: "Cascade", exact: true })
          .click();
        await page.keyboard.press("Escape");

        // Column 5: local_parent_id -> public.local_parent(id)
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(4).fill("local_parent_id");
        await dialog.getByLabel("Type").nth(4).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "public.local_parent", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "id", exact: true }).click();
        await page.keyboard.press("Escape");

        // Column 6: owner_id -> work_system.members(id) SET NULL
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(5).fill("owner_id");
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "work_system.members", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "id", exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await page
          .getByRole("option", { name: "Set null", exact: true })
          .click();
        await page.keyboard.press("Escape");

        // Verify table.describe was ONLY called for ("a.b", "c") and ("a", "b.c") — never web_input or no_unique_tbl!
        const describedKeys = new Set(
          describeCalls.map((c) => JSON.stringify([c.schema, c.table])),
        );
        expect([...describedKeys].sort()).toEqual([
          JSON.stringify(["a", "b.c"]),
          JSON.stringify(["a.b", "c"]),
        ]);

        // Submit Create and verify actual table.create payload & local SQLite recording for BOTH dotted targets!
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect(createCalls).toHaveLength(1);
        expect(createCalls[0]).toMatchObject({
          rdb,
          branch,
          schema: "public",
          table: "dotted_links",
          columns: [
            { name: "id" },
            { name: "created_at" },
            {
              name: "ab_code",
              references: {
                schema: "a.b",
                table: "c",
                column: "code",
                onDelete: "RESTRICT",
              },
            },
            {
              name: "a_bc_id",
              references: {
                schema: "a",
                table: "b.c",
                column: "id",
                onDelete: "CASCADE",
              },
            },
            {
              name: "local_parent_id",
              references: {
                schema: "public",
                table: "local_parent",
                column: "id",
                onDelete: "NO ACTION",
              },
            },
            {
              name: "owner_id",
              references: {
                schema: "work_system",
                table: "members",
                column: "id",
                onDelete: "SET NULL",
              },
            },
          ],
        });

        const saved = await listLocalChanges();
        expect(saved.changes).toHaveLength(2);
        expect(saved.changes[1]).toMatchObject({
          tableName: "dotted_links",
          after: {
            columns: [
              { name: "id" },
              { name: "created_at" },
              {
                name: "ab_code",
                references: {
                  schema: "a.b",
                  table: "c",
                  column: "code",
                  onDelete: "RESTRICT",
                },
              },
              {
                name: "a_bc_id",
                references: {
                  schema: "a",
                  table: "b.c",
                  column: "id",
                  onDelete: "CASCADE",
                },
              },
              {
                name: "local_parent_id",
                references: {
                  schema: "public",
                  table: "local_parent",
                  column: "id",
                },
              },
              {
                name: "owner_id",
                references: {
                  schema: "work_system",
                  table: "members",
                  column: "id",
                  onDelete: "SET NULL",
                },
              },
            ],
          },
        });

        // 6. Table with no unique/PK column + refetch revocation of table ("a.b", "c") and column ("a", "b.c").slug!
        createCalls.length = 0;
        dialog = await openNewTableDialog(page);
        await dialog
          .getByLabel("Name", { exact: true })
          .fill("revocation_check");
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(2).fill("ref_col");
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();

        // Check no_unique_tbl explanation.
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "public.no_unique_tbl", exact: true })
          .click();
        await expect(
          popover.getByText(
            "This table has no unique or primary key column to reference.",
          ),
        ).toBeVisible();

        // Select ("a.b", "temp_target").code and close popover.
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: '"a.b".temp_target', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "code", exact: true }).click();
        await page.keyboard.press("Escape");

        // Drop ("a.b", "temp_target") in Postgres and emit rdb.schemaChanged -> refetch revokes candidate!
        await runWriterSql('drop table "a.b"."temp_target"');
        await refreshStructure();
        await expect(
          dialog.getByText(
            'Referenced table "a.b".temp_target is no longer available. Choose another table or remove the reference.',
          ),
        ).toBeVisible();
        await expect(page.getByText("Checking access...")).toHaveCount(0);
        await page.screenshot({
          path: info.outputPath("reference-table-revoked.png"),
        });

        // Clicking Create MUST NOT fall back to splitting the label — 0 table.create calls!
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect(createCalls).toHaveLength(0);

        // Switch to ("a", "b.c").slug, then drop column slug in Postgres -> refetch revokes column!
        await dialog
          .getByRole("button", {
            name: 'References "a.b".temp_target.code',
            exact: true,
          })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await expect(
          page.getByRole("option", { name: '"a.b".temp_target', exact: true }),
        ).toHaveCount(0);
        await page
          .getByRole("option", { name: 'a."b.c"', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "slug", exact: true }).click();
        await page.keyboard.press("Escape");

        await runWriterSql('alter table "a"."b.c" drop column slug');
        await refreshStructure();
        await expect(
          dialog.getByText(
            'Referenced column a."b.c".slug is no longer available. Choose another column or remove the reference.',
          ),
        ).toBeVisible();
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect(createCalls).toHaveLength(0);

        // Switch ref_col to bigint and confirmed column ("a", "b.c").id -> Create succeeds with verified target!
        await dialog.getByLabel("Type").nth(2).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: 'References a."b.c".slug', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "slug", exact: true }),
        ).toHaveCount(0);
        await page.getByRole("option", { name: "id", exact: true }).click();
        await page.keyboard.press("Escape");

        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect(createCalls).toHaveLength(1);
        expect(createCalls[0]).toMatchObject({
          table: "revocation_check",
          columns: [
            { name: "id" },
            { name: "created_at" },
            {
              name: "ref_col",
              type: "bigint",
              references: {
                schema: "a",
                table: "b.c",
                column: "id",
                onDelete: "NO ACTION",
              },
            },
          ],
        });

        // 7. Real PostgreSQL public.parent with UNIQUE "id" and "id ", plus public."parent " with " id",
        //    and supported new table/column names with leading/trailing spaces preserved end-to-end.
        describeCalls.length = 0;
        createCalls.length = 0;
        dialog = await openNewTableDialog(page);
        await dialog.getByLabel("Name", { exact: true }).fill("child ");

        // Column 3: new column "id " (distinct from default "id") referencing public.parent("id ")
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(2).fill("id ");
        await dialog.getByLabel("Type").nth(2).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Unique", exact: true })
          .nth(2)
          .click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();

        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await expect(
          page.getByRole("option", { name: "public.parent", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("option", { name: 'public."parent "', exact: true }),
        ).toBeVisible();
        await page
          .getByRole("option", { name: "public.parent", exact: true })
          .click();

        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "id", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("option", { name: '"id "', exact: true }),
        ).toBeVisible();
        await page.screenshot({
          path: info.outputPath("reference-spaced-column-options.png"),
        });
        await page.getByRole("option", { name: '"id "', exact: true }).click();
        await popover.locator('[data-slot="select-trigger"]').nth(2).click();
        await page
          .getByRole("option", { name: "Restrict", exact: true })
          .click();
        await page.keyboard.press("Escape");
        await expect(
          dialog.getByText(
            'References public.parent."id " · On delete Restrict',
          ),
        ).toBeVisible();
        await expect(
          dialog.getByRole("button", {
            name: 'References public.parent."id "',
            exact: true,
          }),
        ).toBeVisible();

        // Column 4: exact public.parent("id") alongside "id " to confirm neither overwrites the other.
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(3).fill("parent_exact_id");
        await dialog.getByLabel("Type").nth(3).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "public.parent", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: "id", exact: true }).click();
        await page.keyboard.press("Escape");

        // Column 5: leading-space column name referencing public."parent "(" id")
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(4).fill(" spaced_tbl_ref");
        await dialog.getByLabel("Type").nth(4).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: 'public."parent "', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: '" id"', exact: true }),
        ).toBeVisible();
        await page.getByRole("option", { name: '" id"', exact: true }).click();
        await page.keyboard.press("Escape");
        await expect(
          dialog.getByText(
            'References public."parent "." id" · On delete No action',
          ),
        ).toBeVisible();

        // Check responsive layout at 1424, 710, and 480 widths with spaced FK summaries.
        for (const width of [1424, 710, 480]) {
          await page.setViewportSize({ width, height: 860 });
          const box = await dialog.boundingBox();
          if (!box) throw new Error(`Missing dialog bounding box at ${width}`);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
          await page.screenshot({
            path: info.outputPath(`reference-spaced-dialog-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1424, height: 860 });

        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        expect(createCalls).toHaveLength(1);
        expect(createCalls[0]).toMatchObject({
          rdb,
          branch,
          schema: "public",
          table: "child ",
          columns: [
            { name: "id" },
            { name: "created_at" },
            {
              name: "id ",
              type: "bigint",
              unique: true,
              references: {
                schema: "public",
                table: "parent",
                column: "id ",
                onDelete: "RESTRICT",
              },
            },
            {
              name: "parent_exact_id",
              type: "bigint",
              references: {
                schema: "public",
                table: "parent",
                column: "id",
                onDelete: "NO ACTION",
              },
            },
            {
              name: " spaced_tbl_ref",
              type: "bigint",
              references: {
                schema: "public",
                table: "parent ",
                column: " id",
                onDelete: "NO ACTION",
              },
            },
          ],
        });

        const afterSpaced = await listLocalChanges();
        expect(afterSpaced.changes).toHaveLength(4);
        expect(afterSpaced.changes[3]).toMatchObject({
          schemaName: "public",
          tableName: "child ",
          name: "child ",
          after: {
            name: "child ",
            columns: [
              { name: "id" },
              { name: "created_at" },
              {
                name: "id ",
                unique: true,
                references: {
                  schema: "public",
                  table: "parent",
                  column: "id ",
                  onDelete: "RESTRICT",
                },
              },
              {
                name: "parent_exact_id",
                references: {
                  schema: "public",
                  table: "parent",
                  column: "id",
                  onDelete: "NO ACTION",
                },
              },
              {
                name: " spaced_tbl_ref",
                references: {
                  schema: "public",
                  table: "parent ",
                  column: " id",
                  onDelete: "NO ACTION",
                },
              },
            ],
          },
        });

        // 8. Re-referencing the local branch table public."child " needs 0 table.describe calls,
        //    and dropping public.parent("id ") while "id" remains must revoke "id " without falling back to "id".
        describeCalls.length = 0;
        createCalls.length = 0;
        dialog = await openNewTableDialog(page);
        await dialog
          .getByLabel("Name", { exact: true })
          .fill("spaced_revocation");
        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(2).fill("child_spaced_ref");
        await dialog.getByLabel("Type").nth(2).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: 'public."child "', exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await expect(
          page.getByRole("option", { name: "id", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("option", { name: '"id "', exact: true }),
        ).toBeVisible();
        await page.getByRole("option", { name: '"id "', exact: true }).click();
        await page.keyboard.press("Escape");
        expect(describeCalls).toHaveLength(0);

        await dialog
          .getByRole("button", { name: "Add column", exact: true })
          .click();
        await dialog.getByLabel("Column name").nth(3).fill("drop_spaced_ref");
        await dialog.getByLabel("Type").nth(3).fill("bigint");
        await page.getByRole("option", { name: "bigint", exact: true }).click();
        await dialog
          .getByRole("button", { name: "Add reference", exact: true })
          .nth(2)
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(0).click();
        await page
          .getByRole("option", { name: "public.parent", exact: true })
          .click();
        await popover.locator('[data-slot="select-trigger"]').nth(1).click();
        await page.getByRole("option", { name: '"id "', exact: true }).click();
        await page.keyboard.press("Escape");

        await runWriterSql('alter table public.parent drop column "id "');
        await refreshStructure();
        await expect(
          dialog.getByText(
            'Referenced column public.parent."id " is no longer available. Choose another column or remove the reference.',
          ),
        ).toBeVisible();
        await page.screenshot({
          path: info.outputPath("reference-spaced-column-revoked.png"),
        });
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect(createCalls).toHaveLength(0);
      } finally {
        await context.close();
      }
    },
  );
});
