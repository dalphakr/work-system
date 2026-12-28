import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { conversationCommands } from "@work-system/protocol/conversations";
import { fileCommands } from "@work-system/protocol/projects";
import { readDocumentData } from "@work-system/protocol/reader-document";
import { browserHost } from "./host";
import { login } from "./login";
import { reportPath, reportText, test } from "./samples";

test.skip(
  !process.env.WORK_SYSTEM_REFERENCE_PACKAGES,
  "Set WORK_SYSTEM_REFERENCE_PACKAGES to the built-in plugin catalog.",
);

test("the same named report reads from a GitHub file and its posted counterpart", async ({
  scenario,
}) => {
  const { guest, owner, channelId, projectId } = scenario;
  const post = conversationCommands.createThread.output.parse(
    await owner(conversationCommands.createThread.name, {
      id: randomUUID(),
      channelId,
      body: reportText,
    }),
  );
  const file = fileCommands.read.output.parse(
    await guest(fileCommands.read.name, { projectId, path: reportPath }),
  );
  expect(file.content).toEqual(reportText);
  for (const source of [
    { kind: "file", projectId, path: reportPath, revision: file.revision },
    { kind: "thread", threadId: post.id, revision: post.createdAt },
  ] as const) {
    const read = async (request: object) =>
      readDocumentData.output.parse(
        await guest(readDocumentData.name, { source, request }),
      );
    const defaults = await read({ kind: "query", block: "orders" });
    expect(defaults).toMatchObject({
      kind: "query",
      data: {
        rows: [["Seoul", "1240.00"]],
        branch: "original",
        truncated: false,
      },
    });
    expect(
      await read({ kind: "dropdown", inputId: "market", query: "USA" }),
    ).toMatchObject({
      kind: "dropdown",
      data: { options: [{ label: "Busan", value: "Busan" }] },
    });
    expect(
      await read({
        kind: "query",
        block: "orders",
        variables: { market: "Busan" },
      }),
    ).toMatchObject({ kind: "query", data: { rows: [["Busan", "2185.00"]] } });
    const metric = await read({ kind: "metric", metric: "revenue" });
    expect(metric).toMatchObject({
      kind: "metric",
      data: { value: "598220.00", label: "Revenue" },
    });
    await expect(
      read({ kind: "query", block: "unpublished" }),
    ).rejects.toThrow();
  }
});

