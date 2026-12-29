import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { pullCommands } from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { insertRow } from "@work-system/protocol/row-edits";
import { createTable } from "@work-system/protocol/table-create";
import { test } from "../../mobile/e2e/samples";
import type { Change } from "../../web/src/features/structured-data/device-edits";
import { connect, tablet } from "./host";

const client = process.env.PAD_TEST_CLIENT;

const requestId = () => {
  const time = Date.now().toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15);
};

async function commandAsset() {
  const asset = (
    await readdir(
      client
        ? join(client, "assets")
        : new URL("../dist/assets/", import.meta.url),
    )
  ).find((name) => /^dispatch-.*\.js$/.test(name));
  if (!asset) throw Error("Missing iPad command bundle");
  return asset;
}

async function capture(page: Page, name: string) {
  const output = process.env.PAD_TEST_OUTPUT;
  if (output)
    await page.screenshot({
      path: join(output, name + ".png"),
      animations: "disabled",
    });
}

test.skip(
  !process.env.PAD_TEST_HOST,
  "The Swift tablet transport is required.",
);

test("touch insert, keyboard correction, scoped local diff and discard leave the original untouched", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  try {
    // The imported sales.orders fixture lacks row tracking. Create a keyed
    // table with the same service used by the schema editor.
    const rdb = scenario.database;
    const definition = createTable.output.parse(
      await scenario.owner(createTable.name, {
        rdb,
        schema: "sales",
        table: "review_orders",
        branch: "original",
        local_changes: [],
        columns: [
          { name: "id", type: "integer", nullable: false, primaryKey: true },
          { name: "customer", type: "text", nullable: false },
          { name: "total", type: "numeric(10,2)" },
          { name: "notes", type: "text" },
        ],
      }),
    );
    // Keep the definition local. Applied tables wait for the server's
    // background row tracker, which is disabled by this isolated fixture.
    await connect(page, scenario);
    const asset = await commandAsset();
    const scope = {
      expectedWorkspaceId: rdb,
      expectedMemberId: scenario.memberId,
      rdb,
      branch: "original",
    };
    await page.evaluate(
      async ({ asset, scope, changes, id }) => {
        const api = await import(`/assets/${asset}`);
        const { hash } = await api.tabletCommand(
          "local.data.getChanges",
          scope,
        );
        await api.tabletCommand("local.data.record", {
          ...scope,
          changes,
          baseHash: hash,
          requestId: id,
        });
      },
      { asset, scope, changes: definition.changes, id: requestId() },
    );

    const address = encodeURIComponent(
      JSON.stringify(["workspace", "sales", "review_orders"]),
    );
    await page.goto(host.origin + "/#/database-table/" + address);
    const table = page.locator('[data-slot="table-screen"]:visible').last();
    const add = table.getByRole("button", { name: "Insert row", exact: true });
    await expect(add).toBeVisible({ timeout: 15000 });
    const form = page.getByRole("dialog", {
      name: "Insert row into review_orders",
    });
    const insert = form.getByRole("button", { name: "Insert", exact: true });
    await expect(table.getByText("No rows", { exact: true })).toBeVisible();
    // Use the editor to put the last row below the reduced keyboard viewport.
    const customers = [
      "Mina Kim",
      "Anna Park",
      "Dom Lee",
      "Olivia King",
      "Sofia Lin",
      "Luca Chen",
      "June Han",
      "Tim Park",
      "Maya Cho",
    ];
    for (const [index, customer] of customers.entries()) {
      await add.tap();
      await form.locator("#insert-row-id").fill(String(2992 + index));
      await form.locator("#insert-row-customer").fill(customer);
      await form
        .locator("#insert-row-total")
        .fill((50 + index * 23.75).toFixed(2));
      await form
        .locator("#insert-row-notes")
        .fill(index % 2 ? "Delivery" : "Pickup");
      await insert.tap();
      await expect(form).toBeHidden();
      await expect(table.locator('[data-slot="data-row"]')).toHaveCount(
        index + 1,
      );
    }
    await page.setViewportSize({ width: 480, height: 478 });
    await add.tap();
    await insert.tap();
    const id = form.locator("#insert-row-id");
    await expect(id).toBeFocused();
    await expect(form.getByRole("alert")).toContainText(
      "Complete id, customer.",
    );
    await id.fill("3001");
    await form.locator("#insert-row-customer").fill("Review case");
    await form.locator("#insert-row-total").fill("123.45");
    await form.locator("#insert-row-notes").fill("보관");
    await expect(insert).toBeInViewport();
    await insert.tap();
    await expect(form).not.toBeVisible({ timeout: 8000 });
    const row = table
      .locator('[data-slot="data-row"]')
      .filter({ hasText: "Review case" });
    const cell = row.locator('[data-column="id"]');
    await expect(cell).toHaveText("3001", { timeout: 10000 });
    await page.setViewportSize({ width: 1194, height: 790 });
    await expect(cell).toBeInViewport();
    await expect(add).toHaveCSS("height", "44px");
    await capture(page, "table-grid");
    await page.setViewportSize({ width: 710, height: 834 });
    await cell.tap();
    const edit = table.getByRole("button", { name: "Edit", exact: true });
    await table.getByRole("button", { name: "Cell actions" }).tap();
    await expect(
      page.getByRole("menuitem", { name: "Copy cell" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await edit.tap();
    const input = cell.getByRole("textbox");
    await input.fill("123.5");
    await page.setViewportSize({ width: 480, height: 440 });
    await table.getByRole("button", { name: "Save", exact: true }).tap();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(
      table.getByRole("alert").filter({ hasText: "whole number" }),
    ).toHaveText("id · Row 3001 · Enter a whole number.");
    await expect
      .poll(async () =>
        input.evaluate((el) => {
          const box = el.getBoundingClientRect(),
            area = el.closest('[data-slot="data-grid"]');
          return (
            !!area &&
            box.bottom <= area.getBoundingClientRect().bottom &&
            box.top >=
              (area.querySelector("th")?.getBoundingClientRect().bottom ??
                Infinity)
          );
        }),
      )
      .toBe(true);
    await page.emulateMedia({ colorScheme: "dark" });
    // The tablet follows the system appearance. A media change alone is
    // insufficient evidence if the application has not switched tokens yet.
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(page.locator("html")).toHaveCSS("--background", "#0a0a0a");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await capture(page, "lower-cell-error-dark");

    await input.fill("3002");
    await input.press("Enter");
    await expect(cell).toHaveText("3002", { timeout: 8000 });
    await page.setViewportSize({ width: 710, height: 790 });
    await cell.tap();
    await page.keyboard.press("Enter");
    await input.fill("3900");
    await input.press("Escape");
    await expect(cell).toHaveText("3002");
    await table.getByRole("tab", { name: "Structure" }).tap();
    await expect(table.locator('[data-slot="table-structure"]')).toContainText(
      "Primary key",
    );
    await expect(table.getByRole("button", { name: "Add column" })).toHaveCount(
      0,
    );
    await table.getByRole("button", { name: "Review changes" }).tap();
    const diff = page.locator('[data-slot="data-diff"]:visible').last();
    await expect(diff).toContainText("3002");
    await diff.getByRole("tab", { name: "Modified" }).tap();
    await expect(diff).toHaveText(/No rows/);
    await diff.getByRole("tab", { name: "Added" }).tap();
    const undo = diff
      .locator("tr")
      .filter({ hasText: "3002" })
      .getByRole("button", { name: "Discard", exact: true });
    await undo.scrollIntoViewIfNeeded();
    expect((await undo.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await undo.tap({ position: { x: 18, y: 5 } });
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("sales.review_orders · id = 3002");
    await expect(confirm).toContainText("removes only this locally added row");
    await expect(confirm).not.toContainText("restores");
    await capture(page, "discard-row");
    await confirm.getByRole("button", { name: "Cancel" }).tap();
    await expect(diff).toContainText("3002");
    await undo.tap();
    await confirm.getByRole("button", { name: "Discard", exact: true }).tap();
    // Check the rendered result and the saved journal after the discard.
    await expect(confirm).toBeHidden();
    await expect(diff).toBeVisible();
    await expect(diff).not.toContainText("3002");
    await expect
      .poll(() =>
        page.evaluate(
          async ({ asset, scope }) => {
            const api = await import(`/assets/${asset}`);
            const { changes } = await api.tabletCommand(
              "local.data.getChanges",
              scope,
            );
            return changes.map((c: { op: string }) => c.op);
          },
          { asset, scope },
        ),
      )
      .toEqual(["structure", ...customers.map(() => "insert")]);
    const catalog = tableCommands.list.output.parse(
      await scenario.owner("table.list", { rdb, schema: "sales" }),
    );
    expect(catalog.tables.some((t) => t.name === "review_orders")).toBe(false);
    const changes = page
      .locator('[data-slot="local-changes-screen"]:visible')
      .last();
    await changes
      .getByRole("button", { name: "More", exact: true })
      .first()
      .tap();
    await page.getByRole("menuitem", { name: "Discard all…" }).tap();
    await expect(confirm).toContainText("10 local changes");
    await expect(confirm).toContainText("Warehouse · sales.review_orders");
    await expect(confirm).toContainText("1 table definition");
    await expect(confirm).toContainText("9 added rows");
    await expect(confirm).not.toContainText("selected");
    await expect(
      confirm.getByRole("button", { name: "Discard all", exact: true }),
    ).toBeVisible();
    await capture(page, "discard-all");
    await confirm.getByRole("button", { name: "Cancel" }).tap();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await diff.getByRole("button", { name: "More", exact: true }).tap();
    await page
      .getByRole("menuitem", { name: /Discard changes to this table/ })
      .tap();
    await expect(confirm).toContainText(
      "Discard all changes to review_orders?",
    );
    await expect(confirm).toContainText("10 local changes");
    await capture(page, "discard-table");
    await confirm.getByRole("button", { name: "Cancel" }).tap();
    // The desktop allows structure changes on existing tables only.
    await page.goto(
      host.origin +
        "/#/database-table/" +
        encodeURIComponent(JSON.stringify(["workspace", "sales", "orders"])),
    );
    await table.getByRole("tab", { name: "Structure" }).tap();
    await expect(
      table.getByRole("button", { name: "Add column" }),
    ).toBeVisible();
    const columns = table
      .locator('[data-slot="table-structure"] [data-slot="table-container"]')
      .first();
    await columns.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
    });
    const description = columns.getByRole("columnheader", {
      name: "Description",
    });
    await expect(description).toBeInViewport({ ratio: 0.99 });
    await capture(page, "structure-description");
    await table.getByRole("button", { name: "Add column" }).tap();
    await page.setViewportSize({ width: 480, height: 442 });
    const column = page.locator('[data-slot="column-dialog"]');
    await column.locator("#column-name").fill("pick_up");
    await expect(
      column.locator('[data-slot="dialog-footer"]'),
    ).toBeInViewport();
    await column.getByRole("button", { name: "Cancel" }).tap();
    await page.setViewportSize({ width: 1194, height: 790 });
    await page.goto(
      host.origin +
        "/#/database-sql-editor/" +
        encodeURIComponent(JSON.stringify(["workspace"])),
    );
    const sql = page
      .locator('[data-slot="sql-code-input"]:visible textarea')
      .last();
    await sql.fill(
      "SELECT id, customer, total\nFROM sales.orders\nORDER BY id LIMIT 5;",
    );
    await sql.press("Meta+Enter");
    await expect(
      page.locator('[data-slot="sql-result"]:visible').last(),
    ).toContainText("Anna Park");
    await capture(page, "sql-result");
  } catch (error) {
    if (!page.isClosed())
      console.log(
        (
          (await page
            .locator("body")
            .textContent()
            .catch(() => "")) ?? ""
        ).slice(-740),
      );
    throw error;
  } finally {
    await host.close();
  }
});

test("issue form retains changes through a short offline window and saves only on confirmation", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  page.setDefaultTimeout(8000);
  try {
    await connect(page, scenario);
    await page.goto(host.origin + "/#/thread/" + scenario.threadId);
    const edit = page
      .getByRole("button", { name: "Edit issue", exact: true })
      .first();
    await expect(edit).toBeVisible({ timeout: 12000 });
    await edit.tap();
    const dialog = page.getByRole("dialog", { name: /Edit / });
    const title = dialog.getByLabel("Title", { exact: true });
    await title.fill("Dashboard review for Seoul");
    for (const field of ["Status", "Priority", "Assignee"])
      await expect(dialog.getByLabel(field)).toHaveCSS("height", "44px");
    await expect(dialog.locator("select + svg")).toHaveCount(3);
    await capture(page, "issue-form");
    await page.setViewportSize({ width: 480, height: 440 });
    await dialog.getByLabel("Priority").selectOption("medium");
    const date = dialog.getByLabel("Due date");
    await date.fill("2027-03-21");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeInViewport();
    await page.context().setOffline(true);
    await expect(save).toBeDisabled();
    await expect(date).toBeFocused();
    await expect(date).toBeInViewport({ ratio: 0.99 });
    await expect(date).toHaveValue("2027-03-21");
    await expect(save).toBeInViewport({ ratio: 0.99 });
    await capture(page, "issue-short-offline");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(date).toBeFocused();
    await expect(date).toBeInViewport({ ratio: 0.99 });
    await capture(page, "issue-short-offline-dark");
    await page.context().setOffline(false);
    await expect(save).toBeEnabled();
    await expect(title).toHaveValue("Dashboard review for Seoul");
    await expect(date).toHaveValue("2027-03-21");
    await expect(date).toBeInViewport({ ratio: 0.99 });
    await capture(page, "issue-short-reconnected-dark");
    const getIssue = () =>
      scenario.owner("projects.issue.get", { threadId: scenario.threadId });
    expect(await getIssue()).toMatchObject({
      priority: "high",
      status: "todo",
    });
    await save.tap();
    await expect(dialog).not.toBeVisible();
    await expect.poll(getIssue).toMatchObject({
      title: "Dashboard review for Seoul",
      priority: "medium",
      status: "todo",
      dueDate: "2027-03-21",
    });
    await page.setViewportSize({ width: 710, height: 834 });
    await expect(edit).toBeVisible();
  } finally {
    await host.close();
  }
});

test("a reviewer requests a change, then comments without replacing the verdict", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  page.setDefaultTimeout(8000);
  try {
    page.on("requestfailed", (r) => {
      if (r.url().endsWith("/pullRequest.getDataChanges"))
        console.log("Read failed", r.failure()?.errorText);
    });
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      if (response.status() >= 400 || path.includes("history"))
        console.log(path, response.status());
    });
    page.on("pageerror", (error) =>
      console.log("Review page error", error.message),
    );
    const { owner, threadId } = scenario;
    await scenario.linkOnEdit("data", "open");
    await owner("projects.issue.update", { threadId, priority: "medium" });
    const { dataPull } = pullCommands.list.output.parse(
      await owner(pullCommands.list.name, {
        issueId: threadId,
        includeDataPull: true,
      }),
    );
    if (!dataPull) throw Error("A data pull request was expected");
    const read = async () =>
      dataPullCommands.get.output.parse(
        await owner(dataPullCommands.get.name, {
          pullRequestId: dataPull.threadId,
          includeReviewState: true,
        }),
      ).reviewState;
    await connect(page, scenario);
    await page.goto(host.origin + "/#/pull-request/" + dataPull.threadId);
    const review = page
      .getByRole("button", { name: "Review", exact: true })
      .first();
    await expect(review).toBeVisible({ timeout: 15000 });
    const target = page
      .locator('[data-device-pull] [data-slot="data-target"]:visible')
      .filter({ hasText: "orders" })
      .first();
    await target.tap();
    const submitted = page
      .locator('[data-device-pull] [data-slot="data-diff"]:visible')
      .last();
    await expect(submitted).toContainText("orders");
    await expect(submitted).toContainText("Proposed order");
    await expect(submitted).toContainText("9009");
    await expect(submitted).toContainText("500");
    await submitted.scrollIntoViewIfNeeded();
    await capture(page, "data-pr-submitted");
    await review.tap();
    await page.setViewportSize({ width: 480, height: 440 });
    const dialog = page.getByRole("dialog", { name: "Review pull request" });
    const submit = dialog.getByRole("button", { name: "Submit review" });
    await expect(dialog.getByRole("combobox")).toHaveCSS("height", "44px");
    await expect(dialog.locator("select + svg")).toBeVisible();
    await dialog.getByRole("combobox").selectOption("request_changes");
    await expect(submit).toBeDisabled();
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Check the amount for the proposed order.");
    await expect(submit).toBeInViewport();
    await capture(page, "review-short");
    await submit.tap();
    await expect(dialog).toBeHidden();
    await expect.poll(read).toMatchObject({ changesRequested: true });
    const retry = page
      .getByRole("alert")
      .filter({ hasText: /Couldn't (verify access|load data changes)/ })
      .getByRole("button", { name: "Try again" });
    await expect(review.or(retry).first()).toBeVisible({ timeout: 12000 });
    if (await retry.isVisible()) {
      console.log(
        "Retry after recording the verdict",
        await retry.locator("xpath=ancestor::*[@role='alert']").textContent(),
      );
      await capture(page, "review-read-error");
      await retry.tap();
    }
    await review.tap();
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Please include the regional owner.");
    await submit.tap();
    await expect(dialog).toBeHidden();
    expect(await read()).toMatchObject({ changesRequested: true });
    await page.setViewportSize({ width: 834, height: 1050 });
    await expect(
      page
        .locator('[data-slot="reviewers"] [title*="Changes requested"]')
        .first(),
    ).toBeVisible();
    await capture(page, "review-changes-requested");
  } finally {
    await host.close();
  }
});

