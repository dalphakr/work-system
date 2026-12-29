import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { expect } from "@playwright/test";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import { pullCommands } from "@work-system/protocol/projects";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import { createTable } from "@work-system/protocol/table-create";
import { connect, tablet } from "../../ipad/e2e/host";
import { test } from "../../mobile/e2e/samples";

test.skip(
  !process.env.PAD_TEST_HOST,
  "The Swift tablet transport is required.",
);

test("touch insert, keyboard correction, scoped local diff and discard leave the original untouched", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  try {
    // The imported sales.orders fixture lacks row tracking. Create a keyed
    // table with the same service used by the schema editor.
    const requestId = () => {
      const time = Date.now().toString(16).padStart(12, "0");
      return (
        time.slice(0, 8) + "-" + time.slice(8) + "-7" + randomUUID().slice(15)
      );
    };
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
    const asset = (
      await readdir(new URL("../../ipad/dist/assets/", import.meta.url))
    ).find((name) => /^dispatch-.*\.js$/.test(name));
    if (!asset) throw Error("Missing iPad command bundle");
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
    await page.setViewportSize({ width: 480, height: 478 });
    const address = encodeURIComponent(
      JSON.stringify(["workspace", "sales", "review_orders"]),
    );
    await page.goto(host.origin + "/#/database-table/" + address);
    const table = page.locator('[data-slot="table-screen"]:visible').last();
    const add = table.getByRole("button", { name: "Insert row", exact: true });
    await expect(add).toBeVisible({ timeout: 15000 });
    await add.tap();
    const form = page.getByRole("dialog", {
      name: "Insert row into review_orders",
    });
    const insert = form.getByRole("button", { name: "Insert", exact: true });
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
    await page.setViewportSize({ width: 710, height: 834 });
    await cell.tap();
    const edit = table.getByRole("button", { name: "Edit", exact: true });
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
    const undo = diff.getByRole("button", { name: "Discard", exact: true });
    expect((await undo.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await undo.tap({ position: { x: 18, y: 5 } });
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("sales.review_orders · id = 3002");
    await confirm.getByRole("button", { name: "Cancel" }).tap();
    await expect(diff).toContainText("3002");
    await undo.tap();
    await confirm.getByRole("button", { name: "Discard", exact: true }).tap();
    // A journal read racing the write is rejected as a stale snapshot.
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
      .toEqual(["structure"]);
    const catalog = tableCommands.list.output.parse(
      await scenario.owner("table.list", { rdb, schema: "sales" }),
    );
    expect(catalog.tables.some((t) => t.name === "review_orders")).toBe(false);
    // The desktop allows structure changes on existing tables only.
    await page.goto(
      host.origin +
        "/#/database-table/" +
        encodeURIComponent(JSON.stringify(["workspace", "sales", "orders"])),
    );
    await table.getByRole("tab", { name: "Structure" }).tap();
    await table.getByRole("button", { name: "Add column" }).tap();
    await page.setViewportSize({ width: 480, height: 442 });
    const column = page.locator('[data-slot="column-dialog"]');
    await column.locator("#column-name").fill("pick_up");
    await expect(
      column.locator('[data-slot="dialog-footer"]'),
    ).toBeInViewport();
    await column.getByRole("button", { name: "Cancel" }).tap();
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
  const host = await tablet(page);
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
    await page.setViewportSize({ width: 480, height: 440 });
    await dialog.getByLabel("Priority").selectOption("medium");
    await dialog.getByLabel("Due date").fill("2027-03-21");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeInViewport();
    await page.context().setOffline(true);
    await expect(save).toBeDisabled();
    await page.context().setOffline(false);
    await expect(save).toBeEnabled();
    await expect(title).toHaveValue("Dashboard review for Seoul");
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
  } finally {
    await host.close();
  }
});

test("a reviewer requests a change, then comments without replacing the verdict", async ({
  page,
  scenario,
}) => {
  const host = await tablet(page);
  page.setDefaultTimeout(8000);
  try {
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
    await review.tap();
    await page.setViewportSize({ width: 480, height: 440 });
    const dialog = page.getByRole("dialog", { name: "Review pull request" });
    const submit = dialog.getByRole("button", { name: "Submit review" });
    await dialog.getByRole("combobox").selectOption("request_changes");
    await expect(submit).toBeDisabled();
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Check the amount for the proposed order.");
    await expect(submit).toBeInViewport();
    await submit.tap();
    await expect(dialog).toBeHidden();
    await expect.poll(read).toMatchObject({ changesRequested: true });
    const retry = page
      .getByRole("alert")
      .filter({ hasText: "Couldn't verify access." })
      .getByRole("button", { name: "Try again" });
    await expect(review.or(retry).first()).toBeVisible();
    if (await retry.isVisible()) {
      console.log(
        "Retrying frame access using the visible action after recording the verdict",
      );
      await retry.tap();
    }
    await review.tap();
    await dialog
      .getByRole("textbox", { name: "Comment" })
      .fill("Please include the regional owner.");
    await submit.tap();
    await expect(dialog).toBeHidden();
    expect(await read()).toMatchObject({ changesRequested: true });
    await expect(
      page
        .locator('[data-slot="reviewers"] [title*="Changes requested"]')
        .first(),
    ).toBeVisible();
  } finally {
    await host.close();
  }
});
