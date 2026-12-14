import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { CommandError } from "../src/api";
import { checkHistoryLocations } from "../src/history-checks";

import { fixtureDatabase } from "./rdb-fixture";

test("the Structured Data sidebar opens the visible Workspace database at its shared address", async ({
  browser,
  workspaceURL,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    for (const context of [owner, peer]) {
      const session = await invoke(
        context.request,
        accountCommands.getSession,
        {},
      );
      const page = await context.newPage();
      await page.goto("/");
      const listed = page.waitForResponse(
        (res) => new URL(res.url()).pathname === "/api/commands/rdb.list",
      );
      await page
        .getByRole("button", { name: "Structured Data", exact: true })
        .click();
      const list = rdbCommands.list.output.parse(await (await listed).json());
      const database = list.rdbs.find((row) => row.id === session.workspace.id);
      expect(database?.name).toBe("workspace");
      expect(database?.my_role).toBe(context === owner ? "owner" : null);
      expect(database?.can_write).toBe(true);
      const row = page
        .getByRole("navigation", { name: "Structured Data" })
        .getByRole("button", { name: "Overview", exact: true });
      const loaded = page.waitForResponse(
        (res) => new URL(res.url()).pathname === "/api/commands/rdb.get",
      );
      await row.click();
      const response = await loaded;
      expect(response.request().postDataJSON()).toEqual({
        rdbId: session.workspace.id,
      });
      const detail = rdbCommands.get.output.parse(await response.json());
      expect(detail.id).toBe(database?.id);
      const panel = page.getByRole("region", { name: "Database details" });
      await expect(panel.getByText("Built-in", { exact: true })).toBeVisible();
      await expect(panel.getByText("Read only", { exact: true })).toHaveCount(
        0,
      );
      await expect(
        panel.getByText("Join this database to edit", { exact: true }),
      ).toHaveCount(context === owner ? 0 : 1);
      await expect(page).toHaveURL(
        new URL("/data/workspace", workspaceURL).href,
      );
      await page.reload();
      await expect(panel.getByText("Built-in", { exact: true })).toBeVisible();
      await page.goto("/data/missing");
      await expect(page.getByText("Built-in", { exact: true })).toHaveCount(0);
      await expect(
        page
          .getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          })
          .first(),
      ).toBeVisible();
    }
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});

