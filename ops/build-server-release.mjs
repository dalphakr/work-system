import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  builtinIndex,
  builtinNames,
  readIncluded,
} from "../apps/server/src/modules/plugins/included.ts";
import { prepare } from "../apps/server/src/modules/plugins/package.ts";
import { builtinExtensions } from "../packages/plugin-runtime/src/index.ts";

const compiled = new Map([
  ["markdown", "@work-system/markdown-screen"],
  ["pdf", "@work-system/pdf-screen"],
  ["text-editor", "@work-system/text-editor-screen"],
]);
const maxPackageBytes = 100 * 1024 * 1024;

function gitObjectHash(type, data) {
  return createHash("sha1")
    .update(`${type} ${data.length}\0`)
    .update(data)
    .digest();
}

async function readDirectoryTree(root) {
  const files = [];
  let total = 0;

  async function walk(prefix) {
    const folder = join(root, prefix);
    if (!(await lstat(folder)).isDirectory())
      throw new Error(`Expected package directory: ${folder}`);
    const entries = await readdir(folder, { withFileTypes: true });
    const sortKey = (entry) =>
      Buffer.from(entry.name + (entry.isDirectory() ? "/" : ""));
    entries.sort((a, b) => sortKey(a).compare(sortKey(b)));
    const rows = [];
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      let mode;
      let digest;
      if (entry.isDirectory()) {
        mode = "40000";
        digest = await walk(relativePath);
      } else {
        if (!entry.isFile())
          throw new Error(`Unsupported package entry: ${relativePath}`);
        const handle = await open(
          join(root, relativePath),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          const info = await handle.stat();
          if (!info.isFile())
            throw new Error(
              `Package entry is not a regular file: ${relativePath}`,
            );
          const bytes = await handle.readFile();
          total += bytes.length;
          if (total > maxPackageBytes)
            throw new Error(`Package exceeds 100 MB: ${root}`);
          const executable = (info.mode & 0o100) !== 0;
          mode = executable ? "100755" : "100644";
          digest = gitObjectHash("blob", bytes);
          files.push({
            path: relativePath,
            bytes,
            mode: executable ? 0o755 : 0o644,
          });
        } finally {
          await handle.close();
        }
      }
      rows.push(Buffer.from(`${mode} ${entry.name}\0`), digest);
    }
    return gitObjectHash("tree", Buffer.concat(rows));
  }

  const treeSha = (await walk("")).toString("hex");
  return { files, treeSha };
}

async function stagePackage(root, catalog, name, pnpm, skipBuild) {
  const workspacePackage = compiled.get(name);
  if (workspacePackage && !skipBuild) {
    await rm(join(root, "plugins", name, "dist"), {
      recursive: true,
      force: true,
    });
    execFileSync(
      pnpm,
      ["--filter", workspacePackage, "--fail-if-no-match", "build"],
      { cwd: root, stdio: "inherit" },
    );
  }
  const sourceDir = workspacePackage
    ? join(root, "plugins", name, "dist")
    : join(root, "plugins", name);
  const { files, treeSha } = await readDirectoryTree(sourceDir);
  const { metadata, server } = prepare(files);
  if (metadata.name !== name)
    throw new Error(`Expected plugin name ${name}, got ${metadata.name}`);
  if (server || !metadata.entrypoints.some((entry) => entry.type === "global"))
    throw new Error(`${name} must provide File, Preview and Global screens`);
  const expected = builtinExtensions[name];
  for (const ext of expected) {
    const declared = metadata.fileTypes.some(
      (fileType) => fileType.kind === "file" && fileType.extension === ext,
    );
    const supported = ["file", "preview"].every((kind) =>
      metadata.entrypoints.some(
        (entry) => entry.type === kind && entry.extensions.includes(ext),
      ),
    );
    if (!declared || !supported)
      throw new Error(`${name} must provide File and Preview for .${ext}`);
  }
  const folder = join(catalog, name);
  await mkdir(folder, { recursive: true });
  for (const file of files) {
    const destination = join(folder, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.bytes, { flag: "wx", mode: file.mode });
  }
  return { name: metadata.name, version: metadata.version, treeSha };
}

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    commit: { type: "string" },
    root: { type: "string" },
    pnpm: { type: "string" },
    "skip-build": { type: "boolean", default: false },
  },
});

const version = (
  values.version ??
  process.env.WORK_SYSTEM_RELEASE_VERSION ??
  ""
).trim();
const commit = (
  values.commit ??
  process.env.WORK_SYSTEM_RELEASE_COMMIT ??
  ""
).trim();

if (!version && !commit) {
  console.log(
    "Skipping server release metadata and bundled plugins (no version/commit provided).",
  );
  process.exit(0);
}
if (!/^\d+\.\d+\.\d+$/.test(version))
  throw new Error(`Invalid release version: ${version || "(empty)"}`);
if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))
  throw new Error(`Invalid release commit SHA: ${commit || "(empty)"}`);

const root = resolve(
  values.root ?? fileURLToPath(new URL("../", import.meta.url)),
);
const pnpm = values.pnpm ?? "pnpm";
const distDir = join(root, "apps/server/dist");
const catalogDestination = join(distDir, "included-plugins");
const stampDestination = join(distDir, "release.json");

await mkdir(distDir, { recursive: true });
const staging = await mkdtemp(join(distDir, ".staging-"));
try {
  const stagedCatalog = join(staging, "included-plugins");
  await mkdir(stagedCatalog);
  const packages = [];
  for (const name of builtinNames) {
    packages.push(
      await stagePackage(root, stagedCatalog, name, pnpm, values["skip-build"]),
    );
  }
  const index = { commit, packages };
  await writeFile(
    join(stagedCatalog, "index.json"),
    `${JSON.stringify(index)}\n`,
  );
  const stamp = { version, build: commit.slice(0, 12) };
  await writeFile(join(staging, "release.json"), `${JSON.stringify(stamp)}\n`);

  // Verify the staged artifacts with the exact live server validator.
  const validated = await builtinIndex(stagedCatalog);
  if (!validated) throw new Error("Failed to validate staged release catalog.");
  for (const pkg of validated.packages)
    await readIncluded(pkg.name, stagedCatalog, pkg.treeSha);

  await rm(catalogDestination, { recursive: true, force: true });
  await rename(stagedCatalog, catalogDestination);
  await rename(join(staging, "release.json"), stampDestination);
  console.log(
    `Built server release ${version} (${stamp.build}) with ${packages.map((p) => p.name).join(", ")}.`,
  );
} finally {
  await rm(staging, { recursive: true, force: true });
}