test("a submitted two-database pull recovers a lost commit reply without reapplying either target", async ({
  page,
  scenario,
}) => {
  const { openExternalRdbFixture } = await import(
    "../../server/test/external-rdb.fixture.mjs"
  );
  const { interruptInsertCommit } = await import(
    "../../../tests/e2e/external-commit-reply.fixture.mjs"
  );
  const {
    owner,
    guest,
    threadId: branch,
    database: workspace,
    memberId,
    peerId,
  } = scenario;
  const host = await tablet(page, undefined, client);
  const asset = await commandAsset();
  const warehouse = await openExternalRdbFixture();
  const relay = await interruptInsertCommit(warehouse.writer.port);
  page.setDefaultTimeout(12000);
  const identity = {
    expectedWorkspaceId: workspace,
    expectedMemberId: memberId,
  };
  const local = <T>(name: string, input: object) =>
    page.evaluate(
      async ({ asset, name, input }) => {
        const { tabletCommand } = await import(`/assets/${asset}`);
        return tabletCommand(name, input);
      },
      { asset, name, input: { ...identity, branch, ...input } },
    ) as Promise<T>;
  const read = (rdb: string) =>
    local<{ changes: Change[]; hash: string }>("local.data.getChanges", {
      rdb,
    });
  const record = async (rdb: string, baseHash: string, changes: unknown) => {
    await local("local.data.record", {
      rdb,
      baseHash,
      changes,
      requestId: requestId(),
    });
    return read(rdb);
  };
  const issue = () => owner("projects.issue.get", { threadId: branch });
  const mergePosts: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/" + dataPullCommands.merge.name))
      mergePosts.push(request.postDataJSON());
  });
  page.on("pageerror", (error) =>
    console.log("App error", error.message.slice(0, 160)),
  );
  try {
    await owner("rdb.addMembers", { rdbId: workspace, memberIds: [peerId] });
    const { rdbId: external } = await owner("rdb.connect", {
      name: "fulfillment",
      display_name: "Fulfillment",
      connection: { ...warehouse.writer, port: relay.port },
      visibility: "public",
      included_schemas: ["sales"],
    });
    await guest("rdb.join", { rdbId: external });
    const { identifier } = await issue();
    await connect(page, scenario);

    // Use the signed-in tablet's journal and the normal calculator commands.
    const table = "campaign_totals";
    const address = { rdb: workspace, schema: "sales", table, branch };
    const empty = await read(workspace);
    const definition = createTable.output.parse(
      await owner(createTable.name, {
        ...address,
        local_changes: empty.changes,
        columns: [
          { name: "id", type: "integer", primaryKey: true, nullable: false },
          { name: "channel", type: "text", nullable: false },
          { name: "budget", type: "integer" },
        ],
      }),
    );
    const created = await record(workspace, empty.hash, definition.changes);
    const first = created.changes[0];
    if (!first) throw Error("No table definition was recorded.");
    const allocation = insertRow.output.parse(
      await owner(insertRow.name, {
        ...address,
        local_changes: created.changes,
        createdTable: {
          id: first.id,
          targetId: first.targetId,
          version: first.version,
        },
        values: { id: "42", channel: "Paid search", budget: "1750" },
      }),
    );
    const campaign = await record(workspace, created.hash, allocation.changes);
    for (const [id, label] of [
      ["4", "June launch"],
      ["5", "Later shipment"],
    ] as const) {
      const current = await read(external);
      const insert = insertRow.output.parse(
        await owner(insertRow.name, {
          rdb: external,
          branch,
          schema: "sales",
          table: "orders",
          local_changes: current.changes,
          values: { id, label },
        }),
      );
      await record(external, current.hash, insert.changes);
    }
    console.log("Prepared both authorized issue journals", identifier);
    await page.setViewportSize({ width: 834, height: 1080 });
    await page.goto(
      host.origin +
        "/#/database-local-changes/" +
        encodeURIComponent(JSON.stringify(["fulfillment", identifier])),
    );
    const diff = page.locator('[data-slot="data-diff"]:visible').last();
    await expect(diff).toContainText("June launch", { timeout: 15000 });
    await expect(diff).toContainText("Later shipment");
    await capture(page, "orders-local");
    await diff
      .locator("tr")
      .filter({ hasText: "Later shipment" })
      .getByRole("button", { name: "Discard", exact: true })
      .tap();
    const discard = page.getByRole("alertdialog");
    await expect(discard).toContainText("sales.orders");
    await discard.getByRole("button", { name: "Discard", exact: true }).tap();
    await expect(discard).toBeHidden();
    await expect(diff).toContainText("June launch");
    await expect(diff).not.toContainText("Later shipment");
    await capture(page, "orders-local-kept");
    const orders = await read(external);
    expect(orders.changes).toHaveLength(1);
    const selection = (rdb: string, snapshot: typeof orders) => ({
      rdb,
      baseHash: snapshot.hash,
      targetIds: [...new Set(snapshot.changes.map((c) => c.targetId))],
    });
    const uploaded = dataUploadReceipt.parse(
      await local("local.data.upload", {
        destination: "create_pull_request",
        draft: false,
        body: "Review the June launch allocation",
        selections: [
          selection(workspace, campaign),
          selection(external, orders),
        ],
      }),
    );
    const { requestId: pullId, dataVersion: version } = uploaded;
    expect(uploaded.accepted).toHaveLength(3);
    expect((await read(workspace)).changes).toEqual([]);
    expect((await read(external)).changes).toEqual([]);
    const remote = await guest("dataDiff.get", {
      pullRequestId: pullId,
      rdb: external,
      schema: "sales",
      table: "orders",
    });
    expect(remote.changes).toHaveLength(1);
    expect(remote.changes[0]).toMatchObject({
      id: orders.changes[0]?.id,
      version: orders.changes[0]?.version,
      after: { label: { text: "June launch" } },
    });
    await guest("thread.create", {
      id: requestId(),
      parentThreadId: pullId,
      body: "Checked both databases.",
      review: { verdict: "approve", data_version: version },
    });
    const summary = async () =>
      dataPullCommands.get.output.parse(
        await owner(dataPullCommands.get.name, {
          pullRequestId: pullId,
          includeReviewState: true,
          includeConflicts: true,
        }),
      );
    const approved = await summary();
    console.log(
      "Approved data version",
      version,
      approved.reviewState?.approval,
      approved.reviewState?.mergeBlockReason,
    );
    expect(approved.reviewState?.mergeAllowed).toBe(true);
    await page.goto(host.origin + "/#/pull-request/" + pullId);
    const post = page.locator("[data-device-pull]:visible").last();
    const merge = post.getByRole("button", {
      name: "Merge pull request",
      exact: true,
    });
    await expect(merge).toBeEnabled({ timeout: 15000 });
    await post
      .locator('[data-slot="data-target"]')
      .filter({ hasText: "Fulfillment" })
      .getByRole("button", { name: "orders", exact: true })
      .tap();
    const submitted = post.locator('[data-slot="data-diff"]').last();
    await expect(submitted).toContainText("June launch");
    await expect(submitted).not.toContainText("Later shipment");
    await submitted.scrollIntoViewIfNeeded();
    await capture(page, "orders-submitted");
    const history = async (rdb: string) =>
      dataHistoryCommands.list.output
        .parse(await owner("dataHistory.list", { rdb }))
        .items.filter((row) => row.pullRequest?.id === pullId);
    const totals = async () =>
      tableCommands.rows.output
        .parse(
          await owner("table.rows", {
            rdb: workspace,
            schema: "sales",
            table,
            filters: [],
            limit: 10,
          }),
        )
        .rows.map((row) => row.values);
    const orderRows = async () =>
      Array.from(
        await warehouse.warehouse`select xmin::text as xid,ctid::text as position,id,label from sales.orders where id in (4,5) order by id`,
      );
    const mergeOnce = async () => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/" + dataPullCommands.merge.name),
        { timeout: 25000 },
      );
      await merge.tap();
      const result = await response;
      const json = await result.json();
      console.log(
        "Merge click",
        mergePosts.length,
        result.status(),
        json.state ?? json.error?.message,
      );
      return { status: result.status(), json };
    };

    // Both databases execute real writes. Interrupt only the external COMMIT
    // acknowledgement, using the project's existing disposable PostgreSQL fixture.
    await merge.scrollIntoViewIfNeeded();
    relay.arm();
    const failure = await mergeOnce();
    expect(failure.status).toBe(409);
    expect(relay.dropped).toBe(1);
    expect(mergePosts).toHaveLength(1);
    const partial = await summary();
    const applied = partial.databases.find(
      (item) => item.access === "visible" && item.rdbId === workspace,
    );
    const interrupted = partial.databases.find(
      (item) => item.access === "visible" && item.rdbId === external,
    );
    expect(applied).toMatchObject({ state: "applied" });
    expect(interrupted).toMatchObject({ state: "failed" });
    expect(partial.reviewState?.state).toBe("open");
    expect((await issue()).status).not.toBe("completed");
    const successful = await history(workspace);
    expect(successful).toHaveLength(1);
    expect(await history(external)).toHaveLength(0);
    const savedTotals = await totals();
    expect(savedTotals).toEqual([
      { id: "42", channel: "Paid search", budget: "1750" },
    ]);
    const committed = await orderRows();
    expect(committed).toMatchObject([{ id: 4, label: "June launch" }]);
    console.log(
      "Before retry",
      JSON.stringify({ applied: successful[0]?.id, savedTotals, committed }),
    );
    await expect(post).toContainText("Applied to Warehouse");
    await expect(post).toContainText("Not applied");
    await expect(merge).toBeEnabled();
    await expect(post.locator('[data-slot="merge-failure"]')).toContainText(
      "Fulfillment",
    );
    await merge.scrollIntoViewIfNeeded();
    await capture(page, "partial-application");
    const recovered = await mergeOnce();
    expect(recovered.status).toBe(200);
    expect(recovered.json).toMatchObject({
      state: "merged",
      applyId: successful[0]?.id,
      dataVersion: version,
    });
    const final = await summary();
    expect(final.reviewState?.state).toBe("merged");
    expect((await issue()).status).toBe("completed");
    expect(await history(workspace)).toEqual(successful);
    expect(await totals()).toEqual(savedTotals);
    expect(await orderRows()).toEqual(committed);
    const externalHistory = await history(external);
    expect(externalHistory).toHaveLength(1);
    expect(interrupted).toMatchObject({ applyId: externalHistory[0]?.id });
    expect(mergePosts).toEqual(
      [1, 2].map(() => ({
        pullRequestId: pullId,
        expectedDataVersion: version,
      })),
    );
    await expect(post).toContainText("Applied to Fulfillment");
    await expect(post).toContainText("Applied to Warehouse");
    await expect(post).not.toContainText("Not applied");
    await expect(merge).toBeHidden();
    await post
      .getByText("Applied to Warehouse", { exact: true })
      .first()
      .scrollIntoViewIfNeeded();
    await capture(page, "recovered-application");
    console.log(
      "Recovered once",
      JSON.stringify({
        version,
        history: [successful[0]?.id, externalHistory[0]?.id],
        merged: final.reviewState?.state,
        committed: await orderRows(),
        mergeRequests: mergePosts.length,
      }),
    );

    await page.setViewportSize({ width: 480, height: 834 });
    await page.goto(
      host.origin +
        "/#/database-sql-editor/" +
        encodeURIComponent(JSON.stringify(["workspace"])),
    );
    const sql = page
      .locator('[data-slot="sql-code-input"]:visible textarea')
      .last();
    await sql.fill(
      "SELECT id, channel, budget\nFROM sales.campaign_totals\nORDER BY id;",
    );
    await sql.press("Meta+Enter");
    const output = page.locator('[data-slot="sql-result"]:visible').last();
    await expect(output).toContainText("Paid search");
    await expect(output).toContainText("1750");
    await capture(page, "sql-480");
  } catch (error) {
    if (!page.isClosed()) {
      console.log(
        "Last visible state",
        (
          await page
            .locator("body")
            .textContent({ timeout: 1500 })
            .catch(() => "")
        )?.slice(-700),
      );
      await capture(page, "recovery-diagnostic").catch(() => {});
    }
    throw error;
  } finally {
    await host.close();
    await relay.close();
    await warehouse.close();
  }
});