test("a file and its posted copy show the applied market and keep independent filters", async ({
  page,
  playwright,
  scenario,
}) => {
  const { projectId, channelId, guest, owner } = scenario;
  const read = async () =>
    fileCommands.read.output.parse(
      await owner(fileCommands.read.name, { projectId, path: reportPath }),
    );
  const source = await read();
  const post = conversationCommands.createThread.output.parse(
    await guest(conversationCommands.createThread.name, {
      id: randomUUID(),
      channelId,
      body: reportText,
    }),
  );
  const client = await playwright.request.newContext();
  const host = await browserHost(page, client, scenario.origin);
  page.setDefaultTimeout(9000);
  const tab = (name: string) =>
    page.getByRole("tab", { name, exact: true }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();
  const row = (name: string) =>
    page.getByText(name, { exact: true }).first().click();
  const viewQuery = async () => {
    const chart = page.locator(".recharts-wrapper").last();
    await expect(
      page.getByRole("button", { name: "Component actions" }),
    ).toHaveCount(0);
    await chart.click({ delay: 640 });
    const menu = page.getByRole("dialog").last();
    await expect(menu.getByRole("button", { name: "Refresh" })).toBeVisible();
    const open = menu.getByRole("button", { name: /View query.*orders/ });
    await expect(open.locator("code")).toHaveText("orders");
    await open.click();
    const result = page.locator(".fr-result-body");
    await expect(result.getByRole("heading", { name: "SQL" })).toBeVisible();
    await expect(result.locator(".fr-result-meta")).toContainText("1 row");
    const when = result.locator("time");
    await expect(when).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
    return when.getAttribute("datetime");
  };
  const selected = async (city: string) => {
    await expect(button(`market, ${city}`)).toBeVisible();
    const chart = page.locator(".recharts-wrapper").last();
    await expect(chart).toContainText(city);
    const bar = chart.locator(".recharts-bar-rectangle path").first();
    await expect(bar).toBeVisible();
    // The chart can replace the first SVG as its font and container settle.
    // Sample only the live path, never a detached node's empty style.
    await expect(bar).toHaveCSS("fill", "rgb(245, 73, 0)");
    // Measure a live category tick, independent of the selected value overlay.
    await expect
      .poll(() =>
        chart.evaluate((root, name) => {
          const shape = root
            .querySelector(".recharts-bar-rectangle path")
            ?.getBoundingClientRect();
          const tick = Array.from(root.querySelectorAll("svg text.fr-bar-tick"))
            .find((node) => node.textContent === name)
            ?.getBoundingClientRect();
          if (!shape || !tick) return;
          return {
            width: Math.round(shape.width),
            centered:
              Math.abs(
                shape.left + shape.width / 2 - tick.left - tick.width / 2,
              ) < 2,
          };
        }, city),
      )
      .toEqual({ width: 40, centered: true });
    const point = chart.locator(".fr-bar[data-mark]").first();
    const value = city === "Seoul" ? "1,240.00" : "2,185.00";
    const label = `${city} revenue ${value}`;
    const readout = page.locator(".fr-bar-readout").last();
    await expect(point).toHaveAccessibleName(label);
    await expect(point).toHaveAttribute("aria-pressed", "false");
    await bar.click();
    await expect(readout).toHaveText(label);
    await expect(point).toHaveAttribute("aria-pressed", "true");
    await point.press("Escape");
    await expect(readout).toBeEmpty();
    await point.press("Enter");
    await expect(readout).toHaveText(label);
    await point.press("Space");
    await expect(readout).toBeEmpty();
  };
  try {
    await login(page, scenario.origin, scenario.password, scenario.email);
    await tab("Files");
    await row("Dashboard");
    await row("README.md");
    const budget = page.locator(".work-markdown-table").first();
    await expect(budget).toContainText("$6,400");
    const totals = budget.locator("tr > :last-child");
    await expect(totals).toHaveCount(3);
    for (const cell of await totals.all()) {
      await expect(cell).toHaveCSS("text-align", "right");
      await expect(cell).toHaveCSS("padding-right", "0px");
      await expect(cell).toHaveCSS("padding-left", "16px");
    }
    await button("Back").click();
    await row("reports");
    await row("Sales by region.md");
    await selected("Seoul");
    await button("market, Seoul").click();
    await page.getByText("Busan", { exact: true }).last().click();
    await selected("Busan");
    const fileTime = await page
      .locator(".fr-query .fr-result-meta time")
      .getAttribute("datetime");
    expect(await viewQuery()).toBe(fileTime);
    await expect(page.locator(".fr-result-body")).toContainText("Busan");
    await button("Back").click();
    await selected("Busan");
    for (let i = 0; i < 3; i++) await button("Back").click();
    await tab("Home");
    await row("discussion");
    await selected("Seoul");
    const before = host.commands.filter(
      (name) => name === readDocumentData.name,
    ).length;
    const port = page.locator(".m-timeline > .m-scroll");
    const savedPosition = await port.evaluate((el) => el.scrollTop);
    await viewQuery();
    await expect(page.locator(".fr-result-body")).toContainText("Seoul");
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator(".fr-posted-query")).toBeVisible();
    expect(
      await sheet.evaluate(
        (el) => el.getBoundingClientRect().height / innerHeight,
      ),
    ).toBeLessThan(0.6);
    await expect(page.locator(".m-stream[data-query-origin]")).toHaveCount(1);
    expect(
      host.commands.filter((name) => name === readDocumentData.name),
    ).toHaveLength(before);
    // The Android sheet returns through system Back or Escape.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await selected("Seoul");
    await expect(page.locator("[data-query-origin]")).toHaveCount(0);
    await expect
      .poll(async () =>
        Math.abs((await port.evaluate((el) => el.scrollTop)) - savedPosition),
      )
      .toBeLessThan(2);
    expect((await read()).revision).toBe(source.revision);
    const mirror = await guest(conversationCommands.getThread.name, {
      threadId: post.id,
    });
    expect(mirror.thread.body).toBe(reportText);
    expect(host.errors).toEqual([]);
  } finally {
    host.close();
    await client.dispose();
  }
});

