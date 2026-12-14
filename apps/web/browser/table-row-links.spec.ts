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
import { openSession } from "./device-data-session";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";
import { withInsertFixture } from "./table-insert.fixture.mjs";

async function saveShot(page: Page, dirs: string[], name: string) {
  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: "disabled" });
  }
}

async function grantClipboard(context: BrowserContext, origin: string) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin,
  });
}

async function readClipboard(page: Page) {
  return page.evaluate(() => navigator.clipboard.readText());
}

test("08 DB-12/DQ-09 primary key row links: composite PK order, special chars, out-of-100 rows, reload/History, UNIQUE/keyless/view/DB-13 guards, deletion and revocation", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const freshReader = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  const evidenceDirs = [
    info.outputPath("evidence"),
    ...(process.env.TABLE_ROW_LINKS_EVIDENCE_DIR
      ? [process.env.TABLE_ROW_LINKS_EVIDENCE_DIR]
      : []),
  ];
  const measurements: Record<string, unknown> = {
    urls: {},
    checks: {},
  };

  try {
    await Promise.all([
      grantClipboard(owner, workspaceURL),
      grantClipboard(reader, workspaceURL),
      grantClipboard(freshReader, workspaceURL),
    ]);
    await setupAccounts(owner.request, reader.request, modelProvider);
    // Copy reader session cookie to a clean third context for fresh-context link opens.
    const readerCookies = await reader.cookies(workspaceURL);
    await freshReader.addCookies(readerCookies);

    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    const { member: readerMember } = await invoke(
      reader.request,
      accountCommands.getSession,
      {},
    );

    await sql`create schema sales`;
    // Composite PK (part, code) intentionally differs from table column order (code, part, label).
    await sql`create table sales."order items" (
      code text not null,
      part int not null,
      label text,
      primary key (part, code)
    )`;
    await sql`insert into sales."order items" (code, part, label) values
      ('a,b', 12, 'Comma Key Row'),
      ('100% off, now', 25, 'Percent And Space Row'),
      ('plain', 1, 'First Row')`;

    await sql`create table sales.deferred_items (
      code text not null,
      part int not null,
      note text,
      primary key (part, code) deferrable initially deferred
    )`;
    await sql`insert into sales.deferred_items (code, part, note) values ('d,1', 7, 'Deferred PK Row')`;

    await sql`create table sales.many_rows (
      id int primary key,
      label text not null
    )`;
    await sql`insert into sales.many_rows
      select n, 'Row #' || lpad(n::text, 3, '0')
      from generate_series(1, 125) n`;

    await sql`create table sales.only_unique (id int not null unique, label text)`;
    await sql`insert into sales.only_unique values (1, 'Unique Only Row')`;

    await sql`create table sales.no_key (id int, label text)`;
    await sql`insert into sales.no_key values (1, 'Keyless Row')`;

    await sql`create view sales.items_view as select part, code, label from sales."order items"`;

    // DB-13 product reference table.
    const channels = await invoke(
      owner.request,
      conversationCommands.listChannels,
      { joinedOnly: true, archived: false },
    );
    const general = channels.find((c) => c.name === "general");
    if (!general) throw new Error("Missing general channel");
    const openThread = await invoke(
      owner.request,
      conversationCommands.createThread,
      {
        body: "DB-13 visible reference target",
        channelId: general.id,
        visibility: "public",
      },
    );
    const privateThread = await invoke(
      owner.request,
      conversationCommands.createThread,
      {
        body: "DB-13 owner-only secret target",
        channelId: general.id,
        visibility: "private",
      },
    );
    await sql`create table sales.ref_items (
      id int primary key,
      thread_id text references work_system_ref.threads(id) on delete set null
    )`;
    await sql`insert into sales.ref_items (id, thread_id) values
      (1, ${openThread.id}),
      (2, ${privateThread.id})`;

    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await invoke(reader.request, rdbCommands.join, { rdbId: workspace.id });
    await installRowReadGuard(sql);

    const witnessCount = async () => {
      const [row] =
        await sql`select count(*)::int as n from work_system_internal.original_row_witness`;
      return row?.n ?? 0;
    };
    expect(await witnessCount()).toBe(0);

    const ownerPage = await owner.newPage();
    await ownerPage.setViewportSize({ width: 1424, height: 860 });

    // 1. Owner copies composite PK row links via right-click Copy link to row.
    await ownerPage.goto("/data/workspace/schemas/sales/tables/order%20items");
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', {
        hasText: "Comma Key Row",
      }),
    ).toBeVisible();

    await ownerPage
      .locator('[data-slot="data-cell"]', { hasText: "Comma Key Row" })
      .click({ button: "right" });
    const copyMenuItem = ownerPage.getByRole("menuitem", {
      name: "Copy link to row",
      exact: true,
    });
    await expect(copyMenuItem).toBeVisible();
    await expect(copyMenuItem).toBeEnabled();
    await saveShot(ownerPage, evidenceDirs, "01-owner-copy-link-menu.png");
    await copyMenuItem.click();

    const commaRowHref = await readClipboard(ownerPage);
    const commaRowUrl = new URL(commaRowHref);
    expect(commaRowUrl.pathname + commaRowUrl.search).toBe(
      "/data/workspace/schemas/sales/tables/order%20items?row=12,a%2Cb",
    );
    (measurements.urls as Record<string, string>).compositeCommaRow =
      commaRowUrl.pathname + commaRowUrl.search;

    await ownerPage
      .locator('[data-slot="data-cell"]', {
        hasText: "Percent And Space Row",
      })
      .click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Copy link to row", exact: true })
      .click();
    const specialRowHref = await readClipboard(ownerPage);
    const specialRowUrl = new URL(specialRowHref);
    expect(specialRowUrl.pathname + specialRowUrl.search).toBe(
      "/data/workspace/schemas/sales/tables/order%20items?row=25,100%25%20off%2C%20now",
    );
    (measurements.urls as Record<string, string>).compositePercentSpaceRow =
      specialRowUrl.pathname + specialRowUrl.search;

    // Deferrable PK also supports Copy link to row.
    await ownerPage.goto("/data/workspace/schemas/sales/tables/deferred_items");
    await expect(
      ownerPage.locator('[data-slot="data-cell"]', {
        hasText: "Deferred PK Row",
      }),
    ).toBeVisible();
    await ownerPage
      .locator('[data-slot="data-cell"]', { hasText: "Deferred PK Row" })
      .click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Copy link to row", exact: true })
      .click();
    const deferredHref = await readClipboard(ownerPage);
    expect(new URL(deferredHref).pathname + new URL(deferredHref).search).toBe(
      "/data/workspace/schemas/sales/tables/deferred_items?row=7,d%2C1",
    );

    // 2. Owner scrolls past 100 rows on sales.many_rows and copies link to row #120.
    await ownerPage.goto("/data/workspace/schemas/sales/tables/many_rows");
    await expect(ownerPage.locator('[data-slot="data-row"]')).toHaveCount(100);
    const moreRows = ownerPage.waitForResponse(
      (res) =>
        res.url().endsWith("/api/commands/table.rows") &&
        !!res.request().postDataJSON()?.cursor,
    );
    await ownerPage
      .locator('[data-slot="data-row"]')
      .last()
      .scrollIntoViewIfNeeded();
    expect((await moreRows).status()).toBe(200);
    await expect(ownerPage.locator('[data-slot="data-row"]')).toHaveCount(125);
    const row120Cell = ownerPage.locator('[data-slot="data-cell"]', {
      hasText: "Row #120",
    });
    await row120Cell.scrollIntoViewIfNeeded();
    await row120Cell.click({ button: "right" });
    await ownerPage
      .getByRole("menuitem", { name: "Copy link to row", exact: true })
      .click();
    const row120Href = await readClipboard(ownerPage);
    expect(new URL(row120Href).pathname + new URL(row120Href).search).toBe(
      "/data/workspace/schemas/sales/tables/many_rows?row=120",
    );
    (measurements.urls as Record<string, string>).outOf100Row =
      new URL(row120Href).pathname + new URL(row120Href).search;

    // 3. UNIQUE-only, keyless, and view never show Copy link to row.
    for (const [path, cellText, shot] of [
      [
        "/data/workspace/schemas/sales/tables/only_unique",
        "Unique Only Row",
        "02-unique-only-no-copy-link.png",
      ],
      ["/data/workspace/schemas/sales/tables/no_key", "Keyless Row", null],
      [
        "/data/workspace/schemas/work_system/tables/threads",
        openThread.id,
        null,
      ],
    ] as const) {
      await ownerPage.goto(path);
      const cell = ownerPage.locator('[data-slot="data-cell"]', {
        hasText: cellText,
      });
      await expect(cell).toBeVisible();
      await cell.click({ button: "right" });
      await expect(
        ownerPage.getByRole("menuitem", { name: "Copy ⌘C", exact: true }),
      ).toBeVisible();
      await expect(
        ownerPage.getByRole("menuitem", {
          name: "Copy link to row",
          exact: true,
        }),
      ).toHaveCount(0);
      if (shot) await saveShot(ownerPage, evidenceDirs, shot);
      await ownerPage.keyboard.press("Escape");
    }

    // 4. Reader opens copied composite PK link in a fresh browser context -> highlight, re-copy, reload, History.
    const readerPage = await freshReader.newPage();
    await readerPage.setViewportSize({ width: 1424, height: 860 });
    await readerPage.goto(commaRowHref);
    const highlightedCommaRow = readerPage
      .locator('[data-slot="data-row"][data-highlighted="true"]')
      .filter({ hasText: "Comma Key Row" });
    await expect(highlightedCommaRow).toBeVisible();
    await expect(
      highlightedCommaRow.locator('[data-column="label"]'),
    ).toHaveClass(/bg-muted/);
    expect(
      new URL(readerPage.url()).pathname + new URL(readerPage.url()).search,
    ).toBe("/data/workspace/schemas/sales/tables/order%20items?row=12,a%2Cb");
    await saveShot(
      readerPage,
      evidenceDirs,
      "03-reader-fresh-context-composite-highlight.png",
    );

    // Re-copying link from opened address produces the exact same address (08 line 798).
    await highlightedCommaRow
      .locator('[data-column="label"]')
      .click({ button: "right" });
    await readerPage
      .getByRole("menuitem", { name: "Copy link to row", exact: true })
      .click();
    expect(await readClipboard(readerPage)).toBe(commaRowHref);

    // Reload preserves URL and highlighted row.
    await readerPage.reload();
    await expect(highlightedCommaRow).toBeVisible();
    expect(
      new URL(readerPage.url()).pathname + new URL(readerPage.url()).search,
    ).toBe("/data/workspace/schemas/sales/tables/order%20items?row=12,a%2Cb");

    // Verify History: open from an existing workspace session so visits records it, close tab, reload (checkHistoryLocations), and reopen via History dialog.
    await readerPage.goto("/#/later");
    await expect(readerPage).toHaveURL(/#\/later$/);
    await readerPage.goto(commaRowHref);
    await expect(highlightedCommaRow).toBeVisible();
    await readerPage
      .getByRole("button", { name: "Close order items", exact: true })
      .click();
    await expect(readerPage).toHaveURL(/#\/later$/);
    await readerPage.reload();
    await expect(readerPage).toHaveURL(/#\/later$/);
    await readerPage
      .getByRole("button", { name: "History", exact: true })
      .click();
    const historyDialog = readerPage.getByRole("dialog", {
      name: "History",
      exact: true,
    });
    await expect(historyDialog).toBeVisible();
    const historyItem = historyDialog.getByRole("button", {
      name: "order items",
      exact: true,
    });
    await expect(historyItem.first()).toBeVisible();
    await historyItem.first().click();
    await expect(readerPage).toHaveURL(commaRowHref);
    await expect(highlightedCommaRow).toBeVisible();
    await saveShot(
      readerPage,
      evidenceDirs,
      "04-reader-after-history-reopen.png",
    );

    // Special chars (%, comma, spaces) row link opens and highlights.
    await readerPage.goto(specialRowHref);
    const highlightedSpecialRow = readerPage
      .locator('[data-slot="data-row"][data-highlighted="true"]')
      .filter({ hasText: "Percent And Space Row" });
    await expect(highlightedSpecialRow).toBeVisible();

    // Responsive check on 710 and 480 widths.
    for (const width of [710, 480]) {
      await readerPage.setViewportSize({ width, height: 820 });
      await expect(highlightedSpecialRow).toBeVisible();
      await saveShot(
        readerPage,
        evidenceDirs,
        `05-reader-special-row-${width}.png`,
      );
    }
    await readerPage.setViewportSize({ width: 1424, height: 860 });

    // 5. Out-of-100 row link finds row #120 without clobbering Reader's saved personal filter.
    const manyPrefsKey = JSON.stringify([
      "table-preferences",
      workspace.id,
      readerMember.id,
      workspace.id,
      "sales",
      "many_rows",
    ]);
    await readerPage.evaluate(
      ([key, value]) => window.localStorage.setItem(key, value),
      [
        manyPrefsKey,
        JSON.stringify({
          filters: [{ id: "saved-1", column: "id", operator: "=", value: "1" }],
          order: [],
          hidden: [],
        }),
      ],
    );
    await readerPage.goto(row120Href);
    const highlighted120 = readerPage
      .locator('[data-slot="data-row"][data-highlighted="true"]')
      .filter({ hasText: "Row #120" });
    await expect(highlighted120).toBeVisible();
    await saveShot(
      readerPage,
      evidenceDirs,
      "06-reader-out-of-100-row-120.png",
    );
    await readerPage.reload();
    await expect(highlighted120).toBeVisible();
    // Saved personal filter remains intact when opening the plain table.
    await readerPage.goto("/data/workspace/schemas/sales/tables/many_rows");
    await expect(
      readerPage.locator('[data-slot="data-cell"]', { hasText: "Row #001" }),
    ).toBeVisible();
    await expect(readerPage.locator('[data-slot="data-row"]')).toHaveCount(1);

    // 6. Existing DB-13 product reference path works cleanly.
    await readerPage.goto("/data/workspace/schemas/sales/tables/ref_items");
    await readerPage
      .getByRole("button", {
        name: "DB-13 visible reference target",
        exact: true,
      })
      .click();
    await expect(readerPage).toHaveURL(
      new URL(
        `/data/workspace/schemas/work_system/tables/threads?row=${openThread.id}`,
        workspaceURL,
      ).href,
    );
    await expect(
      readerPage
        .locator('[data-slot="data-row"][data-highlighted="true"]')
        .filter({ hasText: openThread.id }),
    ).toBeVisible();
    await readerPage.reload();
    await expect(
      readerPage
        .locator('[data-slot="data-row"][data-highlighted="true"]')
        .filter({ hasText: openThread.id }),
    ).toBeVisible();
    // Private thread reference cannot be opened by reader.
    await readerPage.goto(
      `/data/workspace/schemas/work_system/tables/threads?row=${privateThread.id}`,
    );
    await expect(
      readerPage.getByText(
        "This page doesn't exist or you don't have access.",
        { exact: true },
      ),
    ).toBeVisible();

    // 7. Invalid targets: UNIQUE-only, keyless, view, wrong arity, bad type -> Not found.
    for (const invalidPath of [
      "/data/workspace/schemas/sales/tables/only_unique?row=1",
      "/data/workspace/schemas/sales/tables/no_key?row=1",
      "/data/workspace/schemas/sales/tables/items_view?row=12,a%2Cb",
      "/data/workspace/schemas/sales/tables/order%20items?row=12",
      "/data/workspace/schemas/sales/tables/order%20items?row=not-an-int,a%2Cb",
    ]) {
      await readerPage.goto(invalidPath);
      await expect(
        readerPage.getByText(
          "This page doesn't exist or you don't have access.",
          { exact: true },
        ),
        `Expected Not found for ${invalidPath}`,
      ).toBeVisible();
    }

    // 8. Row deletion invalidates only the deleted row's link and removes it from History (while the other row in the same table stays in History).
    await sql`delete from sales."order items" where part = 12 and code = 'a,b'`;
    await readerPage.goto(commaRowHref);
    await expect(
      readerPage.getByText(
        "This page doesn't exist or you don't have access.",
        { exact: true },
      ),
    ).toBeVisible();
    await readerPage
      .getByRole("button", { name: "History", exact: true })
      .click();
    const orderItemsHistory = readerPage
      .getByRole("dialog", { name: "History", exact: true })
      .getByRole("button", { name: "order items", exact: true });
    await expect(orderItemsHistory).toHaveCount(1);
    await orderItemsHistory.click();
    await expect(readerPage).toHaveURL(specialRowHref);
    await expect(highlightedSpecialRow).toBeVisible();

    // 9. RDB access revocation hides an open row-link tab immediately and removes remaining entries from History.
    await sql`insert into work_system_internal.builtin_rdb_settings (workspace_id, private)
      values (${workspace.id}, true)
      on conflict (workspace_id) do update set private = true`;
    await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });
    await expect(
      readerPage.getByText(
        "This page doesn't exist or you don't have access.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      readerPage.getByText("Percent And Space Row", { exact: true }),
    ).toHaveCount(0);
    await readerPage
      .getByRole("button", { name: "History", exact: true })
      .click();
    await expect(
      readerPage
        .getByRole("dialog", { name: "History", exact: true })
        .getByRole("button", { name: "order items", exact: true }),
    ).toHaveCount(0);
    await readerPage.keyboard.press("Escape");
    await saveShot(readerPage, evidenceDirs, "07-reader-after-revocation.png");

    // Reads issued zero originalRowId rows.
    const finalWitnessCount = await witnessCount();
    expect(finalWitnessCount).toBe(0);
    (measurements.checks as Record<string, unknown>).originalRowWitnessCount =
      finalWitnessCount;
  } finally {
    for (const dir of evidenceDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "original-row-links-measurements.json"),
        `${JSON.stringify(measurements, null, 2)}\n`,
      );
    }
    await sql.end();
    await Promise.all([owner.close(), reader.close(), freshReader.close()]);
  }
});

