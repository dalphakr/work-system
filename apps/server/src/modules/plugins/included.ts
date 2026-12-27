import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { builtinExtensions } from "@work-system/plugin-runtime";
import { pluginCommitSha, pluginName } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { invalid, prepare } from "./package.ts";

export const catalogDirectory = fileURLToPath(
  new URL("../../../dist/included-plugins", import.meta.url),
);
export const builtinNames = [
  "markdown",
  "media",
  "pdf",
  "text-editor",
] as const;
export const isBuiltinName = (name: string) =>
  builtinNames.some((n) => n === name);
export const isBuiltin = (plugin: { sourceType: string | null }) =>
  plugin.sourceType === "bundled";
const entry = z.object({
  name: pluginName,
  version: z.string().min(1),
  treeSha: pluginCommitSha,
});
const index = z.object({
  commit: pluginCommitSha,
  packages: z.array(entry),
  history: z
    .array(
      entry.pick({ name: true, treeSha: true }).extend({
        commit: pluginCommitSha,
        snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .optional(),
});
export async function includedIndex(directory = catalogDirectory) {
  let hasDirectory = false;
  try {
    const folder = await lstat(directory);
    hasDirectory = true;
    const file = join(directory, "index.json");
    if (!folder.isDirectory() || !(await lstat(file)).isFile())
      invalid("Invalid Included catalog.");
    const parsed = index.parse(JSON.parse(await readFile(file, "utf8")));
    if (
      new Set(parsed.packages.map((p) => p.name)).size !==
      parsed.packages.length
    )
      invalid("Duplicate Included name.");
    return parsed;
  } catch (error) {
    if (
      !hasDirectory &&
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return { commit: null, packages: [], history: undefined };
    if (error instanceof CommandError) throw error;
    invalid("Invalid bundled release catalog.");
  }
}
function unlessMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
}

const preparedMarker = new URL(
  "../../../../../.work-system-built",
  import.meta.url,
);
export async function builtinIndex(directory?: string) {
  const index = await includedIndex(directory);
  const stampPath = join(
    dirname(directory ?? catalogDirectory),
    "release.json",
  );
  const stamp = await readFile(stampPath, "utf8").catch(unlessMissing);
  if (!directory && stamp === undefined) {
    // The updater marks the release root, which survives losing all of server/dist.
    if (await lstat(preparedMarker).catch(unlessMissing))
      invalid("Missing release stamp in a prepared server build.");
    if (!index.commit) return undefined;
  }
  if (
    !index.commit ||
    index.packages.length !== builtinNames.length ||
    !builtinNames.every((name) =>
      index.packages.some((entry) => entry.name === name),
    )
  ) {
    invalid(
      "The server release must include Markdown, Media, PDF and Text Editor.",
    );
  }
  if (stamp !== undefined) {
    let build: unknown;
    try {
      build = JSON.parse(stamp)?.build;
    } catch {
      invalid("Invalid server release stamp.");
    }
    if (typeof build !== "string" || build !== index.commit.slice(0, 12))
      invalid("Bundled catalog does not match this server build.");
  }
  return index;
}
export async function readIncluded(
  name: string,
  directory = catalogDirectory,
  expectedHash?: string,
) {
  const { packages, commit } = await includedIndex(directory);
  const p = packages.find((item) => item.name === name);
  if (!p || !commit)
    throw new CommandError("not_found", "Included package not found.", 404);
  if (expectedHash && expectedHash !== p.treeSha)
    throw new CommandError(
      "revision_changed",
      "Inspect the new package before adding it.",
      409,
    );
  const root = join(directory, p.name);
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  let total = 0;
  const hash = (type: string, data: Buffer) =>
    createHash(p.treeSha.length === 40 ? "sha1" : "sha256")
      .update(`${type} ${data.length}\0`)
      .update(data)
      .digest();
  async function tree(prefix: string): Promise<Buffer> {
    const folder = join(root, prefix);
    if (!(await lstat(folder)).isDirectory())
      invalid("Included package directory is invalid.");
    const entries = await readdir(folder, { withFileTypes: true });
    const sortKey = (e: (typeof entries)[number]) =>
      Buffer.from(e.name + (e.isDirectory() ? "/" : ""));
    entries.sort((a, b) => sortKey(a).compare(sortKey(b)));
    const rows: Buffer[] = [];
    for (const e of entries) {
      const path = prefix ? `${prefix}/${e.name}` : e.name;
      if (!relativeFilePath.safeParse(path).success)
        invalid("Invalid Included package path.");
      let mode: string, digest: Buffer;
      if (e.isDirectory()) {
        mode = "40000";
        digest = await tree(path);
      } else {
        if (!e.isFile())
          invalid("Included package must contain regular files.");
        const f = await open(
          join(root, path),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          const stat = await f.stat();
          if (!stat.isFile() || total + stat.size > 100 * 1024 * 1024)
            invalid("Invalid or oversized Included file.");
          const bytes = await f.readFile();
          total += bytes.length;
          if (bytes.length !== stat.size)
            invalid("Included file changed during validation.");
          mode = stat.mode & 0o100 ? "100755" : "100644";
          digest = hash("blob", bytes);
          files.push({ path, bytes });
        } finally {
          await f.close();
        }
      }
      rows.push(Buffer.from(`${mode} ${e.name}\0`), digest);
    }
    return hash("tree", Buffer.concat(rows));
  }
  const digest = await tree("").catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? ""))
      invalid("Missing or invalid Included package file.");
    throw error;
  });
  if (digest.toString("hex") !== p.treeSha)
    invalid("Included package hash does not match its release.");
  let bundle: ReturnType<typeof prepare>;
  try {
    bundle = prepare(files);
  } catch (error) {
    if (error instanceof z.ZodError)
      invalid(
        error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(" "),
      );
    throw error;
  }
  const { metadata, server } = bundle;
  const key = builtinNames.find((key) => key === p.name);
  if (!key) invalid("Unknown bundled package.");
  const expected = builtinExtensions[key];
  if (
    server ||
    metadata.fileTypes.length !== expected.length ||
    !metadata.entrypoints.some((e) => e.type === "global")
  )
    invalid(`Incomplete bundled package: ${key}.`);
  for (const extension of expected) {
    if (
      !metadata.fileTypes.some(
        (f) => f.kind === "file" && f.extension === extension,
      ) ||
      !["file", "preview"].every((kind) =>
        metadata.entrypoints.some(
          (e) => e.type === kind && e.extensions.includes(extension),
        ),
      )
    )
      invalid(`Bundled ${key} requires File and Preview for .${extension}.`);
  }
  if (metadata.name !== p.name || metadata.version !== p.version)
    invalid("Included manifest does not match its release.");
  return {
    projectId: null,
    path: p.name,
    commitSha: commit,
    treeSha: p.treeSha,
    files,
  };
}
