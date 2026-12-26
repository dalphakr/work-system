import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const root = resolve(project, "../..");
const destination = join(project, "dist");
const pdf = dirname(
  createRequire(import.meta.url).resolve("pdfjs-dist/package.json"),
);
const notices = [];
for (const path of [
  "LICENSE",
  "NOTICE",
  "TRADEMARK.md",
  "THIRD_PARTY_NOTICES.md",
  "licenses/npm/notices.txt",
]) {
  notices.push(await readFile(join(root, path), "utf8"));
}
notices.push(await readFile(join(project, "NOTICES.md"), "utf8"));
for (const directory of ["cmaps", "standard_fonts", "wasm"]) {
  const target = join(destination, "pdf", directory);
  await mkdir(target, { recursive: true });
  for (const name of (await readdir(join(pdf, directory))).sort()) {
    const file = join(pdf, directory, name);
    if (name.startsWith("LICENSE"))
      notices.push(
        "PDF.js " +
          directory +
          " / " +
          name +
          "\n" +
          (await readFile(file, "utf8")),
      );
    else if (/\.(bcmap|ttf|pfb|wasm)$/.test(name))
      await copyFile(file, join(target, name));
  }
}
await writeFile(join(destination, "notices.txt"), notices.join("\n\n"));
