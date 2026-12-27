import assert from "node:assert/strict";
import { test } from "node:test";
import { appNotice } from "../src/app-notice.ts";

const official =
  "https://github.com/dalphakr/work-system/releases/latest/download/Work-System-macOS-arm64.dmg";
const source = {
  address: (c) => new URL(c.req.url),
  workspaceName: async () => "Acme <Team>",
};

test("browsers get the app notice and the official GitHub installer link by default", async () => {
  const notice = appNotice(source);
  for (const path of [
    "/",
    "/invite/token-1?x=1",
    "/reset/token-2",
    "/threads/abc",
    "/index.html",
    "/assets/app.js",
  ]) {
    const response = await notice.request(`http://work.example${path}`);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const html = await response.text();
    assert.match(html, /Acme &lt;Team&gt;/);
    assert.match(html, /<p class="address">http:\/\/work\.example<\/p>/);
    assert.match(
      html,
      /Work System is a desktop app\. Open this link in the app, or download it first\./,
    );
    const open = `worksystem://open?url=${encodeURIComponent(`http://work.example${path}`)}`;
    assert.ok(html.includes(`href="${open.replaceAll("&", "&amp;")}"`), path);
    assert.ok(html.includes(`href="${official}">Download for macOS`), path);
    assert.doesNotMatch(html, /Ask your workspace admin/);
  }
  assert.equal(
    (await notice.request("http://work.example/", { method: "POST" })).status,
    404,
  );
});

test("only external HTTPS links without credentials override the manual download", async () => {
  const url = "https://files.example/work-system.dmg?x=1&y=2&z=3";
  const notice = appNotice({ ...source, downloadUrl: url });
  const html = await (await notice.request("https://work.example/")).text();
  assert.ok(
    html.includes(
      'href="https://files.example/work-system.dmg?x=1&amp;y=2&amp;z=3">Download for macOS',
    ),
  );

  for (const downloadUrl of [
    "",
    "/downloads/Work-System-macOS-arm64.dmg",
    "https://work.example/downloads/Work-System-macOS-arm64.dmg",
    "http://files.example/work-system.dmg",
    "https://user:password@files.example/work-system.dmg",
    "javascript:alert(1)",
  ]) {
    const app = appNotice({ ...source, downloadUrl });
    const response = await app.request("https://work.example/");
    assert.ok(
      (await response.text()).includes(`href="${official}"`),
      downloadUrl,
    );
  }
});
