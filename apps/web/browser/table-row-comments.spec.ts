import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type BrowserContext,
  expect,
  type Page,
  test as playwrightTest,
} from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function saveShot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

async function signedInsertPage(
  context: BrowserContext,
  origin: string,
  cookie: string | null,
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
  await page.goto(`${origin}/data/workspace/schemas/public/tables/web_input`);
  return page;
}

test("DC-08 Table row comments: composite PK Comment on row, representative value, filter, highlight, delete/reinsert, non-PK guards, two logins and revocation", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const evidenceDirs = [
    info.outputPath("evidence"),
    ...(process.env.TABLE_ROW_COMMENTS_EVIDENCE_DIR
      ? [process.env.TABLE_ROW_COMMENTS_EVIDENCE_DIR]
      : []),
  ];

  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );

    await sql`create schema sales`;
    await sql`create table sales.items (
      code text not null,
      part int not null,
      label text,
      primary key (part, code)
    )`;
    await sql`insert into sales.items (code, part, label) values ('x', 1, 'Northwind'), ('x', 2, 'Acme')`;
    await sql`create table sales.deferred_items (
      code text not null,
      part int not null,
      note text,
      primary key (part, code) deferrable initially deferred
    )`;
    await sql`insert into sales.deferred_items (code, part, note) values ('x', 1, 'Deferred row')`;
    await sql`create table sales.only_unique (id int unique, label text)`;
    await sql`insert into sales.only_unique values (1, 'Unique row')`;
    await sql`create table sales.no_key (id int, label text)`;
    await sql`insert into sales.no_key values (1, 'Keyless row')`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await installRowReadGuard(sql);

    const dbCounts = async () => {
      const [channels] =
        await sql`select count(*)::int as n from work_system_internal.table_channels`;
      const [anchors] =
        await sql`select count(*)::int as n from work_system_internal.table_row_anchors`;
      const [threads] =
        await sql`select count(*)::int as n from work_system_internal.threads where channel_id like 'dt-%'`;
      const [witnesses] =
        await sql`select count(*)::int as n from work_system_internal.original_row_witness`;
      return {
        tableChannels: channels?.n ?? 0,
        rowAnchors: anchors?.n ?? 0,
        tableThreads: threads?.n ?? 0,
        originalRowWitnesses: witnesses?.n ?? 0,
      };
    };

    const [ownerPage, readerPage] = await Promise.all([
      owner.newPage(),
      reader.newPage(),
    ]);
    await ownerPage.setViewportSize({ width: 1424, height: 860 });
    await readerPage.setViewportSize({ width: 1424, height: 860 });

    const ownerRequests: Array<{ command: string; body: unknown }> = [];
    const readerRequests: Array<{ command: string; body: unknown }> = [];
    for (const [page, log] of [
      [ownerPage, ownerRequests],
      [readerPage, readerRequests],
    ] as const) {
      page.on("request", (req) => {
        if (req.method() !== "POST") return;
        const url = new URL(req.url());
        if (!url.pathname.startsWith("/api/commands/")) return;
        log.push({
          command: url.pathname.slice("/api/commands/".length),
          body: req.postDataJSON(),
        });
      });
    }

    const itemsPath = "/data/workspace/schemas/sales/tables/items";
    await Promise.all([ownerPage.goto(itemsPath), readerPage.goto(itemsPath)]);
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', { hasText: "Northwind" }),
    ).toBeVisible();
    await expect(
      readerPage.locator('[data-slot="data-cell"]', { hasText: "Northwind" }),
    ).toBeVisible();

    // Viewing original table performs zero writes and never issues originalRowId.
    expect(await dbCounts()).toEqual({
      tableChannels: 0,
      rowAnchors: 0,
      tableThreads: 0,
      originalRowWitnesses: 0,
    });

    // Right-click composite PK row (part=1, code='x') -> Comment on row.
    await ownerPage
      .locator('[data-slot="data-cell"]', { hasText: "Northwind" })
      .click({ button: "right" });
    const commentOnRow = ownerPage.getByRole("menuitem", {
      name: "Comment on row",
      exact: true,
    });
    await expect(commentOnRow).toBeVisible();
    await commentOnRow.click();

    const ownerDrawer = ownerPage.getByRole("dialog", {
      name: "items | Comments",
    });
    await expect(ownerDrawer).toBeVisible();
    const ownerAnchorBar = ownerDrawer.locator(
      '[data-slot="composer-row-anchor"]',
    );
    await expect(ownerAnchorBar).toContainText("items · 1, x · Northwind");
    await saveShot(ownerPage, evidenceDirs, "01-comment-on-row-drawer.png");

    // Opening Comment on row before sending still performs zero writes.
    expect(await dbCounts()).toEqual({
      tableChannels: 0,
      rowAnchors: 0,
      tableThreads: 0,
      originalRowWitnesses: 0,
    });
    expect(
      ownerRequests.filter((r) => r.command === "dataChannel.ensure"),
    ).toHaveLength(0);
    expect(
      ownerRequests.filter((r) => r.command === "thread.create"),
    ).toHaveLength(0);

    // Removing the row anchor keeps the typed draft.
    const ownerEditor = ownerDrawer.getByRole("textbox", {
      name: "Comment on items",
      exact: true,
    });
    await ownerEditor.click();
    await ownerPage.keyboard.type("Contract review for Northwind");
    await ownerDrawer
      .getByRole("button", { name: "Remove row anchor", exact: true })
      .click();
    await expect(ownerAnchorBar).toHaveCount(0);
    await expect(ownerEditor).toContainText("Contract review for Northwind");

    // Re-trigger Comment on row on row (1, 'x') and send the first row-anchored post.
    await ownerPage
      .locator('[data-slot="data-cell"]', { hasText: "Northwind" })
      .click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Comment on row", exact: true })
      .click();
    await expect(ownerAnchorBar).toContainText("items · 1, x · Northwind");
    const refreshedOwnerEditor = ownerDrawer.getByRole("textbox", {
      name: "Comment on items",
      exact: true,
    });
    await refreshedOwnerEditor.click();
    await ownerPage.keyboard.type("Contract review for Northwind");
    const firstPost = ownerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.create" &&
        res.status() === 200,
    );
    await ownerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await firstPost;

    expect(
      ownerRequests.filter((r) => r.command === "thread.create"),
    ).toHaveLength(1);
    expect(await dbCounts()).toEqual({
      tableChannels: 1,
      rowAnchors: 1,
      tableThreads: 1,
      originalRowWitnesses: 0,
    });

    // Thread renders with composite PK label (items · 1, x) and no Row deleted badge.
    await expect(
      ownerDrawer.getByText("Contract review for Northwind", { exact: true }),
    ).toBeVisible();
    await expect(
      ownerDrawer.locator('[data-slot="row-thread-label"]').first(),
    ).toContainText("items · 1, x");
    await expect(ownerDrawer.getByText("Row deleted")).toHaveCount(0);

    // Row-end count updates to 1 on row (1, 'x') for BOTH owner and reader; row (2, 'x') stays 0.
    const ownerRow1 = ownerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Northwind" });
    const ownerRow2 = ownerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Acme" });
    const readerRow1 = readerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Northwind" });
    const readerRow2 = readerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Acme" });
    await expect(
      ownerRow1.getByRole("button", { name: "1 threads on this row" }),
    ).toHaveText("1");
    await expect(
      ownerRow2.getByRole("button", { name: "0 threads on this row" }),
    ).toHaveText("");
    await expect(
      readerRow1.getByRole("button", { name: "1 threads on this row" }),
    ).toHaveText("1");
    await expect(
      readerRow2.getByRole("button", { name: "0 threads on this row" }),
    ).toHaveText("");

    // Owner posts a Private row-anchored comment and an unanchored general comment.
    await ownerPage
      .locator('[data-slot="data-cell"]', { hasText: "Northwind" })
      .click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Comment on row", exact: true })
      .click();
    await expect(ownerAnchorBar).toContainText("items · 1, x · Northwind");
    await ownerDrawer.getByRole("checkbox", { name: "Private" }).click();
    const postComposerEditor = ownerDrawer.getByRole("textbox", {
      name: "Comment on items",
      exact: true,
    });
    await postComposerEditor.click();
    await ownerPage.keyboard.type("Owner private pricing note");
    const secondPost = ownerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.create" &&
        res.status() === 200,
    );
    await ownerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await secondPost;

    // General unanchored table comment should NOT increment row (1, 'x') count.
    await expect(ownerAnchorBar).toHaveCount(0);
    await postComposerEditor.click();
    await ownerPage.keyboard.type("General table note");
    const thirdPost = ownerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.create" &&
        res.status() === 200,
    );
    await ownerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await thirdPost;

    expect(
      ownerRequests.filter((r) => r.command === "thread.create"),
    ).toHaveLength(3);
    expect(await dbCounts()).toEqual({
      tableChannels: 1,
      rowAnchors: 2,
      tableThreads: 3,
      originalRowWitnesses: 0,
    });
    const ownerScreen = ownerPage.locator('[data-slot="table-screen"]');
    const readerScreen = readerPage.locator('[data-slot="table-screen"]');
    await expect(
      ownerScreen.getByRole("button", { name: "Comments", exact: true }),
    ).toHaveText("3");
    await expect(
      ownerRow1.getByRole("button", { name: "2 threads on this row" }),
    ).toHaveText("2");
    await expect(
      readerScreen.getByRole("button", { name: "Comments", exact: true }),
    ).toHaveText("2");
    await expect(
      readerRow1.getByRole("button", { name: "1 threads on this row" }),
    ).toHaveText("1");

    // Reader clicks row (1, 'x') thread count -> filtered Drawer (Row 1, x) + non-member Join bar.
    await readerRow1
      .getByRole("button", { name: "1 threads on this row" })
      .click();
    const readerDrawer = readerPage.getByRole("dialog", {
      name: "items | Comments",
    });
    await expect(readerDrawer).toBeVisible();
    await expect(
      readerDrawer.locator('[data-slot="row-filter"]'),
    ).toContainText("Row 1, x");
    await expect(
      readerDrawer.getByText("Contract review for Northwind", { exact: true }),
    ).toBeVisible();
    await expect(
      readerDrawer.getByText("Owner private pricing note"),
    ).toHaveCount(0);
    await expect(readerDrawer.getByText("General table note")).toHaveCount(0);
    await expect(
      readerDrawer.getByText("Join Workspace to comment", { exact: true }),
    ).toBeVisible();
    await saveShot(
      readerPage,
      evidenceDirs,
      "02-reader-filtered-not-joined.png",
    );

    // Reader joins public RDB -> composer appears pinned to Row 1, x -> posts anchored reply.
    const joinDone = readerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/rdb.join" &&
        res.status() === 200,
    );
    await readerDrawer
      .getByRole("button", { name: "Join database", exact: true })
      .click();
    await joinDone;
    await expect(
      readerDrawer.locator('[data-slot="composer-row-anchor"]'),
    ).toContainText("items · 1, x · Northwind");
    const readerEditor = readerDrawer.getByRole("textbox", {
      name: "Comment on items",
      exact: true,
    });
    await readerEditor.click();
    await readerPage.keyboard.type("Reader follow-up on row 1, x");
    const readerPost = readerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.create" &&
        res.status() === 200,
    );
    await readerDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await readerPost;
    expect(
      readerRequests.filter((r) => r.command === "thread.create"),
    ).toHaveLength(1);
    await expect(
      readerDrawer.getByText("Reader follow-up on row 1, x", { exact: true }),
    ).toBeVisible();
    await expect(
      ownerRow1.getByRole("button", { name: "3 threads on this row" }),
    ).toHaveText("3");
    await expect(
      readerRow1.getByRole("button", { name: "2 threads on this row" }),
    ).toHaveText("2");

    // Clearing the row filter shows all visible threads including the unanchored general note.
    await readerDrawer
      .getByRole("button", { name: "Show all threads", exact: true })
      .click();
    await expect(readerDrawer.locator('[data-slot="row-filter"]')).toHaveCount(
      0,
    );
    await expect(
      readerDrawer.getByText("General table note", { exact: true }),
    ).toBeVisible();

    // Clicking the thread's row anchor switches from Structure back to Data and highlights row (1, 'x').
    await ownerScreen.getByRole("tab", { name: "Structure" }).click();
    await expect(
      ownerScreen.getByRole("tab", { name: "Structure" }),
    ).toHaveAttribute("aria-selected", "true");
    await ownerDrawer
      .locator('[data-slot="row-thread-label"] button')
      .first()
      .click();
    await expect(
      ownerScreen.getByRole("tab", { name: "Data" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(ownerRow1).toHaveAttribute("data-highlighted", "true");
    await expect(ownerRow2).not.toHaveAttribute("data-highlighted", "true");
    await saveShot(ownerPage, evidenceDirs, "03-anchor-highlighted-row.png");

    // Delete & Reinsert contract (DC-08): deleting row marks Row deleted, reinserting restores it.
    await sql`delete from sales.items where part = 1 and code = 'x'`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await ownerPage.goto(itemsPath);
    await ownerScreen
      .getByRole("button", { name: "Comments", exact: true })
      .click();
    const deletedDrawer = ownerPage.getByRole("dialog", {
      name: "items | Comments",
    });
    await expect(
      deletedDrawer.locator('[data-slot="row-thread-label"]').first(),
    ).toContainText("Row deleted");
    await expect(
      deletedDrawer.locator('[data-slot="row-thread-label"] button').first(),
    ).toBeDisabled();
    await saveShot(ownerPage, evidenceDirs, "04-row-deleted-badge.png");

    await sql`insert into sales.items (code, part, label) values ('x', 1, 'Northwind')`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await ownerPage.goto(itemsPath);
    await expect(
      ownerRow1.getByRole("button", { name: "3 threads on this row" }),
    ).toHaveText("3");
    await ownerRow1
      .getByRole("button", { name: "3 threads on this row" })
      .click();
    const restoredDrawer = ownerPage.getByRole("dialog", {
      name: "items | Comments",
    });
    await expect(restoredDrawer.getByText("Row deleted")).toHaveCount(0);
    await expect(
      restoredDrawer.locator('[data-slot="row-thread-label"] button').first(),
    ).toBeEnabled();
    await restoredDrawer
      .locator('[data-slot="row-thread-label"] button')
      .first()
      .click();
    await expect(ownerRow1).toHaveAttribute("data-highlighted", "true");

    // Responsive 710px and 480px + Dark mode check on open Table + filtered Drawer.
    for (const width of [710, 480]) {
      await ownerPage.setViewportSize({ width, height: 820 });
      await expect(restoredDrawer).toBeVisible();
      await expect(
        restoredDrawer.locator('[data-slot="row-filter"]'),
      ).toContainText("Row 1, x");
      await saveShot(ownerPage, evidenceDirs, `05-drawer-${width}.png`);
    }
    await ownerPage.setViewportSize({ width: 1424, height: 860 });
    await ownerPage.evaluate(() =>
      document.documentElement.classList.add("dark"),
    );
    await expect(restoredDrawer).toBeVisible();
    await saveShot(ownerPage, evidenceDirs, "06-drawer-dark.png");
    await ownerPage.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );

    // Deferrable PK (rowKey === null) STILL supports Comment on row, count, and filter.
    await ownerPage.goto("/data/workspace/schemas/sales/tables/deferred_items");
    const deferredCell = ownerPage.locator('[data-slot="data-cell"]', {
      hasText: "Deferred row",
    });
    await expect(deferredCell).toBeVisible();
    await deferredCell.click({ button: "right" });
    await expect(
      ownerPage.getByRole("menuitem", { name: "Comment on row", exact: true }),
    ).toBeVisible();
    await ownerPage
      .getByRole("menuitem", { name: "Comment on row", exact: true })
      .click();
    const deferredDrawer = ownerPage.getByRole("dialog", {
      name: "deferred_items | Comments",
    });
    await expect(
      deferredDrawer.locator('[data-slot="composer-row-anchor"]'),
    ).toContainText("deferred_items · 1, x · Deferred row");
    await deferredDrawer
      .getByRole("textbox", { name: "Comment on deferred_items", exact: true })
      .click();
    await ownerPage.keyboard.type("Anchored on deferrable PK");
    const deferredPost = ownerPage.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/commands/thread.create" &&
        res.status() === 200,
    );
    await deferredDrawer
      .getByRole("button", { name: "Send", exact: true })
      .click();
    await deferredPost;
    await expect(
      ownerPage
        .locator('[data-slot="data-row"]')
        .filter({ hasText: "Deferred row" })
        .getByRole("button", { name: "1 threads on this row" }),
    ).toHaveText("1");

    // UNIQUE-only and keyless tables NEVER expose Comment on row or row-end thread buttons.
    for (const [tableName, cellText] of [
      ["only_unique", "Unique row"],
      ["no_key", "Keyless row"],
    ] as const) {
      await ownerPage.goto(`/data/workspace/schemas/sales/tables/${tableName}`);
      const cell = ownerPage.locator('[data-slot="data-cell"]', {
        hasText: cellText,
      });
      await expect(cell).toBeVisible();
      await expect(
        ownerPage.locator('[aria-label$="threads on this row"]'),
      ).toHaveCount(0);
      await cell.click({ button: "right" });
      await expect(
        ownerPage.getByRole("menuitem", { name: "Copy ⌘C", exact: true }),
      ).toBeVisible();
      await expect(
        ownerPage.getByRole("menuitem", {
          name: "Comment on row",
          exact: true,
        }),
      ).toHaveCount(0);
      await ownerPage.keyboard.press("Escape");
    }

    // Revocation: reader viewing row-filtered Drawer loses access when RDB becomes Private and reader leaves.
    await readerDrawer
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(readerDrawer).toHaveCount(0);
    await readerRow1
      .getByRole("button", { name: "2 threads on this row" })
      .click();
    await expect(
      readerDrawer.locator('[data-slot="row-filter"]'),
    ).toContainText("Row 1, x");
    await sql`insert into work_system_internal.builtin_rdb_settings (workspace_id, private)
      values (${workspace.id}, true)
      on conflict (workspace_id) do update set private = true`;
    await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });
    await expect(
      readerPage
        .getByText("This page doesn't exist or you don't have access.", {
          exact: true,
        })
        .first(),
    ).toBeVisible();
    await expect(readerDrawer.locator('[data-slot="row-filter"]')).toHaveCount(
      0,
    );
    await expect(readerPage.getByText("Northwind")).toHaveCount(0);
  } finally {
    await sql.end();
    await Promise.all([owner.close(), reader.close()]);
  }
});