test("public database membership updates the joining member and the open owner frame", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const session = await invoke(owner.request, accountCommands.getSession, {});
    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    for (const page of [ownerPage, peerPage]) {
      await page.goto("/data/workspace");
      await expect(page.getByText("1 member", { exact: true })).toBeVisible();
    }
    const join = peerPage.getByRole("button", {
      name: "Join database",
      exact: true,
    });
    await expect(
      ownerPage.getByRole("button", { name: "Join database", exact: true }),
    ).toHaveCount(0);
    await expect(
      ownerPage.getByRole("button", { name: "Leave database", exact: true }),
    ).toHaveCount(0);
    for (const action of ["join", "leave"] as const) {
      let result: ReturnType<typeof rdbCommands.join.output.parse>;
      const input = { rdbId: session.workspace.id };
      if (action === "join") {
        const joined = peerPage.waitForResponse(
          (res) => new URL(res.url()).pathname === "/api/commands/rdb.join",
        );
        let send = () => {};
        const pending = new Promise<void>((resolve) => {
          send = resolve;
        });
        await peerPage.route(
          "**/api/commands/rdb.join",
          async (route) => {
            await pending;
            await route.continue();
          },
          { times: 1 },
        );
        try {
          await join.click();
          await expect(join).toBeDisabled();
        } finally {
          send();
        }
        const response = await joined;
        expect(response.ok()).toBe(true);
        expect(response.request().postDataJSON()).toEqual(input);
        result = rdbCommands.join.output.parse(await response.json());
      } else {
        result = await invoke(peer.request, rdbCommands.leave, input);
      }
      const role = action === "join" ? "member" : null;
      expect(result).toMatchObject({
        rdbId: session.workspace.id,
        my_role: role,
        changed: true,
      });
      await expect(join).toHaveCount(action === "join" ? 0 : 1);
      for (const page of [ownerPage, peerPage])
        await expect(
          page.getByText(action === "join" ? "2 members" : "1 member", {
            exact: true,
          }),
        ).toBeVisible();
      const list = await invoke(peer.request, rdbCommands.list, {});
      expect(
        list.rdbs.find((row) => row.id === session.workspace.id)?.my_role,
      ).toBe(role);
      expect(
        (
          await invoke(peer.request, rdbCommands[action], {
            rdbId: session.workspace.id,
          })
        ).changed,
      ).toBe(false);
    }
    const forbidden = await owner.request.post("/api/commands/rdb.leave", {
      data: { rdbId: session.workspace.id },
    });
    expect(forbidden.status()).toBe(403);
    await join.click();
    await expect(
      peerPage.getByText("2 members", { exact: true }),
    ).toBeVisible();
    const peerSession = await invoke(
      peer.request,
      accountCommands.getSession,
      {},
    );
    const roster = await invoke(owner.request, rdbCommands.listMembers, {
      rdbId: session.workspace.id,
    });
    expect(roster.members).toContainEqual({
      id: peerSession.member.id,
      name: peerSession.member.name,
      avatar: peerSession.member.avatar,
      role: "member",
    });
    // Set up private visibility in this test's own temporary cluster until the settings command exists.
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      await sql`insert into work_system_internal.builtin_rdb_settings (workspace_id,private) values (${session.workspace.id},true) on conflict (workspace_id) do update set private=true`;
    } finally {
      await sql.end();
    }
    await peerPage.reload();
    await expect(peerPage.getByText("Private", { exact: true })).toBeVisible();
    const schemaPage = await peer.newPage();
    await schemaPage.goto("/data/workspace/schemas/work_system");
    const schemaScreen = schemaPage.locator('[data-slot="schema-screen"]');
    await expect(
      schemaScreen.getByText("members", { exact: true }),
    ).toBeVisible();
    await invoke(peer.request, rdbCommands.leave, {
      rdbId: session.workspace.id,
    });
    await expect(schemaScreen).toHaveCount(0);
    await expect(
      schemaPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(
      peerPage.getByRole("region", { name: "Database details" }),
    ).toHaveCount(0);
    await expect(
      peerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    expect((await invoke(peer.request, rdbCommands.list, {})).rdbs).toEqual([]);
    expect(
      (
        await peer.request.post("/api/commands/rdb.get", {
          data: { rdbId: session.workspace.id },
        })
      ).status(),
    ).toBe(404);
    await expect(
      ownerPage.getByText("1 member", { exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});

test("Workspace schema navigation shows only readable original relations after reload", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      await sql`create schema "QA 목록"`;
      await sql`create table "QA 목록".accounts (id integer)`;
      await sql`comment on table "QA 목록".accounts is 'Current accounts'`;
      await sql`create view "QA 목록".visible_accounts as select id from "QA 목록".accounts`;
      await sql`create materialized view "QA 목록".account_snapshot as select id from "QA 목록".accounts`;
      await sql`create schema qa_empty`;
      await sql`analyze "QA 목록".account_snapshot`;
    } finally {
      await sql.end();
    }
    for (const context of [owner, peer]) {
      const session = await invoke(
        context.request,
        accountCommands.getSession,
        {},
      );
      const rdb = session.workspace.id;
      const catalog = await invoke(context.request, schemaCommands.list, {
        rdb,
      });
      const names = catalog.schemas.map((row) => row.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "public",
          "work_system",
          "QA 목록",
          "qa_empty",
        ]),
      );
      expect(names).not.toContain("work_system_internal");
      expect(names).not.toContain("work_system_ref");
      const page = await context.newPage();
      await page.goto("/");
      await page
        .getByRole("button", { name: "Structured Data", exact: true })
        .click();
      await page
        .getByRole("navigation", { name: "Structured Data" })
        .getByRole("button", { name: "Overview", exact: true })
        .click();
      const panel = page.getByRole("region", { name: "Database details" });
      await expect(panel.getByText("work_system_internal")).toHaveCount(0);
      for (const schema of ["QA 목록", "qa_empty", "work_system"]) {
        const expected = await invoke(context.request, tableCommands.list, {
          rdb,
          schema,
        });
        const schemaRow = panel
          .getByRole("button")
          .filter({ has: page.getByText(schema, { exact: true }) });
        await expect(schemaRow).toContainText(
          `${expected.tables.length} ${expected.tables.length === 1 ? "table" : "tables"}`,
        );
        await schemaRow.click();
        await expect(page).toHaveURL(
          new URL(
            `/data/workspace/schemas/${encodeURIComponent(schema)}`,
            workspaceURL,
          ).href,
        );
        const screen = page.locator('[data-slot="schema-screen"]');
        for (const table of expected.tables) {
          const row = screen
            .locator('[data-slot="item"]')
            .filter({ has: page.getByText(table.name, { exact: true }) });
          await expect(row).toBeVisible();
          await expect(
            row.locator(
              table.kind === "table"
                ? "svg.lucide-table2, svg.lucide-table-2"
                : "svg.lucide-eye",
            ),
          ).toHaveCount(1);
          if (table.description)
            await expect(row).toContainText(table.description);
          if (table.estimated_rows === null)
            await expect(row).not.toContainText(/[\d,]+ rows/);
          else {
            const count = table.estimated_rows.toLocaleString("en-US");
            await expect(
              row.getByText(
                schema === "work_system" ? `${count} rows` : `~${count} rows`,
                { exact: true },
              ),
            ).toBeVisible();
          }
          await expect(row).toHaveRole("button");
        }
        if (!expected.tables.length) {
          await expect(screen.getByText("No tables yet")).toBeVisible();
          await expect(
            screen.getByRole("button", { name: "New table" }),
          ).toHaveCount(0);
        }
        await page.reload();
        await expect(
          screen.getByText(expected.tables[0]?.name ?? "No tables yet", {
            exact: true,
          }),
        ).toBeVisible();
        if (context === owner && schema === "QA 목록") {
          for (const width of [1424, 710, 480]) {
            await page.setViewportSize({ width, height: 900 });
            await expect(
              screen.getByText("Current accounts", { exact: true }),
            ).toBeVisible();
            const title = screen.getByText("account_snapshot", { exact: true });
            const count = title
              .locator('xpath=ancestor::*[@data-slot="item"]')
              .getByText("~0 rows", { exact: true });
            const nameBox = await title.boundingBox();
            const countBox = await count.boundingBox();
            if (!nameBox || !countBox)
              throw new Error("Missing visible table name or count");
            expect(
              nameBox.x + nameBox.width <= countBox.x + 1 ||
                nameBox.y + nameBox.height <= countBox.y + 1,
            ).toBe(true);
            await page.screenshot({
              path: test.info().outputPath(`schema-${width}.png`),
            });
          }
          await page.setViewportSize({ width: 1424, height: 900 });
        }
        await screen
          .getByRole("button", { name: "Workspace", exact: true })
          .click();
      }
      await page.goto("/data/workspace/schemas/work_system_internal");
      await expect(
        page
          .getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          })
          .first(),
      ).toBeVisible();
      await expect(page.locator('[data-slot="schema-screen"]')).toHaveCount(0);
      await page.close();
    }
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});