playwrightTest(
  "08 DB-12/DQ-09 Issue branch row link (?row=&branch=): copy added Issue row, open as another member, reload/History, reversed query order, and Issue revocation",
  async ({ browser }, info) => {
    const evidenceDirs = [
      info.outputPath("evidence"),
      ...(process.env.TABLE_ROW_LINKS_EVIDENCE_DIR
        ? [process.env.TABLE_ROW_LINKS_EVIDENCE_DIR]
        : []),
    ];
    const measurements: Record<string, unknown> = {
      urls: {},
    };

    await withInsertFixture(
      async ({ a, b, origin, author, revokeReader, invoke, rdb, branch }) => {
        await author.insert("web_input", {
          label: "Issue Added Row, 100% ready",
          note: "From FLOW-001",
        });

        const aContext = await browser.newContext();
        const bContext = await browser.newContext();
        try {
          await Promise.all([
            grantClipboard(aContext, origin),
            grantClipboard(bContext, origin),
          ]);
          const aPage = await openSession(
            aContext,
            origin,
            a.state.headers,
            author.discovery,
          );
          await aPage.setViewportSize({ width: 1424, height: 860 });

          // Publish the Issue branch change as a Data PR so Member B can see it.
          await aPage.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
          await aPage
            .getByRole("button", { name: "Open issue", exact: true })
            .click();
          await aPage
            .getByRole("button", {
              name: "Open data PR composer",
              exact: true,
            })
            .click();
          await aPage
            .getByRole("textbox", { name: "Reply..." })
            .fill("Publish Issue branch row for row link verification");
          const uploaded = aPage.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              r.url().endsWith("/local.data.upload"),
          );
          await aPage
            .getByRole("button", { name: "Send", exact: true })
            .click();
          expect((await uploaded).ok()).toBe(true);

          // Author views public.web_input on FLOW-001 and copies link to the added row.
          await aPage.goto(
            `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001`,
          );
          const addedRow = aPage
            .locator('[data-slot="data-row"][data-branch-status="added"]')
            .filter({ hasText: "Issue Added Row, 100% ready" });
          await expect(addedRow).toBeVisible();
          await addedRow
            .locator('[data-column="label"]')
            .click({ button: "right" });
          await expect(
            aPage.getByRole("menuitem", {
              name: "Comment on row",
              exact: true,
            }),
          ).toHaveCount(0);
          const copyLinkItem = aPage.getByRole("menuitem", {
            name: "Copy link to row",
            exact: true,
          });
          await expect(copyLinkItem).toBeVisible();
          await copyLinkItem.click();

          const branchRowHref = await readClipboard(aPage);
          const branchRowUrl = new URL(branchRowHref);
          expect(branchRowUrl.pathname + branchRowUrl.search).toBe(
            "/data/workspace/schemas/public/tables/web_input?row=2&branch=FLOW-001",
          );
          (measurements.urls as Record<string, string>).issueBranchRow =
            branchRowUrl.pathname + branchRowUrl.search;

          // Member B (browser-only, no local runtime) opens the Issue row link in a fresh context.
          const cookie = b.state.headers.get("cookie");
          if (!cookie) throw new Error("Missing reader cookie");
          const at = cookie.indexOf("=");
          await bContext.addCookies([
            {
              url: origin,
              name: cookie.slice(0, at),
              value: cookie.slice(at + 1),
            },
          ]);
          const bPage = await bContext.newPage();
          await bPage.setViewportSize({ width: 1424, height: 860 });

          // Open with reversed query parameter order (?branch=...&row=...) to verify order independence.
          await bPage.goto(
            `${origin}/data/workspace/schemas/public/tables/web_input?branch=FLOW-001&row=2`,
          );
          const bAddedRow = bPage
            .locator(
              '[data-slot="data-row"][data-branch-status="added"][data-highlighted="true"]',
            )
            .filter({ hasText: "Issue Added Row, 100% ready" });
          await expect(bAddedRow).toBeVisible();
          await expect(
            bPage.getByRole("button", {
              name: "Open pull request",
              exact: true,
            }),
          ).toBeVisible();
          // Canonical URL is restored in the address bar.
          expect(
            new URL(bPage.url()).pathname + new URL(bPage.url()).search,
          ).toBe(
            "/data/workspace/schemas/public/tables/web_input?row=2&branch=FLOW-001",
          );
          await saveShot(
            bPage,
            evidenceDirs,
            "08-reader-issue-branch-row-highlight.png",
          );

          // Re-copying produces the exact same URL.
          await bAddedRow
            .locator('[data-column="label"]')
            .click({ button: "right" });
          await bPage
            .getByRole("menuitem", { name: "Copy link to row", exact: true })
            .click();
          expect(await readClipboard(bPage)).toBe(branchRowHref);

          // Reload preserves Issue branch and highlight.
          await bPage.reload();
          await expect(bAddedRow).toBeVisible();

          // Verify History: open from an existing workspace session so visits records it, close tab, reload (checkHistoryLocations), and reopen via History -> restores FLOW-001 row!
          await bPage.goto(`${origin}/#/later`);
          await expect(bPage).toHaveURL(/#\/later$/);
          await bPage.goto(branchRowHref);
          await expect(bAddedRow).toBeVisible();
          await bPage
            .getByRole("button", { name: "Close web_input", exact: true })
            .click();
          await expect(bPage).toHaveURL(/#\/later$/);
          await bPage.reload();
          await expect(bPage).toHaveURL(/#\/later$/);
          await bPage
            .getByRole("button", { name: "History", exact: true })
            .click();
          const bHistoryDialog = bPage.getByRole("dialog", {
            name: "History",
            exact: true,
          });
          await expect(bHistoryDialog).toBeVisible();
          const bHistoryItem = bHistoryDialog.getByRole("button", {
            name: "web_input",
            exact: true,
          });
          await expect(bHistoryItem.first()).toBeVisible();
          await bHistoryItem.first().click();
          await expect(bPage).toHaveURL(branchRowHref);
          await expect(bAddedRow).toBeVisible();

          // Original link without ?branch= does NOT find the Issue-only added row.
          await bPage.goto(
            `${origin}/data/workspace/schemas/public/tables/web_input?row=2`,
          );
          await expect(
            bPage.getByText(
              "This page doesn't exist or you don't have access.",
              { exact: true },
            ),
          ).toBeVisible();

          // Revoking Issue/project access denies ?row=2&branch=FLOW-001 and masks it in History.
          await revokeReader();
          await bPage.goto(branchRowHref);
          await expect(
            bPage.getByText(
              "This page doesn't exist or you don't have access.",
              { exact: true },
            ),
          ).toBeVisible();
          await bPage
            .getByRole("button", { name: "History", exact: true })
            .click();
          await expect(
            bPage
              .getByRole("dialog", { name: "History", exact: true })
              .getByRole("button", { name: "web_input", exact: true }),
          ).toHaveCount(0);
          await bPage.keyboard.press("Escape");
          await saveShot(
            bPage,
            evidenceDirs,
            "09-reader-issue-branch-revoked.png",
          );

          expect(branch).toBeTruthy();
          expect(rdb).toBeTruthy();
          expect(invoke).toBeTruthy();
        } finally {
          for (const dir of evidenceDirs) {
            await mkdir(dir, { recursive: true });
            await writeFile(
              join(dir, "branch-row-links-measurements.json"),
              `${JSON.stringify(measurements, null, 2)}\n`,
            );
          }
          await Promise.all([aContext.close(), bContext.close()]);
        }
      },
      { gitAccess: false },
    );
  },
);
