import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { listen } from "../../apps/local/src/http.ts";
import { webClient } from "../../apps/server/src/web-client.ts";

export async function checkIssueDiffInChromium({
  transport,
  origin,
  runtime,
  member,
  threadId,
  runId,
  agentName,
  output,
}) {
  const directory = await mkdtemp(join(tmpdir(), "issue-column-web-"));
  const site = await webClient(
    fileURLToPath(new URL("../../apps/web/dist/", import.meta.url)),
    directory,
  );
  const require = createRequire(
    new URL("../../apps/server/package.json", import.meta.url),
  );
  const servePage = require("@hono/node-server").getRequestListener(site.fetch);
  const [commands] = transport.server.listeners("request");
  const serve = (req, res) =>
    req.method === "GET" && !req.url.startsWith("/api/")
      ? servePage(req, res)
      : commands(req, res);
  transport.server.off("request", commands).on("request", serve);
  const endpoint = await listen(origin, (name, input) =>
    runtime.command(name, input),
  );
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await mkdir(output, { recursive: true });
    const cookie = member.state.headers.get("cookie");
    const eq = cookie.indexOf("=");
    await page
      .context()
      .addCookies([
        { url: origin, name: cookie.slice(0, eq), value: cookie.slice(eq + 1) },
      ]);
    await page.addInitScript((discovery) => {
      window.workSystemLocal = { discovery: async () => discovery };
    }, endpoint.discovery);
    await page.goto(origin + "/#/thread/" + threadId);
    const run = page.locator('[data-agent-run="' + runId + '"]');
    await expect(run).toBeVisible({ timeout: 15000 });
    const toggle = run.locator('[aria-expanded="false"]').first();
    const link = run.getByRole("button", {
      name: "Changed 2 rows in public.customers",
    });
    if (!(await link.isVisible()) && (await toggle.count()))
      await toggle.click();
    await expect(link).toBeVisible();
    await page.screenshot({ path: join(output, "work-log.png") });
    await link.click();
    await expect(page.getByText("Member edit", { exact: true })).toBeVisible();
    const icons = page.getByRole("img", {
      name: "Recorded by " + agentName,
      exact: true,
    });
    await expect(icons).toHaveCount(2);
    for (const icon of await icons.all()) {
      await expect(icon.locator("svg")).toBeVisible();
      await icon.hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        "Recorded by " + agentName,
      );
      await page.screenshot({ path: join(output, "row-tooltip.png") });
      await page.mouse.move(0, 0);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }
    const human = page.getByRole("row").filter({ hasText: "Member edit" });
    await expect(human.getByRole("img", { name: /Recorded by/ })).toHaveCount(
      0,
    );
    console.log(
      "08 9.3 Chromium: work log opened the Issue Diff, two Agent rows and tooltips, one member row without an icon.",
    );
  } catch (error) {
    console.log(
      "Issue Diff browser state",
      new URL(page.url()).pathname,
      (await page.locator("body").innerText()).slice(-2000),
    );
    await page.screenshot({ path: join(output, "failure.png") });
    throw error;
  } finally {
    await browser.close();
    endpoint.server.closeAllConnections();
    await new Promise((resolve) => endpoint.server.close(resolve));
    transport.server.off("request", serve).on("request", commands);
    await rm(directory, { recursive: true, force: true });
  }
}
