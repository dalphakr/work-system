import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  builtinNames,
  includedIndex,
  readIncluded,
} from "../apps/server/src/modules/plugins/included.ts";
import { prepare } from "../apps/server/src/modules/plugins/package.ts";

const release = resolve(
  process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)),
);
const pnpm = process.argv[3] ?? "pnpm";
const destination = join(release, "apps/server/dist/included-plugins");
const extensions = {
  markdown: ["md", "markdown"],
  media:
    "png jpg jpeg gif webp svg avif bmp ico mp4 mov webm m4v mp3 wav m4a ogg flac".split(
      " ",
    ),
  pdf: ["pdf"],
};
const compiled = new Map([
  ["markdown", "@work-system/markdown-screen"],
  ["pdf", "@work-system/pdf-screen"],
]);
const maxPackageBytes = 100 * 1024 * 1024;
function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    maxBuffer: maxPackageBytes,
  });
}
function entries(cwd, tree, recursive = false) {
  return git(cwd, "ls-tree", "-z", ...(recursive ? ["-r"] : []), tree)
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const tab = record.indexOf("\t");
      const [mode, type, oid] = record.slice(0, tab).split(" ");
      return { mode, type, oid, path: record.slice(tab + 1) };
    });
}

async function buildTree(checkout, directory, name) {
  const path = `plugins/${directory}`;
  const manifest = JSON.parse(
    await readFile(join(checkout, path, "package.json"), "utf8"),
  );
  if (manifest.name !== name || !manifest.scripts?.build)
    throw Error(`Missing build for ${name} at ${path}`);
  const dist = `${path}/dist`;
  // Only the disposable checkout is modified. Previously built output cannot enter the release.
  await rm(join(checkout, dist), { recursive: true, force: true });
  execFileSync(pnpm, ["--filter", name, "--fail-if-no-match", "build"], {
    cwd: checkout,
    stdio: "inherit",
  });
  git(
    checkout,
    "-c",
    "core.autocrlf=false",
    "add",
    "--force",
    "--all",
    "--",
    dist,
  );
  return git(checkout, "write-tree", `--prefix=${dist}/`).toString().trim();
}

async function stagePackage(checkout, catalog, entry) {
  const name = compiled.get(entry.path);
  const treeSha = name
    ? await buildTree(checkout, entry.path, name)
    : entry.oid;
  const files = [];
  let total = 0;
  for (const file of entries(checkout, treeSha, true)) {
    if (file.mode !== "100644" && file.mode !== "100755")
      throw Error(`Unsupported package entry: ${entry.path}/${file.path}`);
    const bytes = git(checkout, "cat-file", "blob", file.oid);
    total += bytes.length;
    if (total > maxPackageBytes)
      throw Error(`Package exceeds 100 MB: ${entry.path}`);
    if (
      name &&
      !bytes.equals(
        await readFile(
          join(checkout, "plugins", entry.path, "dist", file.path),
        ),
      )
    )
      throw Error(
        `Git and emitted bytes differ for ${entry.path}/${file.path}`,
      );
    files.push({
      path: file.path,
      bytes,
      mode: file.mode === "100755" ? 0o755 : 0o644,
    });
  }
  const { metadata, server } = prepare(files);
  if (metadata.name !== entry.path)
    throw Error(`Expected plugin name ${entry.path}`);
  if (server || !metadata.entrypoints.some((e) => e.type === "global"))
    throw Error(`${entry.path} must provide File, Preview and Global screens`);
  if (
    metadata.fileTypes.some(
      (f) => f.kind !== "file" || !extensions[entry.path].includes(f.extension),
    )
  )
    throw Error(`Unexpected file type for ${entry.path}`);
  for (const ext of extensions[entry.path]) {
    const file = metadata.fileTypes.some(
      (f) => f.kind === "file" && f.extension === ext,
    );
    const supported = ["file", "preview"].every((kind) =>
      metadata.entrypoints.some(
        (e) => e.type === kind && e.extensions.includes(ext),
      ),
    );
    if (!file || !supported)
      throw Error(`${entry.path} must provide File and Preview for .${ext}`);
  }
  const folder = join(catalog, metadata.name);
  await mkdir(folder);
  for (const file of files) {
    const path = join(folder, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.bytes, { flag: "wx", mode: file.mode });
  }
  return { name: metadata.name, version: metadata.version, treeSha };
}

