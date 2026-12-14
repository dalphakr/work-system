import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { listen } from "../../apps/local/src/http.ts";
import { webClient } from "../../apps/server/src/web-client.ts";

const approvalTitle = "Apply changes to Workspace?";
const reviewWidths = [1424, 710, 480];

async function pageFor(browser, origin, member) {
  const page = await browser.newPage({
    viewport: { width: 1424, height: 900 },
  });
  const cookie = member.state.headers.get("cookie");
  const delimiter = cookie.indexOf("=");
  await page.context().addCookies([
    {
      url: origin,
      name: cookie.slice(0, delimiter),
      value: cookie.slice(delimiter + 1),
    },
  ]);
  return page;
}

export async function approveDataApply({
  transport,
  origin,
  runtime,
  member,
  otherMember,
  rdb,
  threadId,
  run,
  card,
  before,
  rows,
  histories,
  structure,
  applyResult,
}) {
  const output = process.env.WORK_SYSTEM_QA_DATA_APPLY_OUTPUT;
  assert.ok(output, "Set WORK_SYSTEM_QA_DATA_APPLY_OUTPUT");
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), "agent-data-apply-web-"));
  const [commands] = transport.server.listeners("request");
  let serve;
  let endpoint;
  let browser;
  let approver;
  let reader;
  try {
    const site = await webClient(
      fileURLToPath(new URL("../../apps/web/dist/", import.meta.url)),
      directory,
    );
    const require = createRequire(
      new URL("../../apps/server/package.json", import.meta.url),
    );
    const servePage = require("@hono/node-server").getRequestListener(
      site.fetch,
    );
    serve = (req, res) =>
      req.method === "GET" && !req.url.startsWith("/api/")
        ? servePage(req, res)
        : commands(req, res);
    transport.server.off("request", commands).on("request", serve);
    endpoint = await listen(origin, (name, input) =>
      runtime.command(name, input),
    );
    browser = await chromium.launch({
      channel: process.env.WORK_SYSTEM_QA_BROWSER_CHANNEL,
    });
    [approver, reader] = await Promise.all([
      pageFor(browser, origin, member),
      pageFor(browser, origin, otherMember),
    ]);
    await approver.addInitScript((discovery) => {
      window.workSystemLocal = { discovery: async () => discovery };
    }, endpoint.discovery);
    const decisions = [];
    approver.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/api/commands/local.agent.respond"
      ) {
        decisions.push(request.postDataJSON());
      }
    });
    const historyBefore = (await histories()).length;
    await Promise.all([
      approver.goto(`${origin}/#/thread/${threadId}`),
      reader.goto(`${origin}/data/workspace/schemas/public/tables/people`),
    ]);
    const height = structure ? 1500 : 900;
    if (structure) {
      await expect(reader.getByText("Existing", { exact: true })).toBeVisible();
      await approver.setViewportSize({ width: reviewWidths[0], height });
      await approver.bringToFront();
    }
    const runView = approver.locator(`[data-agent-run="${run.id}"]`);
    await expect(runView).toBeVisible({ timeout: 15000 });
    const approval = approver.locator('[data-slot="agent-request"]').filter({
      hasText: approvalTitle,
      has: approver.getByRole("button", { name: "Allow", exact: true }),
    });
    const allow = approval.getByRole("button", { name: "Allow", exact: true });
    const toggle = runView.locator('[aria-expanded="false"]').first();
    if (!(await allow.isVisible()) && (await toggle.count()))
      await toggle.click();
    if (structure) {
      const schema = approval.getByRole("textbox", {
        name: "To delete schema archive and its tables, type archive.",
      });
      const table = approval.getByRole("textbox", {
        name: "To delete table public.refunds, type refunds.",
      });
      for (const line of [
        ...structure.structureChanges,
        ...structure.irreversible,
      ])
        await expect(approval.getByText(line, { exact: true })).toBeVisible();
      await expect(allow).toBeDisabled();
      await expect(
        approval.getByRole("button", { name: "Allow for this run" }),
      ).toHaveCount(0);
      await schema.click();
      await expect(schema).toBeFocused();
      await schema.pressSequentially("archive");
      await expect(schema).toHaveValue("archive");
      await table.pressSequentially("Refunds");
      await expect(table).toHaveValue("Refunds");
      await expect(schema).toHaveValue("archive");
      await expect(allow).toBeDisabled();
      assert.equal(decisions.length, 0);
      await approval.screenshot({ path: join(output, "wrong-name.png") });
      await table.press("ControlOrMeta+a");
      await table.pressSequentially("refunds");
      await expect(table).toHaveValue("refunds");
      await expect(schema).toHaveValue("archive");
    }
    await expect(allow).toBeEnabled();
    await expect(
      approval.getByText(approvalTitle, { exact: true }),
    ).toBeVisible();
    const targets = approval.locator('[data-slot="data-target"]');
    const target = targets.filter({ hasText: "people" });
    if (structure?.backfills?.length) {
      const [{ table, column, sample }] = structure.backfills;
      const generated = approval.getByRole("region", { name: table });
      await expect(generated.getByText(table, { exact: true })).toBeVisible();
      await expect(approval.getByText(`Generated values for ${column}`, {
        exact: true,
      })).toBeVisible();
      await expect(approval.getByText("5 of 6 changed rows", { exact: true }))
        .toBeVisible();
      await expect(generated.getByRole("columnheader", { name: column }))
        .toBeVisible();
      const generatedRows = generated.locator("tbody tr");
      await expect(generatedRows).toHaveCount(5);
      for (const [index, row] of sample.entries()) {
        const cells = generatedRows.nth(index).getByRole("cell");
        await expect(cells.nth(1)).toHaveText(row.key.id.text);
        await expect(cells.nth(2)).toHaveText(row.value.text);
      }
    }
    await expect(target.getByText("people", { exact: true })).toBeVisible();
    await expect(
      target.getByText("Workspace · public", { exact: true }),
    ).toBeVisible();
    const previous = approval.getByText("Existing", { exact: true });
    const proposed = approval.getByText("Corrected name", { exact: true });
    await expect(previous).toBeVisible();
    await expect(proposed).toBeVisible();
    await expect(approval.getByRole("tablist")).toHaveCount(0);
    await expect(reader.getByText("Existing", { exact: true })).toBeVisible();
    await expect(
      reader.getByRole("button", { name: "Allow", exact: true }),
    ).toHaveCount(0);
    assert.deepEqual(await rows(), before);
    assert.equal((await histories()).length, historyBefore);
    await approver.screenshot({ path: join(output, "approval.png") });
    await reader.screenshot({ path: join(output, "reader-before.png") });
    for (const width of structure ? reviewWidths : reviewWidths.slice(1)) {
      if (width === (structure ? 710 : 480)) {
        await approver
          .getByRole("button", { name: "Collapse sidebar", exact: true })
          .click();
        await expect(
          approver.getByRole("button", { name: "Expand sidebar", exact: true }),
        ).toBeVisible();
      }
      await approver.setViewportSize({ width, height });
      await expect
        .poll(async () => (await approval.boundingBox())?.width ?? 0)
        .toBeGreaterThan(200);
      await expect(previous).toBeVisible();
      await expect(proposed).toBeVisible();
      await expect(allow).toBeEnabled();
      await approval.evaluate((card) => card.scrollIntoView({ block: "center" }));
      await approval.screenshot({ path: join(output, `card-${width}.png`) });
    }
    await approver.emulateMedia({ colorScheme: "dark" });
    await approver.evaluate(() =>
      document.documentElement.classList.add("dark"),
    );
    await expect(proposed).toBeVisible();
    await expect(allow).toBeEnabled();
    for (const width of structure ? [...reviewWidths].reverse() : [480]) {
      await approver.setViewportSize({ width, height });
      await expect(allow).toBeEnabled();
      await approval.evaluate((card) => card.scrollIntoView({ block: "center" }));
      await approval.screenshot({
        path: join(output, `card-${width}-dark.png`),
      });
    }
    await approver.evaluate(() =>
      document.documentElement.classList.remove("dark"),
    );
    await approver.emulateMedia({ colorScheme: "light" });
    await allow.scrollIntoViewIfNeeded();
    await expect(allow).toBeInViewport();

    const [reply] = await Promise.all([
      approver.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            "/api/commands/local.agent.respond",
      ),
      allow.click(),
    ]);
    assert.equal(reply.status(), 200);
    assert.equal(decisions.length, 1);
    const decision = decisions[0];
    assert.equal(decision.threadId, threadId);
    assert.equal(decision.runId, run.id);
    assert.equal(decision.requestId, card.requestId);
    assert.equal(decision.expectedMemberId, member.id);
    assert.equal(decision.result.decision, "allow");
    if (structure) {
      assert.deepEqual(
        decision.result.deletionNames,
        structure.deletions.map((entry) => entry.name),
      );
      await expect(
        approval.getByRole("textbox", { name: /To delete/ }),
      ).toHaveCount(0);
    }
    if (applyResult) {
      const result = await applyResult;
      assert.equal(result.state, "applied", JSON.stringify(result.error));
    }
    await expect.poll(rows).toEqual([["Corrected name"]]);
    await expect
      .poll(async () => (await histories()).length)
      .toBe(historyBefore + 1);
    await reader.reload();
    await expect(
      reader.getByText("Corrected name", { exact: true }),
    ).toBeVisible();
    await expect(reader.getByText("Existing", { exact: true })).toHaveCount(0);
    await reader.screenshot({ path: join(output, "reader-after.png") });
    await writeFile(
      join(output, "receipt.json"),
      `${JSON.stringify(
        {
          threadId,
          runId: run.id,
          requestId: card.requestId,
          rdb,
          approver: member.id,
          reader: otherMember.id,
          table: "public.people",
          originalBefore: before,
          originalAfter: await rows(),
          historiesBefore: historyBefore,
          historiesAfter: (await histories()).length,
          decisions: decisions.length,
          allowStatus: reply.status(),
          reviewWidths,
          ...(structure && { structure }),
        },
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    await Promise.allSettled([
      approver?.screenshot({ path: join(output, "approver-failure.png") }),
      reader?.screenshot({ path: join(output, "reader-failure.png") }),
    ]);
    throw error;
  } finally {
    await browser?.close();
    if (endpoint) {
      endpoint.server.closeAllConnections();
      await new Promise((resolve) => endpoint.server.close(resolve));
    }
    if (serve) transport.server.off("request", serve).on("request", commands);
    await rm(directory, { recursive: true, force: true });
  }
}
