import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { z } from "zod";

const lifetime = 24 * 60 * 60 * 1000;
// Vite emits flat, content-hashed names inside dist/assets. Only these files
// can be shared between releases. In particular, never archive index.html.
const assetName = /^[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9]+$/;
const inventory = z.record(z.string().regex(assetName), z.number().nullable());

async function existingFiles(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw error;
  }
}

// A null deadline identifies an asset in the active release. Its 24 hours
// start when the next build stops shipping it, even after weeks of uptime.
export async function retainWebAssets(
  root: string,
  archive: string,
  now = Date.now(),
) {
  const assets = join(root, "assets");
  const files = (await existingFiles(assets)).filter(
    (file) => file.isFile() && assetName.test(file.name),
  );
  const deadlines = new Map<string, number | null>();
  if (!files.length) return deadlines;

  const blobs = join(archive, "assets");
  const manifest = join(archive, "inventory.json");
  await mkdir(blobs, { recursive: true });
  try {
    const previous = inventory.parse(
      JSON.parse(await readFile(manifest, "utf8")),
    );
    for (const [name, expires] of Object.entries(previous)) {
      if (expires === null || now < expires)
        deadlines.set(name, expires ?? now + lifetime);
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }

  const cached = await existingFiles(blobs);
  const available = new Set(cached.map((file) => file.name));
  for (const { name } of files) {
    if (!available.has(name)) {
      const staged = join(archive, "asset.tmp");
      await copyFile(join(assets, name), staged, constants.COPYFILE_FICLONE);
      await rename(staged, join(blobs, name));
    }
    deadlines.set(name, null);
  }
  await writeFile(
    join(archive, "inventory.tmp"),
    JSON.stringify(Object.fromEntries(deadlines)),
  );
  await rename(join(archive, "inventory.tmp"), manifest);
  for (const { name } of cached) {
    if (assetName.test(name) && !deadlines.has(name))
      await rm(join(blobs, name), { force: true });
  }
  return deadlines;
}

export async function webClient(root: string, archive: string, now = Date.now) {
  const app = new Hono();
  const deadlines = await retainWebAssets(root, archive, now());
  const current = serveStatic({ root });
  const retained = deadlines.size ? serveStatic({ root: archive }) : undefined;
  app.use("/assets/*", current);
  app.use("/assets/*", async (c, next) => {
    const name = c.req.path.slice("/assets/".length);
    const expires = deadlines.get(name);
    if (retained && expires != null && now() < expires)
      return retained(c, next);
    return c.notFound();
  });
  app.all("/assets/*", (c) => c.notFound());
  // Old releases linked installers into dist/downloads. Also block case
  // variants on case-insensitive volumes before the static file lookup.
  app.use("*", async (c, next) =>
    /^\/downloads(?:\/|$)/i.test(c.req.path) ? c.notFound() : current(c, next),
  );
  app.get("*", serveStatic({ root, path: "index.html" }));
  return app;
}
