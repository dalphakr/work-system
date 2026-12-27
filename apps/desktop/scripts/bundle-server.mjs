import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import { recordModules } from "../../../ops/compliance/modules.mjs";

import { copyEmbeddedPostgres } from "./postgres-native.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const server = join(repo, "apps/server");
const db = join(repo, "packages/db");
const entry = join(server, "src/start.ts");

// Keep URL-relative migrations, role SQL and the validated catalog in the same
// relative positions as in the server source, even when esbuild combines JS.
const resourceUrls = {
  name: "server-resource-urls",
  setup(builder) {
    builder.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
      if (
        path === entry ||
        ![server, db].some((root) => path.startsWith(root + "/src/"))
      )
        return;
      const source = await readFile(path, "utf8");
      if (!source.includes("import.meta.url")) return;
      const { code } = await transform(source, {
        loader: "ts",
        define: { "import.meta.url": "resourceModuleUrl" },
      });
      const url = JSON.stringify(relative(dirname(entry), path));
      return {
        contents: `const resourceModuleUrl = new URL(${url}, import.meta.url).href;\n${code}`,
        resolveDir: dirname(path),
      };
    });
  },
};

export async function bundleServer(output, expectedCommit) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw Error("Build the embedded server on Apple Silicon.");
  const dist = join(server, "dist");
  const stamp = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
  const catalog = JSON.parse(
    await readFile(join(dist, "included-plugins/index.json"), "utf8"),
  );
  if (
    !/^[0-9a-f]{40}$/.test(expectedCommit) ||
    catalog.commit !== expectedCommit ||
    stamp.build !== expectedCommit.slice(0, 12) ||
    catalog.packages
      .map((p) => p.name)
      .sort()
      .join(",") !== "markdown,media,pdf,text-editor"
  )
    throw Error(
      "Build all included plugins for the same server revision first.",
    );
  const target = join(output, "apps/server/src/start.mjs");
  // Build only into a fresh destination. A partial bundle is never reusable.
  await mkdir(output);
  const result = await build({
    metafile: Boolean(process.env.WORK_SYSTEM_MODULE_REPORT),
    entryPoints: [entry],
    outfile: target,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.18",
    legalComments: "eof",
    banner: {
      js: 'import { createRequire as createServerRequire } from "node:module"; const require = createServerRequire(import.meta.url);',
    },
    external: [
      "@napi-rs/image",
      "@embedded-postgres/*",
      "libpg-query",
      "drizzle-kit/api",
      "bufferutil",
      "utf-8-validate",
      "pg-native",
    ],
    plugins: [resourceUrls],
  });
  if (result.metafile)
    recordModules("server", Object.keys(result.metafile.inputs));
  for (const folder of [
    "packages/db/sql",
    "packages/db/migrations",
    "apps/server/dist/release.json",
    "apps/server/dist/included-plugins",
  ])
    await cp(join(repo, folder), join(output, folder), { recursive: true });
  // The cloud Agent OAuth consent page that the server serves at
  // /oauth/consent with its /assets (P-271).
  execFileSync(
    "pnpm",
    [
      "--filter",
      "@work-system/web",
      "exec",
      "vite",
      "build",
      "--config",
      "vite.oauth.config.mjs",
      "--outDir",
      join(output, "apps/web/dist"),
    ],
    { cwd: repo, stdio: "inherit" },
  );
  await mkdir(join(output, "apps/web/dist/downloads"), { recursive: true });
  const deps = join(output, "node_modules");
  async function copyPackage(folder, name) {
    const source = await realpath(join(folder, name));
    await cp(source, join(deps, name), {
      recursive: true,
      verbatimSymlinks: true,
    });
    return dirname(source);
  }
  const pg = await realpath(join(db, "node_modules/embedded-postgres"));
  const postgres = "@embedded-postgres/darwin-arm64";
  await copyEmbeddedPostgres(join(dirname(pg), postgres), join(deps, postgres));
  const napi = await copyPackage(
    join(server, "node_modules"),
    "@napi-rs/image",
  );
  await copyPackage(dirname(napi), "@napi-rs/image-darwin-arm64");
  const parser = await copyPackage(join(db, "node_modules"), "libpg-query");
  await copyPackage(parser, "@pgsql/types");
  // The PostgreSQL schema snapshot API loads drizzle-orm dynamically.
  const kit = await realpath(join(db, "node_modules/drizzle-kit"));
  await mkdir(join(deps, "drizzle-kit"), { recursive: true });
  for (const file of ["api.mjs", "package.json"])
    await cp(join(kit, file), join(deps, "drizzle-kit", file));
  await copyPackage(join(db, "node_modules"), "drizzle-orm");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await bundleServer(resolve(process.argv[2]), process.argv[3]);