test("a posted result keeps the first field while paging across a long table and retires on a new revision", async ({
  page,
  playwright,
  scenario,
}, info) => {
  const { guest, owner, channelId } = scenario;
  const message = [
    "# Current orders",
    [
      "```sql orders",
      "select id, customer, region, total, status, notes",
      "from sales.orders order by id",
      "```",
    ].join("\n"),
  ].join("\n\n");
  const { id } = conversationCommands.createThread.output.parse(
    await guest(conversationCommands.createThread.name, {
      id: randomUUID(),
      channelId,
      body: message,
    }),
  );
  const client = await playwright.request.newContext();
  const host = await browserHost(page, client, scenario.origin);
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await login(page, scenario.origin, scenario.password, scenario.email);
    await page.getByText("discussion", { exact: true }).first().click();
    const post = page.locator(`article[data-post="${id}"]`);
    const btn = post.getByRole("button", { name: "Query actions" });
    await expect(btn).toBeVisible();
    await expect(post.locator(".fr-query time")).toHaveCount(1);
    const originalTime = await post
      .locator(".fr-query time")
      .getAttribute("datetime");
    await btn.click();
    await page.getByRole("button", { name: /View query.*orders/ }).click();
    const sheet = page.getByRole("dialog");
    const region = sheet.locator(".fr-posted-query");
    const table = region.getByRole("table", { name: "orders result" });
    await expect(table).toHaveAttribute("aria-rowcount", "63");
    await expect(region.locator("time")).toHaveAttribute(
      "datetime",
      originalTime ?? "",
    );
    await expect(region.locator(".fr-result-meta")).toContainText("62 rows");
    const end = table.locator("tbody tr:last-child td:first-child");
    await expect(end).toHaveText("1062");
    const first = table.locator("thead th:first-child");
    const top = () =>
      first.evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const left = () =>
      first.evaluate((el) => Math.round(el.getBoundingClientRect().left));
    const pinned = await left();
    await region.evaluate((el) =>
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" }),
    );
    await expect(end).toBeInViewport({ ratio: 1 });
    await expect(first).toBeInViewport({ ratio: 0.99 });
    const origin = await region.evaluate((el) =>
      Math.round(el.getBoundingClientRect().top),
    );
    await expect.poll(top).toBe(origin);
    const next = table.locator(".fr-next").first();
    await expect(next).toBeInViewport({ ratio: 0.95 });
    await next.click();
    await expect
      .poll(() =>
        region.locator(".fr-table-scroll").evaluate((el) => el.scrollLeft),
      )
      .toBeGreaterThan(0);
    expect(await left()).toBe(pinned);
    await expect(end).toBeInViewport({ ratio: 0.95 });
    const viewport = region.locator(".fr-table-scroll");
    await viewport.evaluate((el) =>
      el.scrollTo({ left: el.scrollWidth, behavior: "instant" }),
    );
    const last = table.locator("thead th:last-child");
    await expect(last).toBeInViewport({ ratio: 0.9 });
    await expect(first).toBeInViewport({ ratio: 0.9 });
    await page.screenshot({ path: info.outputPath("last-column.png") });
    await guest(conversationCommands.editThread.name, {
      threadId: id,
      body: "The report is being updated.",
    });
    await expect(sheet).toBeHidden();
    await expect(post).toContainText("The report is being updated.");
    await expect(page.locator("[data-query-origin]")).toHaveCount(0);
    const revised = conversationCommands.getThread.output.parse(
      await owner(conversationCommands.getThread.name, { threadId: id }),
    );
    expect(revised.thread.body).toBe("The report is being updated.");
    expect(host.errors).toEqual([]);
  } finally {
    host.close();
    await client.dispose();
  }
});