test("panning a split table clears fixed controls and exposes the entire note", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page, undefined, client);
  page.setDefaultTimeout(12000);
  try {
    await connect(page, scenario);
    await page
      .locator('[data-slot="menu-list"]')
      .getByText("discussion", { exact: true })
      .first()
      .tap();
    await page
      .getByText("Redesign the client dashboard", { exact: true })
      .first()
      .tap();
    await expect(
      page.getByText("The table can stay above", { exact: false }).first(),
    ).toBeVisible();
    // Use the selected pane's location route. Safari handoffs open a new tab.
    await expect(page.locator(".ws-pane:visible")).toHaveCount(2);
    await page.goto(
      host.origin +
        "/#/database-table/" +
        encodeURIComponent(JSON.stringify(["workspace", "sales", "orders"])),
    );
    const table = page.locator('[data-slot="table-screen"]:visible').last();
    const grid = table.locator('[data-slot="data-grid"]');
    const note =
      "Confirm delivery details and the full address before dispatch.";
    const cell = grid
      .locator('[data-column="notes"]')
      .filter({ hasText: note });
    await expect(cell).toBeVisible();
    await expect(page.locator(".ws-pane:visible")).toHaveCount(2);
    const width = await grid.evaluate((el) => el.clientWidth);
    expect(width).toBeLessThan(600);
    await grid.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await cell.tap();
    const unoccluded = (element: Element) => {
      const b = element.getBoundingClientRect();
      return [b.left + 2, b.right - 2].every((x) =>
        element.contains(document.elementFromPoint(x, b.top + b.height / 2)),
      );
    };
    await expect.poll(() => cell.evaluate(unoccluded)).toBe(true);
    await table.getByRole("button", { name: "Cell actions" }).tap();
    const menu = page.getByRole("menu").filter({ hasText: note });
    await expect(menu.getByText(note, { exact: true })).toBeInViewport({
      ratio: 0.99,
    });
    await expect(menu).toContainText("Row 1002");
    await capture(page, "split-note");
    await page.keyboard.press("Escape");
    await table.getByRole("tab", { name: "Structure" }).tap();
    const columns = table
      .locator('[data-slot="table-structure"] [data-slot="table-container"]')
      .first();
    await columns.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    for (const name of ["References", "Description"]) {
      const header = columns.getByRole("columnheader", { name, exact: true });
      await expect(header).toBeInViewport({ ratio: 0.99 });
      await expect.poll(() => header.evaluate(unoccluded)).toBe(true);
    }
    await capture(page, "split-structure");
  } finally {
    await host.close();
  }
});
