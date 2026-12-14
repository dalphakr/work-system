import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { fixtureDatabase } from "./rdb-fixture";

test("MT-01/04 two readers open the metric definition and comments, and access follows the RDB", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const a = await browser.newContext({ baseURL: workspaceURL });
  const b = await browser.newContext({ baseURL: workspaceURL });
  const sql = await fixtureDatabase(workspaceDataDir);
  try {
    await setupAccounts(a.request, b.request, modelProvider);
    const { workspace, member } = await invoke(
      a.request,
      accountCommands.getSession,
      {},
    );
    const name = "Order totals",
      label = "Sales revenue",
      body = "Metric discussion";
    const yaml =
      "base: public.orders\nmetrics:\n  revenue:\n    sql: sum(amount)\n    label: Sales revenue\n";
    await sql`insert into work_system_internal.metric_views(id,workspace_id,rdb_id,name,yaml,updated_by) values(${randomUUID()}::uuid,${workspace.id},${workspace.id},${name},${yaml},${member.id})`;
    const owner = await a.newPage(),
      reader = await b.newPage();
    const path = "/data/workspace/metrics/Order%20totals";
    await reader.goto("/");
    await reader
      .getByRole("button", { name: "Structured Data", exact: true })
      .click();
    await reader
      .getByRole("navigation", { name: "Structured Data" })
      .getByRole("button", { name: "Metrics", exact: true })
      .click();
    const list = reader.locator('[data-slot="metrics-screen"]');
    await expect(list.getByText(label)).toBeVisible();
    let releaseCount: () => void = () => {};
    const pendingCount = new Promise<void>((resolve) => {
      releaseCount = resolve;
    });
    const countUrl = "**/api/commands/dataChannel.get";
    await reader.route(countUrl, async (route) => {
      if (route.request().postDataJSON().metric_view === name) await pendingCount;
      await route.continue();
    });
    await list.getByRole("button", { name, exact: true }).click();
    const detail = reader.locator('[data-slot="metric-view-screen"]');
    await expect(reader).toHaveURL(new URL(path, workspaceURL).href);
    await expect(
      detail.getByRole("textbox", { name: "Default date grain" }),
    ).toHaveValue("");
    await detail.getByRole("tab", { name: "YAML" }).click();
    await expect(detail.getByRole("textbox", { name: "YAML" })).toHaveValue(
      yaml,
    );
    const count = detail.getByRole("button", { name: "Comments", exact: true });
    try {
      await expect(count).toBeVisible();
      await expect(count).toHaveText("");
    } finally {
      releaseCount();
    }
    await expect(count).toHaveText("0");
    await reader.unroute(countUrl);
    await owner.goto(path + "/comments");
    await owner.getByRole("textbox", { name: "Comment on " + name }).fill(body);
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    await expect(count).toHaveText("1");
    await count.click();
    const drawer = reader.getByRole("dialog");
    await expect(drawer.getByText(body, { exact: true })).toBeVisible();
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(detail).toBeVisible();
    await reader.getByRole("button", { name: "Back", exact: true }).click();
    await expect(list.getByText(label)).toBeVisible();
    await reader.keyboard.press("Meta+y");
    const history = reader.getByRole("dialog", { name: "History" });
    await history.getByRole("button", { name, exact: true }).click();
    await expect(reader).toHaveURL(new URL(path, workspaceURL).href);
    await reader.reload();
    await expect(detail).toBeVisible();
    for (const width of [1424, 710, 480]) {
      await reader.setViewportSize({ width, height: 860 });
      await reader.screenshot({ path: info.outputPath(`metric-${width}.png`) });
    }
    await invoke(b.request, rdbCommands.join, { rdbId: workspace.id });
    await sql`insert into work_system_internal.builtin_rdb_settings(workspace_id,private) values (${workspace.id},true) on conflict(workspace_id) do update set private=true`;
    await invoke(b.request, rdbCommands.leave, { rdbId: workspace.id });
    await expect(detail).toHaveCount(0);
    for (const url of ["/data/workspace/metrics", path, path + "/comments"]) {
      await reader.goto(url);
      await expect(
        reader
          .getByText("This page doesn't exist or you don't have access.", {
            exact: true,
          })
          .first(),
      ).toBeVisible();
      await expect(reader.getByText(label, { exact: true })).toHaveCount(0);
      await expect(reader.getByText(body, { exact: true })).toHaveCount(0);
    }
    await owner.goto(path);
    await expect(
      owner.locator('[data-slot="metric-view-screen"]'),
    ).toBeVisible();
  } finally {
    await Promise.all([a.close(), b.close(), sql.end()]);
  }
});
