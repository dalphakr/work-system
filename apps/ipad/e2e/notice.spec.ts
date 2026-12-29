import { expect, test } from "@playwright/test";
import { appNotice } from "../../server/src/app-notice.ts";

// Run the browser-facing handoff with its real Content-Security-Policy.
// HTTP omits the fragment even when the person opened a link to a reply.
test("Open Work System keeps a shared location on the server's canonical address", async ({
  page,
}) => {
  const origin = "https://workspace.example";
  const via = "https://shared.example";
  const notice = appNotice({
    address(c) {
      const url = new URL(c.req.url);
      return new URL(url.pathname + url.search, origin);
    },
    workspaceName: async () => "June production",
  });
  await page.route(via + "/**", async (route) => {
    const request = new URL(route.request().url());
    request.hash = "";
    const response = await notice.request(request.href);
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  });
  const open = page.getByRole("link", { name: "Open Work System" });
  const target = (path: string) =>
    "worksystem://open?url=" + encodeURIComponent(origin + path);
  const thread = "/#/thread/abc";
  await page.goto(via + thread);
  const scripts = page.locator("script");
  await expect(scripts).toHaveCount(1);
  const helper = await scripts.textContent();
  expect(helper).toBeTruthy();
  await expect(scripts).not.toHaveAttribute("src");
  await expect(open).toHaveAttribute("href", target(thread));
  await page.evaluate(() => {
    location.hash = "#/channel/sales";
  });
  await expect(open).toHaveAttribute("href", target("/#/channel/sales"));
  await page.evaluate(() => {
    location.hash = "#unrelated";
  });
  await expect(open).toHaveAttribute("href", target("/"));
  const document = "/projects/SUM/files/June%20brief.md?ref=main";
  for (const position of ["#L8-L19", "#page=3"]) {
    await page.goto(via + document + position);
    await expect(scripts).toHaveCount(1);
    expect(await scripts.textContent()).toBe(helper);
    await expect(open).toHaveAttribute("href", target(document + position));
  }
  for (const path of ["/invite/sample", "/reset/sample", "/threads/abc"]) {
    await page.goto(via + path + "#/channel/sales");
    await expect(scripts).toHaveCount(0);
    await expect(open).toHaveAttribute("href", target(path));
  }
  await expect(
    page.getByRole("link", { name: "Download for macOS" }),
  ).toHaveAttribute(
    "href",
    /releases\/latest\/download\/Work-System-macOS-arm64.dmg$/,
  );
});
