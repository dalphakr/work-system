import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashFile, sourceArchive } from "./distribution.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const lightning = "1d680fa14e9a089c92dc0929f869d6757ae91c30";
export async function archiveSources(stage, output) {
  const dest = join(stage, "sources");
  await mkdir(dest);
  const artifacts = [
    [
      "https://ftp.gnu.org/gnu/libiconv/libiconv-1.19.tar.gz",
      "88dd96a8c0464eca144fc791ae60cd31cd8ee78321e67397e25fc095c4a19aa6",
    ],
    [
      "https://ftp.gnu.org/gnu/libiconv/libiconv-1.19.tar.gz.sig",
      "30374a9cf2846418fc34977eb2b92094c3edb76021d57de541699e2b5e32dc9b",
    ],
    [
      "https://codeload.github.com/parcel-bundler/lightningcss/tar.gz/" +
        lightning,
      "ab377f42f5aa2f7f85058408ab45dbd03caa65fe6c00f4fdc32b9611c4e51bb4",
      "lightningcss-" + lightning + ".tar.gz",
    ],
  ];
  const crates = JSON.parse(
    await readFile(join(repo, "licenses/cargo/components.json"), "utf8"),
  );
  for (const row of crates)
    if (row.license.includes("MPL-2.0"))
      artifacts.push([row.source, row.sha256]);
  const lines = [];
  for (const [url, digest, file = basename(url)] of artifacts) {
    if (!/^[a-zA-Z0-9._+-]+$/.test(file) || !url.startsWith("https://"))
      throw Error("Invalid source " + file);
    const path = join(dest, file);
    if (process.env.WORK_SYSTEM_SOURCE_CACHE)
      await copyFile(join(process.env.WORK_SYSTEM_SOURCE_CACHE, file), path);
    else
      execFileSync("curl", [
        "--disable",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        "180",
        "--retry",
        "3",
        "-fsSL",
        url,
        "-o",
        path,
      ]);
    if ((await hashFile(path)) !== digest)
      throw Error("Source checksum mismatch: " + file);
    lines.push(digest + "  " + file);
  }
  await writeFile(join(dest, "SHA256SUMS"), lines.join("\n") + "\n");
  await cp(join(repo, "licenses/legacy"), join(dest, "legacy"), {
    recursive: true,
  });
  await copyFile(join(repo, "licenses/README.md"), join(dest, "README.md"));
  execFileSync(
    "tar",
    ["-czf", join(output, sourceArchive), "-C", stage, "sources"],
    { env: { ...process.env, COPYFILE_DISABLE: "1" } },
  );
}
