import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { listen } from "../../apps/local/src/http.ts";
import { attachEvents } from "../../apps/server/src/realtime.ts";
import { webClient } from "../../apps/server/src/web-client.ts";

const pending = '[data-slot="agent-root-body-skeleton"]';
const rootPost = '[data-slot="root-post"]';
const widths = [1424, 710, 480];

async function openPage(browser, origin, member) {
  const page = await browser.newPage({
    viewport: { width: widths[0], height: 920 },
    colorScheme: "light",
  });
  const cookie = member.state.headers.get("cookie");
  const separator = cookie.indexOf("=");
  await page.context().addCookies([
    {
      url: origin,
      name: cookie.slice(0, separator),
      value: cookie.slice(separator + 1),
    },
  ]);
  return page;
}

export async function verifyAiRoot({
  origin,
  transport,
  registry,
  host,
  secret,
  runtime,
  a,
  b,
  channelId,
  threadId,
  prompt,
  draft,
  write,
  finish,
  finished,
  publish,
}) {
  const output = process.env.WORK_SYSTEM_QA_AI_ROOT_OUTPUT;
  assert.ok(output, "Set WORK_SYSTEM_QA_AI_ROOT_OUTPUT");
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), "ai-root-web-"));
  const [commands] = transport.server.listeners("request");
  let browser, endpoint, serve, stopEvents, author, reader;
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
    stopEvents = attachEvents(
      transport.server,
      host.db,
      registry,
      secret,
      host.listen,
    );
    endpoint = await listen(origin, (name, input) =>
      runtime.command(name, input),
    );
    browser = await chromium.launch({
      channel: process.env.WORK_SYSTEM_QA_BROWSER_CHANNEL,
    });
    [author, reader] = await Promise.all([
      openPage(browser, origin, a),
      openPage(browser, origin, b),
    ]);
    await author.addInitScript((discovery) => {
      window.workSystemLocal = { discovery: async () => discovery };
    }, endpoint.discovery);

    const detail = `/#/thread/${threadId}`;
    await author.goto(origin + detail);
    const body = author.locator(rootPost);
    await expect(body.locator(pending)).toBeVisible({ timeout: 15000 });
    await expect(body.getByText(prompt, { exact: true })).toHaveCount(0);
    for (const width of widths) {
      await author.setViewportSize({ width, height: 920 });
      if (width === 710)
        await author
          .getByRole("button", { name: "Collapse sidebar", exact: true })
          .click();
      await expect(body.locator(pending)).toBeInViewport();
      await author.screenshot({
        path: join(output, `detail-${width}.png`),
        animations: "disabled",
      });
    }
    await author.setViewportSize({ width: widths[0], height: 920 });
    await author
      .getByRole("button", { name: "Expand sidebar", exact: true })
      .click();
    const sidebar = author.locator('[data-slot="sidebar"]');
    await sidebar.getByRole("button", { name: "AI Models & Agents" }).click();
    const conversations = sidebar.getByRole("navigation", {
      name: "Agent conversations",
    });
    await expect(conversations.locator(pending)).toBeVisible({
      timeout: 15000,
    });
    await author.screenshot({
      path: join(output, "sidebar.png"),
      animations: "disabled",
    });
    await author.keyboard.press("Meta+k");
    const search = author.getByPlaceholder(
      "Search threads, channels, people, and projects",
    );
    await search.fill("December release");
    await search.press("Enter");
    const result = author
      .locator('[data-slot="feed-row"]')
      .filter({ hasText: prompt });
    await expect(result.locator(pending)).toBeVisible({ timeout: 15000 });
    await author.screenshot({
      path: join(output, "search.png"),
      animations: "disabled",
    });
    await author.goto(`${origin}/#/channel/${channelId}`);
    const row = author
      .locator('[data-slot="thread-row"]')
      .filter({ has: author.locator(pending) });
    await expect(row).toBeVisible();
    await author.screenshot({
      path: join(output, "channel.png"),
      animations: "disabled",
    });
    await row
      .getByRole("link", { name: "Open thread details" })
      .click({ button: "right" });
    await author.getByRole("menuitem", { name: "Open in drawer" }).click();
    const drawer = author.locator('[data-slot="drawer-tab"]');
    await expect(drawer.locator(rootPost).locator(pending)).toBeVisible();
    await author.screenshot({
      path: join(output, "drawer.png"),
      animations: "disabled",
    });
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await author.getByRole("button", { name: "New floating tab" }).click();
    await author.evaluate((url) => location.assign(url), detail.slice(1));
    const floating = author.locator(
      '[data-slot="floating-tab-dialog"]:visible',
    );
    const floatingBody = floating.locator(rootPost);
    await expect(floatingBody.locator(pending)).toBeVisible();
    await author.screenshot({
      path: join(output, "floating.png"),
      animations: "disabled",
    });
    await write();
    await expect(floatingBody.getByText(draft, { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(floatingBody.locator(pending)).toHaveCount(0);
    finish();
    await finished();
    await publish();

    await reader.goto(origin + detail);
    const publicBody = reader.locator(rootPost);
    await expect(publicBody.getByText(draft, { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(reader.getByText(prompt, { exact: true })).toHaveCount(0);
    await reader.screenshot({
      path: join(output, "reader-public.png"),
      animations: "disabled",
    });
    await writeFile(
      join(output, "receipt.json"),
      `${JSON.stringify({ threadId, widths, liveBody: draft, isPromptVisibleToReader: false }, null, 2)}\n`,
    );
  } catch (error) {
    await Promise.allSettled([
      author?.screenshot({ path: join(output, "author-failure.png") }),
      reader?.screenshot({ path: join(output, "reader-failure.png") }),
    ]);
    throw error;
  } finally {
    await browser?.close();
    stopEvents?.();
    if (endpoint) {
      endpoint.server.closeAllConnections();
      await new Promise((resolve) => endpoint.server.close(resolve));
    }
    if (serve) transport.server.off("request", serve).on("request", commands);
    await rm(directory, { recursive: true, force: true });
  }
}