const commit = git(release, "rev-parse", "--verify", "HEAD^{commit}")
  .toString()
  .trim();
const packages = entries(release, `${commit}:plugins`).filter(
  (entry) => entry.type === "tree" && builtinNames.includes(entry.path),
);
const missing = builtinNames.filter(
  (dir) => !packages.some((entry) => entry.path === dir),
);
if (missing.length)
  throw Error(`Missing included plugins at ${commit}: ${missing.join(", ")}`);

// Match the server's sorted JSON array of [path, base64] without retaining a second copy.
function snapshotHash(files) {
  const bytes = new Map(files.map((file) => [file.path, file.bytes]));
  const digest = createHash("sha256").update("[");
  let delimiter = "";
  for (const path of [...bytes.keys()].sort()) {
    digest
      .update(delimiter)
      .update(
        JSON.stringify([path, Buffer.from(bytes.get(path)).toString("base64")]),
      );
    delimiter = ",";
  }
  return digest.update("]").digest("hex");
}

async function previousHistory(args) {
  if (args.length % 2)
    throw Error("Expected a deployed commit and catalog path");
  const known = new Map();
  function remember(entry) {
    if (!builtinNames.includes(entry.name)) return;
    const key = JSON.stringify([entry.commit, entry.name]);
    const prior = known.get(key);
    if (
      prior &&
      (prior.treeSha !== entry.treeSha ||
        prior.snapshotSha256 !== entry.snapshotSha256)
    )
      throw Error(
        `Conflicting deployed snapshot for ${entry.name} at ${entry.commit}`,
      );
    known.set(key, entry);
  }
  for (let i = 0; i < args.length; i += 2) {
    const [deployedCommit, directory] = args.slice(i, i + 2);
    const index = await includedIndex(directory);
    if (index.commit !== deployedCommit)
      throw Error("Deployed catalog commit mismatch");
    for (const entry of index.history ?? []) remember(entry);
    for (const { name, treeSha } of index.packages) {
      if (!builtinNames.includes(name)) continue;
      const source = await readIncluded(name, directory, treeSha);
      if (source.commitSha !== deployedCommit)
        throw Error("Deployed catalog changed");
      remember({
        name,
        treeSha,
        commit: deployedCommit,
        snapshotSha256: snapshotHash(source.files),
      });
    }
  }
  return [...known.values()];
}

await mkdir(dirname(destination), { recursive: true });
const staging = await mkdtemp(`${destination}.tmp-`);
try {
  const checkout = join(staging, "source");
  const catalog = join(staging, "catalog");
  execFileSync("git", [
    "clone",
    "--local",
    "--no-checkout",
    "--",
    release,
    checkout,
  ]);
  git(checkout, "checkout", "--quiet", "--detach", commit);
  const filters = [...compiled.values()].flatMap((name) => [
    "--filter",
    `${name}...`,
  ]);
  execFileSync(pnpm, [...filters, "install", "--frozen-lockfile"], {
    cwd: checkout,
    stdio: "inherit",
  });
  await mkdir(catalog);
  const index = {
    commit,
    packages: [],
    history: await previousHistory(process.argv.slice(4)),
  };
  for (const entry of packages)
    index.packages.push(await stagePackage(checkout, catalog, entry));
  await writeFile(join(catalog, "index.json"), `${JSON.stringify(index)}\n`);
  // Verify the staged files with the same parser and Git hash check the live server uses.
  for (const p of index.packages)
    await readIncluded(p.name, catalog, p.treeSha);
  try {
    await rename(catalog, destination);
  } catch (error) {
    if (!["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
    const sameIndex = (await readFile(join(destination, "index.json"))).equals(
      await readFile(join(catalog, "index.json")),
    );
    if (!sameIndex) throw Error("A different Included catalog already exists");
    for (const entry of index.packages)
      await readIncluded(entry.name, destination, entry.treeSha);
  }
  console.log(
    `Packaged ${index.packages.map((p) => p.name).join(", ")} at ${commit}`,
  );
} finally {
  await rm(staging, { recursive: true, force: true });
}
