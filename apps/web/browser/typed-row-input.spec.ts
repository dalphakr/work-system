import { expect, type Page, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function posted(page: Page, name: string) {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/api/commands/${name}`),
  );
}

function cell(page: Page, id: string, column: string) {
  return page
    .locator('[data-slot="table-screen"] [data-slot="data-row"]')
    .filter({
      has: page
        .locator('[data-slot="data-cell"][data-column="id"]')
        .getByText(id, { exact: true }),
    })
    .locator(`[data-slot="data-cell"][data-column="${column}"]`);
}

async function chooseBranch(page: Page, database: string, branch: string) {
  await page.goto(database);
  const picker = page.locator('[data-slot="data-branch-selector"]').first();
  if (!(await picker.isVisible()))
    await page
      .getByRole("button", { name: "Structured Data", exact: true })
      .first()
      .click();
  await picker.getByRole("button").first().click();
  await page.getByPlaceholder("Search issues").fill(branch);
  await page.getByRole("option", { name: new RegExp(branch) }).click();
  await expect(picker.getByRole("button")).toContainText(branch);
}

const widths = [
  ["1424", 1424],
  ["1014", 1014],
  ["784", 784],
] as const;

test("08 DE-02 and DE-04 type-aware cell edits and Insert row on an Issue branch", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      rdb,
      branch,
      db,
      origin,
      author,
      invoke,
      prepareRowTracking,
    }) => {
      await db.$client.begin(async (tx) => {
        await tx`set local role ws_sql_writer`;
        await tx`create type public.mood as enum ('calm', 'busy')`;
        await tx`create table public.typed_rows (
          id bigint primary key,
          due date,
          at timestamptz default now(),
          payload jsonb,
          code varchar(8),
          mood public.mood,
          account_id bigint references public.web_input(id)
        )`;
        await tx`insert into public.web_input(label) select 'Account ' || lpad(n::text, 2, '0') from generate_series(2, 30) as n`;
        await tx`insert into public.web_input(label) values ('Long label that runs past the width of a reference row in the list')`;
        await tx`insert into public.typed_rows(id, due, payload, code, mood, account_id) values (1, '2026-12-01', '{"k":0}', 'FIRST', 'calm', 1)`;
      });
      // 08 DB-13: a column that points at a member of work_system.
      await db.$client.unsafe(
        `alter table public.typed_rows add column owner text references work_system_ref.members(id) on delete set null`,
      );
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      await prepareRowTracking("typed_rows");
      const described = await invoke(a, "table.describe", {
        rdb,
        schema: "public",
        table: "typed_rows",
      });
      expect(
        described.columns.find(
          (column: { name: string }) => column.name === "mood",
        )?.enum_values,
      ).toEqual(["calm", "busy"]);
      const members = await invoke(a, "table.rows", {
        rdb,
        schema: "work_system",
        table: "members",
        limit: 20,
      });
      const owner = members.rows
        .map((row: { values: Record<string, string | null> }) => row.values)
        .find((values: Record<string, string | null>) => values.name);
      expect(owner?.name).toBeTruthy();
      const context = await browser.newContext({
        viewport: { width: 1424, height: 900 },
      });
      try {
        const A = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const problems: string[] = [];
        A.on("pageerror", (error) => problems.push(error.message));
        const database = `${origin}/data/workspace`;
        await chooseBranch(A, database, "FLOW-001");
        await A.goto(
          `${database}/schemas/public/tables/typed_rows?branch=FLOW-001`,
        );
        await expect(cell(A, "1", "mood")).toHaveText("calm");

        // Cell edits: enum Select and foreign key Combobox with a server search.
        const editing = posted(A, "row.beginEdit");
        await cell(A, "1", "mood").dblclick();
        expect((await editing).ok()).toBe(true);
        await A.screenshot({ path: info.outputPath("cell-enum.png") });
        const updatingMood = posted(A, "row.update");
        await A.getByRole("option", { name: "busy", exact: true }).click();
        const moodUpdate = await updatingMood;
        expect(moodUpdate.ok(), await moodUpdate.text()).toBe(true);
        expect(moodUpdate.request().postDataJSON().values).toEqual({
          mood: "busy",
        });
        await expect(cell(A, "1", "mood")).toHaveText("busy");

        const editingAccount = posted(A, "row.beginEdit");
        await cell(A, "1", "account_id").dblclick();
        expect((await editingAccount).ok()).toBe(true);
        const search = A.getByPlaceholder("Search web_input");
        await expect(search).toBeVisible();
        await expect(
          A.getByRole("option", { name: /^1\s?Existing$/ }),
        ).toBeVisible();
        const searching = A.waitForResponse(
          (response) =>
            response.url().endsWith("/api/commands/table.rows") &&
            response.request().postDataJSON().table === "web_input" &&
            JSON.stringify(response.request().postDataJSON().filters).includes(
              '"column":"id","operator":"contains","value":"12"',
            ),
        );
        await search.fill("12");
        const searched = await searching;
        expect(searched.ok()).toBe(true);
        expect(searched.request().postDataJSON()).toMatchObject({
          branch,
          limit: 20,
          filters: [{ column: "id", operator: "contains", value: "12" }],
        });
        await expect(A.getByRole("option")).toHaveCount(1);
        await A.screenshot({
          path: info.outputPath("cell-reference-search.png"),
        });
        const updatingAccount = posted(A, "row.update");
        await A.getByRole("option", { name: /^12\s?Account 12$/ }).click();
        const accountUpdate = await updatingAccount;
        expect(accountUpdate.ok(), await accountUpdate.text()).toBe(true);
        expect(accountUpdate.request().postDataJSON().values).toEqual({
          account_id: "12",
        });
        await expect(cell(A, "1", "account_id")).toContainText("12");

        // The typed text also finds the label column, the table's first text column (08 DE-02).
        await cell(A, "1", "account_id").dblclick();
        const byLabel = A.waitForResponse(
          (response) =>
            response.url().endsWith("/api/commands/table.rows") &&
            JSON.stringify(response.request().postDataJSON().filters).includes(
              '"column":"label","operator":"contains","value":"Account 2"',
            ),
        );
        await A.getByPlaceholder("Search web_input").fill("Account 2");
        expect((await byLabel).ok()).toBe(true);
        await expect(A.getByRole("option")).toHaveCount(10);
        const accountByLabel = A.getByRole("option", {
          name: /^25\s?Account 25$/,
        });
        await expect(accountByLabel).toBeVisible();
        await A.screenshot({
          path: info.outputPath("cell-reference-label-search.png"),
        });
        const updatingByLabel = posted(A, "row.update");
        await accountByLabel.click();
        const labelUpdate = await updatingByLabel;
        expect(labelUpdate.ok(), await labelUpdate.text()).toBe(true);
        expect(labelUpdate.request().postDataJSON().values).toEqual({
          account_id: "25",
        });
        await expect(cell(A, "1", "account_id")).toHaveText("25");

        // The open list at a 784 window, opened after the resize so the popover is laid out at that width.
        await A.setViewportSize({ width: 784, height: 900 });
        await cell(A, "1", "account_id").dblclick();
        await A.getByPlaceholder("Search web_input").fill("Account 2");
        await expect(A.getByRole("option")).toHaveCount(10);
        await A.screenshot({
          path: info.outputPath("cell-reference-label-search-784.png"),
        });
        await A.getByPlaceholder("Search web_input").fill("Long label");
        await expect(A.getByRole("option")).toHaveCount(1);
        await A.screenshot({
          path: info.outputPath("cell-reference-long-label-784.png"),
        });
        await A.keyboard.press("Escape");
        await expect(A.getByRole("listbox")).toHaveCount(0);
        await A.setViewportSize({ width: 1424, height: 900 });

        // A work_system reference shows the member chip and is found by name (DB-13).
        const ownerName = String(owner.name);
        await A.setViewportSize({ width: 784, height: 900 });
        const editingOwner = posted(A, "row.beginEdit");
        await cell(A, "1", "owner").dblclick();
        expect((await editingOwner).ok()).toBe(true);
        const byName = A.waitForResponse(
          (response) =>
            response.url().endsWith("/api/commands/table.rows") &&
            response.request().postDataJSON().table === "members" &&
            JSON.stringify(response.request().postDataJSON().filters).includes(
              '"column":"name"',
            ),
        );
        await A.getByPlaceholder("Search members").fill(ownerName.slice(0, 3));
        const named = await byName;
        expect(named.ok(), await named.text()).toBe(true);
        const ownerOption = A.getByRole("option", {
          name: new RegExp(ownerName),
        });
        await expect(ownerOption).toBeVisible();
        await expect(A.getByRole("option", { name: owner.id })).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("cell-member-search-784.png"),
          animations: "disabled",
        });
        const updatingOwner = posted(A, "row.update");
        await ownerOption.click();
        const ownerUpdate = await updatingOwner;
        expect(ownerUpdate.ok(), await ownerUpdate.text()).toBe(true);
        expect(ownerUpdate.request().postDataJSON().values).toEqual({
          owner: owner.id,
        });
        await expect(cell(A, "1", "owner")).toContainText(ownerName);
        await A.setViewportSize({ width: 1424, height: 900 });

        // Insert row: date, timestamptz, jsonb, varchar(n), enum and foreign key fields.
        await A.getByRole("button", { name: "Insert row", exact: true })
          .first()
          .click();
        const form = A.getByRole("dialog");
        await expect(
          form.getByRole("heading", { name: "Insert row into typed_rows" }),
        ).toBeVisible();
        await form.getByLabel(/^id /).fill("2");
        await form.getByLabel(/^due /).fill("2026-12-05");
        await expect(
          form.getByText(
            "Without a UTC offset, the database's time zone is used.",
          ),
        ).toBeVisible();
        await form.getByLabel(/^payload /).fill('{"k":');
        await expect(form.getByText("Enter valid JSON.")).toBeVisible();
        await expect(
          form.getByRole("button", { name: "Insert", exact: true }),
        ).toBeDisabled();
        await form.getByLabel(/^payload /).fill('{"k":1}');
        await form.getByLabel(/^code /).fill("ABCDEFGHIJ");
        await expect(form.getByLabel(/^code /)).toHaveValue("ABCDEFGH");
        await form.getByLabel(/^mood /).click();
        await A.getByRole("option", { name: "busy", exact: true }).click();
        // A long label is cut off in the picked field at a 784 window.
        await A.setViewportSize({ width: 784, height: 900 });
        await form.getByLabel(/^account_id /).click();
        await A.getByPlaceholder("Search web_input").fill("Long label");
        await A.getByRole("option", { name: /Long label/ }).click();
        await expect(form.getByLabel(/^account_id /)).toContainText(
          "Long label",
        );
        await expect(A.getByRole("listbox")).toHaveCount(0);
        await A.screenshot({
          path: info.outputPath("insert-long-label-784.png"),
          animations: "disabled",
        });
        await A.setViewportSize({ width: 1424, height: 900 });
        await form.getByLabel(/^account_id /).click();
        await A.getByPlaceholder("Search web_input").fill("Account 07");
        await A.getByRole("option", { name: /^7\s?Account 07$/ }).click();
        await expect(form.getByLabel(/^account_id /)).toHaveText(
          /^7\s?Account 07$/,
        );
        await expect(A.getByRole("listbox")).toHaveCount(0);
        for (const [name, width] of widths) {
          await A.setViewportSize({ width, height: 900 });
          await A.screenshot({
            path: info.outputPath(`insert-dialog-${name}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        // A refused insert stays in the Dialog with the values (P-257).
        await A.route(
          "**/api/commands/row.insert",
          (route) =>
            route.fulfill({
              status: 409,
              contentType: "application/json",
              body: JSON.stringify({
                error: {
                  code: "conflict",
                  message: 'The new row breaks the check "typed_rows_code".',
                },
              }),
            }),
          { times: 1 },
        );
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        const refusal = form.getByText(
          'Couldn\'t insert the row. The new row breaks the check "typed_rows_code".',
        );
        await expect(refusal).toBeVisible();
        await expect(form.getByLabel(/^code /)).toHaveValue("ABCDEFGH");
        for (const [name, width] of widths) {
          await A.setViewportSize({ width, height: 900 });
          await refusal.scrollIntoViewIfNeeded();
          await A.screenshot({
            path: info.outputPath(`insert-failed-${name}.png`),
          });
        }
        await A.setViewportSize({ width: 1424, height: 900 });

        const inserting = posted(A, "row.insert");
        const recording = posted(A, "local.data.record");
        await form.getByRole("button", { name: "Insert", exact: true }).click();
        const inserted = await inserting;
        expect(inserted.status(), await inserted.text()).toBe(200);
        expect(inserted.request().postDataJSON().values).toEqual({
          id: "2",
          due: "2026-12-05",
          payload: '{"k":1}',
          code: "ABCDEFGH",
          mood: "busy",
          account_id: "7",
          // The empty nullable foreign key is sent as null.
          owner: null,
        });
        expect((await recording).ok()).toBe(true);
        await expect(form).toBeHidden();
        await expect(cell(A, "2", "code")).toHaveText("ABCDEFGH");
        await A.screenshot({ path: info.outputPath("after-insert.png") });

        // The recorded values reach the pull request.
        const { requestId } = await author.uploadNewPull("Typed rows");
        expect(requestId).toBeTruthy();
        expect((await author.list()).changes).toEqual([]);
        const published = await invoke(a, "table.rows", {
          rdb,
          branch,
          schema: "public",
          table: "typed_rows",
          local_changes: [],
        });
        const byId = new Map(
          published.rows.map((row: { values: Record<string, unknown> }) => [
            row.values.id,
            row.values,
          ]),
        );
        expect(byId.get("1")).toMatchObject({ mood: "busy", account_id: "25" });
        expect(byId.get("2")).toMatchObject({
          due: "2026-12-05",
          code: "ABCDEFGH",
          mood: "busy",
          account_id: "7",
        });
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    },
    { readerIsMember: true },
  );
});