playwrightTest(
  "DC-08 Issue branch device-added row never offers Comment on row or row-end thread count while original rows do",
  async ({ browser }) => {
    await withInsertFixture(
      async ({ a, branch, origin, author, addOriginalLabel }) => {
        await addOriginalLabel("Original customer");
        const owner = await browser.newContext();
        try {
          const page = await signedInsertPage(
            owner,
            origin,
            a.state.headers.get("cookie"),
            author.discovery,
          );
          await expect(
            page.locator('[data-slot="data-cell"]', {
              hasText: "Original customer",
            }),
          ).toBeVisible();
          // 08 DE-13 prioritizes row-tracking setup (5-2) over Require review (6),
          // so switch to FLOW-001 through the DV-10 sidebar branch selector.
          const picker = page
            .locator('[data-slot="data-branch-selector"]')
            .first();
          if (!(await picker.isVisible()))
            await page
              .getByRole("button", { name: "Structured Data", exact: true })
              .first()
              .click();
          await picker.getByRole("button", { name: /Original|FLOW-/ }).click();
          await page.getByPlaceholder("Search issues").fill("FLOW-001");
          await page
            .getByRole("option", { name: /FLOW-001.*Preview/ })
            .last()
            .click();
          await page
            .getByRole("button", { name: "Insert row", exact: true })
            .click();
          const form = page.getByRole("dialog");
          await form.getByLabel(/^label /).fill("Device-only row");
          const insertDone = page.waitForResponse(
            (res) =>
              new URL(res.url()).pathname === "/api/commands/row.insert" &&
              res.status() === 200,
          );
          await form
            .getByRole("button", { name: "Insert", exact: true })
            .click();
          await insertDone;
          expect(branch).toBeTruthy();

          const originalRow = page
            .locator('[data-slot="data-row"]')
            .filter({ hasText: "Original customer" });
          const addedRow = page.locator(
            '[data-slot="data-row"][data-branch-status="added"]',
          );
          await expect(originalRow).toBeVisible();
          await expect(addedRow).toContainText("Device-only row");

          // Original row has row-end button and Comment on row.
          await expect(
            originalRow.getByRole("button", { name: "0 threads on this row" }),
          ).toHaveCount(1);
          await originalRow
            .locator('[data-slot="data-cell"]', {
              hasText: "Original customer",
            })
            .click({ button: "right" });
          await expect(
            page.getByRole("menuitem", { name: "Comment on row", exact: true }),
          ).toBeVisible();
          await page.keyboard.press("Escape");

          // Device-added row has NO row-end button and NO Comment on row.
          await expect(
            addedRow.locator('[aria-label$="threads on this row"]'),
          ).toHaveCount(0);
          await addedRow
            .locator('[data-slot="data-cell"]', { hasText: "Device-only row" })
            .click({ button: "right" });
          await expect(
            page.getByRole("menuitem", { name: "Copy ⌘C", exact: true }),
          ).toBeVisible();
          await expect(
            page.getByRole("menuitem", { name: "Comment on row", exact: true }),
          ).toHaveCount(0);
        } finally {
          await owner.close();
        }
      },
      { liveEvents: true },
    );
  },
);

