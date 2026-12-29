import { expect } from "@playwright/test";
import { test } from "../../mobile/e2e/samples";
import { connect, tablet } from "./host";

test("Safari sends the approved form only to GitHub over HTTPS", async ({
  page,
  scenario,
  browser,
}) => {
  test.skip(!process.env.PAD_TEST_HOST, "Needs the iPad host");
  const device = await tablet(page);
  // New browser context with none of the workspace's cookies.
  const safari = await browser.newContext();
  try {
    await connect(page, scenario);
    const link = new URL(await device.testGitHubForm());
    expect(link.origin).toBe(device.origin);
    expect(link.search).toBe("");
    expect(link.pathname).toMatch(/^\/__ipad\/setup\/[a-f0-9]{64}$/);
    const key = decodeURIComponent(link.hash.slice(1));
    expect(Buffer.from(key, "base64").length).toBe(32);
    link.hash = "";
    const post = "https://github.com/settings/apps/new?state=" + "a".repeat(43);
    const tab = await safari.newPage();
    const requests: string[] = [];
    await safari.route("**/*", async (route) => {
      const req = route.request();
      requests.push(req.url());
      if (req.url() === link.href) return route.continue();
      if (req.url() === post)
        return route.fulfill({ contentType: "text/html", body: "Done" });
      return route.abort();
    });
    const form = tab.waitForRequest(post);
    const envelope = tab.waitForResponse(link.href);
    await tab.goto(link.href + "#" + key, { waitUntil: "commit" });
    const blob = await envelope;
    expect(blob.status()).toBe(200);
    const html = await blob.text();
    expect(html).not.toContain(key);
    expect(html).not.toContain(post);
    expect(html).not.toContain("Project 서울");
    expect(blob.headers()["cache-control"]).toContain("no-store");
    const req = await form;
    expect(req.method()).toBe("POST");
    expect(req.headers().referer).toBeUndefined();
    expect((await req.allHeaders()).cookie).toBeUndefined();
    expect(
      JSON.parse(
        new URLSearchParams(req.postData() ?? "").get("manifest") ?? "null",
      ),
    ).toEqual({ name: "Project 서울", url: "https://workspace.example" });
    await expect(tab.locator("body")).toHaveText("Done");
    expect(requests).toEqual([link.href, post]);
    const repeat = await safari.request.get(link.href);
    expect(repeat.ok()).toBe(false);
  } finally {
    await safari.close();
    await device.close();
  }
});
