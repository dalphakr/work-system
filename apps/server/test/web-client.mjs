import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { webClient } from "../src/web-client.ts";

test("old tabs can fetch lazy chunks for 24 hours across deployments", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-web-assets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = join(dir, "archive");
  const day = 86_400_000;
  let time = 0;
  async function release(build) {
    const root = join(dir, build);
    const assets = join(root, "assets");
    await mkdir(assets, { recursive: true });
    await writeFile(join(root, "index.html"), build);
    await writeFile(join(assets, `panel-${build}.js`), `export const build = "${build}";`);
    await writeFile(join(assets, "shared-ABCDEFGH.css"), "body {}");
    await writeFile(join(assets, "current-only.json"), build);
    return webClient(root, archive, () => time);
  }
  const first = "11111111";
  const oldPath = `/assets/panel-${first}.js`;
  const fresh = await release(first);
  const old = await (await fresh.request(oldPath)).text();
  time += 10 * day;
  await release("22222222");
  time += day / 2;
  const third = await release("33333333");
  const response = await third.request(oldPath);
  assert.match(response.headers.get("content-type"), /javascript/);
  assert.equal(await response.text(), old);
  assert.equal((await third.request(oldPath, { method: "HEAD" })).status, 200);
  assert.equal(await (await third.request("/thread/123")).text(), "33333333");
  assert.equal(await (await third.request("/assets/current-only.json")).text(), "33333333");
  assert.equal((await third.request("/assets/unknown.js")).status, 404);
  assert.equal((await third.request("/assets/inventory.json")).status, 404);

  time += day / 2;
  assert.equal((await third.request(oldPath)).status, 404);
  assert.equal((await third.request("/assets/panel-22222222.js")).status, 200);
  const fourth = await release("44444444");
  assert.equal((await fourth.request(oldPath)).status, 404);
  await assert.rejects(readFile(join(archive, oldPath)), { code: "ENOENT" });
  assert.equal((await fourth.request("/assets/shared-ABCDEFGH.css")).status, 200);
});
