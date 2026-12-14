import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appNotice, installerPath } from "../src/app-notice.ts";

test("browsers get the app notice while installer downloads stay available", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ws-app-notice-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "downloads"));
  await writeFile(join(root, "downloads", "desktop-release.json"), "{}");
  await writeFile(join(root, "index.html"), "web client");
  let published = true;
  let downloadUrl;
  const notice = appNotice(root, {
    address: (c) => new URL(c.req.url),
    workspaceName: async () => "Acme <Team>",
    installerPublished: async () => published,
    get downloadUrl() {
      return downloadUrl;
    },
  });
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
    assert.ok(
      html.includes(`href="${installerPath}">Download for macOS`),
      path,
    );
    assert.doesNotMatch(html, /Ask your workspace admin/);
  }
  const release = await notice.request(
    "http://work.example/downloads/desktop-release.json",
  );
  assert.equal(release.status, 200);
  assert.equal(await release.text(), "{}");
  assert.equal(
    (await notice.request("http://work.example/downloads/missing.dmg")).status,
    404,
  );
  assert.equal(
    (await notice.request("http://work.example/", { method: "POST" })).status,
    404,
  );

  published = false;
  downloadUrl = new URL("https://files.example/work-system.dmg");
  const configured = await (
    await notice.request("http://work.example/")
  ).text();
  assert.ok(
    configured.includes(
      `href="https://files.example/work-system.dmg">Download for macOS`,
    ),
  );

  downloadUrl = undefined;
  const neither = await (await notice.request("http://work.example/")).text();
  assert.doesNotMatch(neither, /Download for macOS/);
  assert.match(neither, /Ask your workspace admin for the Work System app\./);
});
