import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    assert.match(html, /Open this link in Work System on your Mac or iPad\./);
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

test("only the static location helper runs on shared routes and file paths", async () => {
  const notice = appNotice(source);
  for (const path of ["/", "/projects/ABC/files/README.md?ref=main"]) {
    const result = await notice.request("https://s.example" + path);
    const page = await result.text();
    // Check the exact static block emitted by the template. Browser tests
    // inspect the parsed DOM on both shared and account routes.
    const parts = page.split("<script>");
    assert.equal(parts.length, 2);
    const [script, ...end] = parts[1].split("</script>");
    assert.equal(end.length, 1);
    assert.ok(script);
    const hash = createHash("sha256").update(script).digest("base64");
    const policy = result.headers.get("content-security-policy");
    assert.ok(policy.includes("script-src 'sha256-" + hash + "';"));
    assert.ok(policy.includes("default-src 'none'"));
    assert.doesNotMatch(script, /s\.example|ref=main/i);
  }
  for (const path of ["/invite/code", "/reset/code", "/threads/example"]) {
    const response = await notice.request("https://s.example" + path);
    assert.doesNotMatch(await response.text(), /<script/i);
  }
  const unavailable = appNotice({ ...source, address: () => null });
  assert.doesNotMatch(
    await (await unavailable.request("https://s.example/")).text(),
    /<script|worksystem:\/\//i,
  );
});
