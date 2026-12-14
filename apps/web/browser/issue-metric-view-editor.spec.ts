import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { parseDocument } from "yaml";
import { prepareSalesDeals } from "../../../tests/e2e/issue-metric.fixture.mjs";
import { openSession } from "./device-data-session";
import { verifyMetricReview } from "./metric-view-review";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("08 10.4 edits sales in the form and YAML, previews its real monthly rows and records the Issue", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, db, rdb, branch, origin, author, reader, invoke }) => {
      await prepareSalesDeals({ db });
      await invoke(a, "rdb.refreshStructure", { rdbId: rdb });
      const context = await browser.newContext();
      try {
        const page = await openSession(
          context,
          origin,
          a.state.headers,
          author.discovery,
        );
        const previews = [];
        const recordings = [];
        page.on("response", async (response) => {
          if (response.url().endsWith("/metricView.preview"))
            previews.push({
              input: response.request().postDataJSON(),
              data: await response.json().catch(() => null),
              status: response.status(),
            });
          if (response.url().endsWith("/local.data.record"))
            recordings.push({
              input: response.request().postDataJSON(),
              status: response.status(),
            });
        });
        await page.setViewportSize({ width: 1424, height: 860 });
        await page.goto(`${origin}/data/workspace`);
        const picker = page
          .locator('[data-slot="data-branch-selector"]')
          .first();
        if (!(await picker.isVisible()))
          await page
            .getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await picker.getByRole("button", { name: "Original" }).click();
        await page.getByPlaceholder("Search issues").fill("FLOW-001");
        await page.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        await page
          .getByRole("button", { name: "Metrics", exact: true })
          .first()
          .click();
        const list = page.locator('[data-slot="metrics-screen"]');
        await list
          .getByRole("button", { name: "New metric view", exact: true })
          .first()
          .click();
        const view = page.locator('[data-slot="metric-view-screen"]');
        await view.getByLabel("Metric View name").fill("sales");
        const choose = async (label: string, value: string) => {
          await view
            .getByRole("combobox", { name: label, exact: true })
            .click();
          await page.getByRole("option", { name: value, exact: true }).click();
        };
        await choose("Base table", "public.deals");
        await choose("Date column", "ordered_at");
        await choose("Default date grain", "month");
        await view.getByRole("button", { name: "Add dimension" }).click();
        await view
          .getByRole("textbox", { name: "Dimension name" })
          .fill("category");
        await view
          .getByRole("textbox", { name: "Dimension SQL" })
          .fill("category");
        await view.getByRole("button", { name: "Add metric" }).click();
        await view
          .getByRole("textbox", { name: "Name", exact: true })
          .fill("revenue");
        await view
          .getByRole("textbox", { name: "Label", exact: true })
          .fill("Revenue");
        await view
          .getByRole("textbox", { name: "SQL", exact: true })
          .fill("sum(amount)");
        for (const label of ["Format", "Filter", "Description"]) {
          await expect(
            view.getByRole("textbox", { name: label, exact: true }),
          ).toBeVisible();
        }
        await view.getByRole("tab", { name: "YAML" }).click();
        const code = view.getByRole("textbox", { name: "YAML" });
        const source = await code.inputValue();
        const document = parseDocument(source);
        expect(document.errors).toEqual([]);
        expect(document.toJS()).toMatchObject({
          base: "public.deals",
          date: "ordered_at",
          default_date_grain: "month",
          dimensions: { category: "category" },
          metrics: { revenue: { sql: "sum(amount)", label: "Revenue" } },
        });
        document.setIn(["metrics", "revenue", "label"], "Monthly revenue");
        const expected = document.toString();
        const labelStart = source.indexOf("label: Revenue") + "label: ".length;
        expect(source.slice(labelStart, labelStart + "Revenue".length)).toBe(
          "Revenue",
        );
        await code.click();
        await expect(code).toBeFocused();
        const previewTab = page.locator('.ws-tab[data-preview="true"]');
        await expect(previewTab).toHaveCount(1);
        const beforeEdit = await code.evaluate((element, start) => {
          if (!(element instanceof HTMLTextAreaElement))
            throw new Error("The YAML editor must be a textarea.");
          element.setSelectionRange(start, start + "Revenue".length);
          const events: string[] = [];
          for (const name of ["beforeinput", "input"]) {
            element.addEventListener(name, (event) => {
              if (!(event instanceof InputEvent)) return;
              events.push(
                `${event.type}:${event.inputType}:${event.isTrusted}`,
              );
              element.dataset.metricQaEvents = JSON.stringify(events);
            });
          }
          return {
            selected: element.value.slice(
              element.selectionStart,
              element.selectionEnd,
            ),
            focused: element === element.ownerDocument.activeElement,
          };
        }, labelStart);
        expect(beforeEdit).toEqual({ selected: "Revenue", focused: true });
        await page.keyboard.type("M");
        const firstEdit = await code.evaluate((element) => {
          if (!(element instanceof HTMLTextAreaElement))
            throw new Error("The YAML editor must be a textarea.");
          return {
            value: element.value,
            selection: [element.selectionStart, element.selectionEnd],
          };
        });
        const previewAfterFirstKey = await previewTab.count();
        await page.keyboard.type("onthly revenue");
        const afterEdit = await code.evaluate((element) => {
          if (!(element instanceof HTMLTextAreaElement))
            throw new Error("The YAML editor must be a textarea.");
          return {
            value: element.value,
            focused: element === element.ownerDocument.activeElement,
            events: JSON.parse(element.dataset.metricQaEvents ?? "[]"),
          };
        });
        await writeFile(
          info.outputPath("sales-yaml-input.json"),
          JSON.stringify(
            {
              before: beforeEdit,
              first: firstEdit,
              previewAfterFirstKey,
              after: afterEdit,
            },
            null,
            2,
          ),
        );
        expect(firstEdit).toEqual({
          value: `${source.slice(0, labelStart)}M${source.slice(labelStart + "Revenue".length)}`,
          selection: [labelStart + 1, labelStart + 1],
        });
        await expect(previewTab).toHaveCount(0);
        expect(afterEdit.events).toContain("input:insertText:true");
        await expect(code).toHaveValue(expected);
        await view.getByRole("tab", { name: "Editor" }).click();
        await expect(
          view.getByRole("textbox", { name: "Label", exact: true }),
        ).toHaveValue("Monthly revenue");
        const preview = view.locator('[data-slot="metric-preview"]');
        await expect(preview.locator(".recharts-line-curve")).toBeVisible();
        const chart = () =>
          previews.find(
            ({ input }) => input.yaml === expected && !input.dimensions.length,
          );
        const grouped = () =>
          previews.find(
            ({ input }) =>
              input.yaml === expected && input.dimensions[0] === "category",
          );
        await expect
          .poll(() =>
            chart()?.data?.rows?.map(([date, value]) => [
              date.slice(0, 7),
              Number(value),
            ]),
          )
          .toEqual([
            ["2026-01", 30],
            ["2026-02", 40],
          ]);
        await expect
          .poll(() =>
            grouped()
              ?.data?.rows?.map(([category, value]) => [
                category,
                Number(value),
              ])
              .sort(([a], [b]) => String(a).localeCompare(String(b))),
          )
          .toEqual([
            ["A", 50],
            ["B", 20],
          ]);
        expect(chart()?.status).toBe(200);
        expect(grouped()?.status).toBe(200);
        expect(chart()?.input).toMatchObject({
          rdb,
          branch,
          name: "sales",
          metrics: ["revenue"],
          date_grain: "month",
        });
        expect(grouped()?.input).toMatchObject({
          rdb,
          branch,
          name: "sales",
          metrics: ["revenue"],
          dimensions: ["category"],
        });
        const table = preview.getByRole("table");
        for (const [category, value] of [
          ["A", "50"],
          ["B", "20"],
        ]) {
          const row = table.getByRole("row").filter({
            has: page.getByRole("cell", { name: category, exact: true }),
          });
          await expect(
            row.getByRole("cell", { name: value, exact: true }),
          ).toBeVisible();
        }
        await page.screenshot({ path: info.outputPath("sales-editor.png") });
        for (const width of [710, 480]) {
          await page.setViewportSize({ width, height: 860 });
          const form = await view.getByLabel("Metric View name").boundingBox();
          const chartPanel = await preview.boundingBox();
          expect(form && chartPanel && chartPanel.y > form.y).toBe(true);
          await page.screenshot({
            path: info.outputPath(`sales-editor-${width}.png`),
          });
        }
        await page.setViewportSize({ width: 1424, height: 860 });
        await view.getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(() => recordings.length).toBe(1);
        const recorded = await author.list();
        const entries = recorded.changes.filter(
          ({ op }) => op === "metric_view",
        );
        expect(entries).toHaveLength(1);
        const [entry] = entries;
        if (!entry) throw new Error("Missing Metric View saved by the Editor.");
        expect(recordings[0]).toMatchObject({
          status: 200,
          input: { branch, expectedMemberId: a.id },
        });
        expect(entry).toMatchObject({
          name: "sales",
          before: null,
          after: { yaml: expected },
          recordedBy: a.id,
        });
        expect(
          (await reader.list()).changes.some(({ op }) => op === "metric_view"),
        ).toBe(false);
        await expect(
          invoke(b, "metricView.get", {
            rdb,
            branch: "original",
            local_changes: [],
            name: "sales",
          }),
        ).rejects.toMatchObject({ code: "not_found" });
        await writeFile(
          info.outputPath("sales-roundtrip.json"),
          JSON.stringify(
            { chart: chart(), grouped: grouped(), entry },
            null,
            2,
          ),
        );
        await verifyMetricReview({
          browser,
          page,
          a,
          b,
          rdb,
          branch,
          origin,
          author,
          reader,
          invoke,
          entry,
          yaml: expected,
          info,
        });
      } finally {
        await context.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});