test("DC-08 repeated off-page row-comment jumps after filter edit locate the second row and preserve saved personal filters", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const evidenceDirs = [
    info.outputPath("evidence"),
    ...(process.env.TABLE_ROW_COMMENTS_EVIDENCE_DIR
      ? [process.env.TABLE_ROW_COMMENTS_EVIDENCE_DIR]
      : []),
  ];
  const rowQueries: Array<{
    filters: unknown;
    sort: unknown;
    cursor: unknown;
  }> = [];
  const measurements: Record<string, unknown> = {
    rowQueries,
  };
  let ownerPage: Page | undefined;

  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace, member } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );

    await sql`create schema sales`;
    await sql`create table sales.paged_items (
      label text not null,
      code text not null,
      part int not null,
      primary key (part, code)
    )`;
    await sql`insert into sales.paged_items (label, code, part)
      select 'Row ' || lpad(g::text, 3, '0'), 'x', g
      from generate_series(1, 105) as g`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await installRowReadGuard(sql);

    const anchor102 = {
      columns: [
        { name: "part", type: "int4" },
        { name: "code", type: "text" },
      ],
      values: ["102", "x"],
    };
    const anchor104 = {
      columns: [
        { name: "part", type: "int4" },
        { name: "code", type: "text" },
      ],
      values: ["104", "x"],
    };
    await invoke(owner.request, conversationCommands.createThread, {
      data_channel: {
        rdb: workspace.id,
        schema: "sales",
        table: "paged_items",
      },
      row_anchor: anchor102,
      body: "Off-page comment for row 102",
      visibility: "public",
    });
    await invoke(owner.request, conversationCommands.createThread, {
      data_channel: {
        rdb: workspace.id,
        schema: "sales",
        table: "paged_items",
      },
      row_anchor: anchor104,
      body: "Off-page comment for row 104",
      visibility: "public",
    });

    ownerPage = await owner.newPage();
    await ownerPage.setViewportSize({ width: 1424, height: 860 });
    ownerPage.on("request", (req) => {
      if (req.method() !== "POST") return;
      const url = new URL(req.url());
      if (url.pathname !== "/api/commands/table.rows") return;
      const body = req.postDataJSON() as {
        filters?: unknown;
        sort?: unknown;
        cursor?: unknown;
      };
      rowQueries.push({
        filters: body.filters ?? [],
        sort: body.sort ?? null,
        cursor: body.cursor ?? null,
      });
    });

    const prefsKey = JSON.stringify([
      "table-preferences",
      workspace.id,
      member.id,
      workspace.id,
      "sales",
      "paged_items",
    ]);
    const readSavedPrefs = () =>
      ownerPage?.evaluate((key) => {
        const raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      }, prefsKey);

    await ownerPage.goto("/data/workspace/schemas/sales/tables/paged_items");
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', { hasText: "Row 001" }),
    ).toBeVisible();
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', { hasText: "Row 102" }),
    ).toHaveCount(0);
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', { hasText: "Row 104" }),
    ).toHaveCount(0);

    const screen = ownerPage.locator('[data-slot="table-screen"]');
    await screen.getByRole("button", { name: "Comments", exact: true }).click();
    const drawer = ownerPage.getByRole("dialog", {
      name: "paged_items | Comments",
    });
    await expect(drawer).toBeVisible();

    const jump102Button = drawer
      .locator('[data-slot="row-thread-label"] button')
      .filter({ hasText: "paged_items · 102, x" });
    const jump104Button = drawer
      .locator('[data-slot="row-thread-label"] button')
      .filter({ hasText: "paged_items · 104, x" });
    await expect(jump102Button).toBeVisible();
    await expect(jump104Button).toBeVisible();

    // 1. First jump to off-page row 102 -> applies temporary PK filter and highlights row 102.
    await jump102Button.click();
    const row102 = ownerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Row 102" });
    await expect(row102).toBeVisible();
    await expect(row102).toHaveAttribute("data-highlighted", "true");
    measurements.afterFirstJump = {
      queryCount: rowQueries.length,
      lastQuery: rowQueries[rowQueries.length - 1],
      savedPrefs: await readSavedPrefs(),
    };
    expect(measurements.afterFirstJump).toMatchObject({
      savedPrefs: null,
      lastQuery: {
        filters: [
          { column: "part", operator: "=", value: "102" },
          { column: "code", operator: "=", value: "x" },
        ],
      },
    });
    await saveShot(ownerPage, evidenceDirs, "07-first-offpage-jump-102.png");

    // 2. User edits filters -> clears highlightedAnchor and saves personal filter (label = Row 001).
    await screen.getByRole("button", { name: /^Filter/ }).click();
    await ownerPage
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await ownerPage
      .getByRole("button", { name: "Add filter", exact: true })
      .click();
    await ownerPage.getByRole("textbox", { name: "Value" }).fill("Row 001");
    await ownerPage.keyboard.press("Escape");
    const row001 = ownerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Row 001" });
    await expect(ownerPage.locator('[data-slot="data-row"]')).toHaveCount(1);
    await expect(row001).toBeVisible();
    await expect(row001).not.toHaveAttribute("data-highlighted", "true");
    measurements.afterFilterEdit = {
      queryCount: rowQueries.length,
      savedPrefs: await readSavedPrefs(),
    };
    expect(await readSavedPrefs()).toMatchObject({
      filters: [{ column: "label", operator: "=", value: "Row 001" }],
    });
    await saveShot(ownerPage, evidenceDirs, "08-after-user-filter-edit.png");

    // 3. Second jump to another off-page/filtered-out row 104 -> must query and highlight row 104.
    const queriesBeforeSecondJump = rowQueries.length;
    await jump104Button.click();
    const row104 = ownerPage
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Row 104" });
    try {
      await expect(row104).toBeVisible({ timeout: 5000 });
      await expect(row104).toHaveAttribute("data-highlighted", "true", {
        timeout: 5000,
      });
    } finally {
      measurements.afterSecondJump = {
        queriesBeforeSecondJump,
        queryCount: rowQueries.length,
        queriesAdded: rowQueries.slice(queriesBeforeSecondJump),
        visibleRows: await ownerPage
          .locator('[data-slot="data-row"]')
          .allInnerTexts(),
        highlightedRows: await ownerPage
          .locator('[data-slot="data-row"][data-highlighted="true"]')
          .allInnerTexts(),
        savedPrefs: await readSavedPrefs(),
      };
      await saveShot(ownerPage, evidenceDirs, "09-second-offpage-jump-104.png");
    }
    expect(rowQueries.slice(queriesBeforeSecondJump)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filters: [
            { column: "part", operator: "=", value: "104" },
            { column: "code", operator: "=", value: "x" },
          ],
        }),
      ]),
    );

    // 4. Saved personal filter must remain intact even after sort change and page reload.
    expect(await readSavedPrefs()).toMatchObject({
      filters: [{ column: "label", operator: "=", value: "Row 001" }],
    });
    await screen.getByRole("button", { name: /^label\b/ }).click();
    await expect(row104).toHaveAttribute("data-highlighted", "true");
    const prefsAfterSort = await readSavedPrefs();
    measurements.afterSortDuringTemporaryFilter = {
      savedPrefs: prefsAfterSort,
    };
    expect(prefsAfterSort).toMatchObject({
      sort: { column: "label", direction: "asc" },
      filters: [{ column: "label", operator: "=", value: "Row 001" }],
    });

    await ownerPage.reload();
    await expect(ownerPage.locator('[data-slot="data-row"]')).toHaveCount(1);
    await expect(row001).toBeVisible();
    await expect(row104).toHaveCount(0);
    await expect(screen.getByRole("button", { name: /^Filter/ })).toContainText(
      "1",
    );
    measurements.afterReload = {
      visibleRows: await ownerPage
        .locator('[data-slot="data-row"]')
        .allInnerTexts(),
      savedPrefs: await readSavedPrefs(),
    };
    await saveShot(
      ownerPage,
      evidenceDirs,
      "10-reload-preserves-personal-filter.png",
    );
  } finally {
    for (const dir of evidenceDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "repeat-jump-measurements.json"),
        `${JSON.stringify(measurements, null, 2)}\n`,
      );
    }
    await sql.end();
    await Promise.all([owner.close(), reader.close()]);
  }
});