test("restored schema locations are checked against each reader's live database catalog", async ({
  playwright,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const owner = await playwright.request.newContext({ baseURL: workspaceURL });
  const peer = await playwright.request.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner, peer, modelProvider);
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      await sql`create schema "QA empty"`;
      await sql`create table public.schema_receipt (id int)`;
      await sql`create view public.schema_view as select id from public.schema_receipt`;
      await sql`create materialized view public.schema_snapshot as select id from public.schema_receipt`;
      for (const restricted of [false, true]) {
        const { workspace } = await invoke(
          owner,
          accountCommands.getSession,
          {},
        );
        if (restricted)
          await sql`insert into work_system_internal.builtin_rdb_settings (workspace_id,private) values (${workspace.id},true) on conflict (workspace_id) do update set private=true`;
        for (const reader of [owner, peer]) {
          const session = await invoke(reader, accountCommands.getSession, {});
          const permitted = !restricted || reader === owner;
          const judgments: boolean[] = [];
          const schemaReads: string[] = [];
          const places = [
            "public",
            "work_system",
            "QA empty",
            "work_system_internal",
            "work_system_ref",
            "absent",
          ].map((name) => ({
            kind: "database-schema",
            id: JSON.stringify(["workspace", name]),
          }));
          places.push(
            ...["schema_receipt", "schema_view", "removed"].map((name) => ({
              kind: "database-table",
              id: JSON.stringify(["workspace", "public", name]),
            })),
          );
          await checkHistoryLocations(
            session,
            places,
            new AbortController().signal,
            (_locations, visible) => judgments.push(...visible),
            {
              remote: async (name, input) => {
                if (name === "schema.list") schemaReads.push(name);
                const response = await reader.post(`/api/commands/${name}`, {
                  data: input,
                });
                if (response.status() === 404)
                  throw new CommandError("not_found", "Not found.", 404);
                expect(response.status()).toBe(200);
                return response.json();
              },
              desktop: () => false,
              local: async () => {
                throw new Error("Unexpected local read");
              },
              posts: async () => [],
            },
          );
          expect(judgments).toEqual([
            permitted,
            permitted,
            permitted,
            false,
            false,
            false,
            permitted,
            permitted,
            false,
          ]);
          expect(schemaReads).toHaveLength(permitted ? 1 : 0);
          const original = {
            rdb: workspace.id,
            schema: "public",
            table: "schema_receipt",
          };
          if (!permitted) {
            for (const [command, data] of [
              [schemaCommands.list.name, { rdb: workspace.id }],
              [tableCommands.describe.name, original],
              [
                tableCommands.list.name,
                { rdb: workspace.id, schema: "public" },
              ],
            ] as const) {
              expect(
                (
                  await reader.post(`/api/commands/${command}`, { data })
                ).status(),
              ).toBe(404);
            }
            continue;
          }
          const description = await invoke(
            reader,
            tableCommands.describe,
            original,
          );
          expect(
            description.columns.map((column) => [column.name, column.type]),
          ).toEqual([["id", "integer"]]);
          expect(description.view_definition).toBeNull();
          const schemas = await invoke(reader, schemaCommands.list, {
            rdb: workspace.id,
          });
          for (const schema of ["public", "QA empty", "work_system"]) {
            const { tables } = await invoke(reader, tableCommands.list, {
              rdb: workspace.id,
              schema,
            });
            expect(
              schemas.schemas.find((row) => row.name === schema)?.table_count,
            ).toBe(tables.length);
            if (schema === "QA empty") expect(tables).toEqual([]);
            if (schema === "work_system") {
              expect(
                tables.find((row) => row.name === "members"),
              ).toMatchObject({ kind: "view", estimated_rows: 2 });
            }
            if (schema === "public") {
              expect(
                tables.find((row) => row.name === "schema_receipt"),
              ).toMatchObject({ kind: "table", estimated_rows: null });
              expect(
                tables.find((row) => row.name === "schema_view")?.kind,
              ).toBe("view");
              expect(
                tables.find((row) => row.name === "schema_snapshot")?.kind,
              ).toBe("materialized_view");
            }
          }
        }
      }
    } finally {
      await sql.end();
    }
  } finally {
    await Promise.all([owner.dispose(), peer.dispose()]);
  }
});
