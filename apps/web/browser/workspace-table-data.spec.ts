import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase, installRowReadGuard } from "./rdb-fixture";

test("read original rows a page at a time and clear prior counts on a scope change", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({ baseURL: workspaceURL });
  const reader = await browser.newContext({ baseURL: workspaceURL });
  const db = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(owner.request, reader.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    await db`create table public.browse_rows(id integer primary key,note text)`;
    await db`insert into public.browse_rows select n, case when n=1 then NULL when n=2 then 'NULL' else 'item-'||n end from generate_series(1,125) n`;
    const channels = await invoke(
      owner.request,
      conversationCommands.listChannels,
      { joinedOnly: true, archived: false },
    );
    const channel = channels.find((row) => row.name === "general");
    if (!channel) throw new Error("Missing general channel");
    const makePost = (body: string, visibility: "public" | "private") =>
      invoke(owner.request, conversationCommands.createThread, {
        body,
        channelId: channel.id,
        visibility,
      });
    const open = await makePost("Readable row target", "public");
    const secret = await makePost("Owner-only target label", "private");
    const removed = await makePost("Deleted target label", "public");
    await invoke(owner.request, conversationCommands.createThread, {
      body: "Keep deletion marker",
      parentThreadId: removed.id,
    });
    await invoke(owner.request, conversationCommands.deleteThread, {
      threadId: removed.id,
    });
    await db`alter table public.browse_rows add column source text references work_system_ref.threads(id) on delete set null`;
    await db`update public.browse_rows set source=case id when 25 then ${open.id} when 2 then ${secret.id} when 3 then ${removed.id} end where id in(2,3,25)`;
    await invoke(owner.request, rdbCommands.refreshStructure, {
      rdbId: workspace.id,
    });
    await invoke(reader.request, rdbCommands.join, { rdbId: workspace.id });
    const [a, b] = await Promise.all([owner.newPage(), reader.newPage()]);
    const witness = () =>
      db`select count(*)::int as n from work_system_internal.original_row_witness`;
    await installRowReadGuard(db);
    const initialWitness = await witness();
    for (const page of [a, b]) {
      await page.goto("/data/workspace/schemas/public/tables/browse_rows");
      await expect(page.getByText("125 rows", { exact: true })).toBeVisible();
      await expect(page.locator('[data-slot="data-row"]')).toHaveCount(100);
    }
    const rows = b.locator('[data-slot="data-row"]');
    const note = (index: number) =>
      rows.nth(index).locator('[data-column="note"]');
    await expect(note(0).getByText("NULL", { exact: true })).toHaveClass(
      /text-muted-foreground/,
    );
    await expect(note(1).getByText("NULL", { exact: true })).not.toHaveClass(
      /text-muted-foreground/,
    );
    const sourceCell = (index: number) =>
      rows.nth(index).locator('[data-column="source"]');
    await expect(sourceCell(1)).toHaveText("Restricted");
    await expect(sourceCell(2)).toHaveText("Deleted");
    await expect(sourceCell(1).getByRole("button")).toHaveCount(0);
    await expect(sourceCell(2).getByRole("button")).toHaveCount(0);
    await expect(
      a.getByRole("button", { name: "Owner-only target label" }),
    ).toBeVisible();
    const more = b.waitForResponse(
      (res) =>
        res.url().endsWith("/api/commands/table.rows") &&
        !!res.request().postDataJSON().cursor,
    );
    await rows.last().scrollIntoViewIfNeeded();
    expect((await more).status()).toBe(200);
    await expect(rows).toHaveCount(125);
    const sortHeader = b
      .getByRole("columnheader")
      .filter({ has: b.getByText("id", { exact: true }) });
    const sort = sortHeader.getByRole("button");
    await sort.click();
    await expect(sortHeader).toHaveAttribute("aria-sort", "ascending");
    await sort.click();
    await expect(rows.first().locator('[data-column="id"]')).toHaveText("125");
    await b.getByRole("button", { name: "Filter", exact: true }).click();
    let release = () => {};
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await b.route(
      "**/api/commands/table.rows",
      async (route) => {
        await wait;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await b.getByRole("button", { name: "Add filter" }).click();
      await expect(b.getByText("125 rows", { exact: true })).toHaveCount(0);
    } finally {
      release();
    }
    await b.getByRole("textbox", { name: "Value" }).fill("25");
    await expect(b.getByText("1 row", { exact: true })).toBeVisible();
    await b.keyboard.press("Escape");
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('[data-column="id"]')).toHaveText("25");
    await b.reload();
    await expect(b.getByText("1 row", { exact: true })).toBeVisible();
    await expect(a.getByText("125 rows", { exact: true })).toBeVisible();
    for (const width of [1424, 710, 480]) {
      await b.setViewportSize({ width, height: 820 });
      await b.screenshot({ path: info.outputPath(`data-${width}.png`) });
    }
    await b
      .getByRole("button", { name: "Readable row target", exact: true })
      .click();
    await expect(b).toHaveURL(
      new URL(
        "/data/workspace/schemas/work_system/tables/threads?row=" + open.id,
        workspaceURL,
      ).href,
    );
    const target = b
      .locator('[data-slot="table-screen"]')
      .filter({ has: b.getByText(open.id, { exact: true }) });
    await expect(
      target.locator('[data-column="id"]').filter({ hasText: open.id }),
    ).toHaveClass(/bg-muted/);
    await db`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${workspace.id},true) on conflict(workspace_id) do update set private=true`;
    await invoke(reader.request, rdbCommands.leave, { rdbId: workspace.id });
    await expect(
      b.getByText("Readable row target", { exact: true }),
    ).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    await expect(b.getByText("1 row", { exact: true })).toHaveCount(0);
    await expect(a.getByText("125 rows", { exact: true })).toBeVisible();
    expect(await witness()).toEqual(initialWitness);
  } finally {
    await Promise.all([owner.close(), reader.close(), db.end()]);
  }
});
