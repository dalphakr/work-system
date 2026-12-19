import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { build } from "vite";
import { bundleReport } from "../../ops/compliance/modules.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const pdf = dirname(
  createRequire(import.meta.url).resolve("pdfjs-dist/package.json"),
);
await mkdir(join(dist, "licenses"), { recursive: true });
await copyFile(join(root, "plugin.json"), join(dist, "plugin.json"));
await copyFile(join(pdf, "LICENSE"), join(dist, "licenses", "pdfjs.txt"));
// The sandbox cannot fetch host fonts. Vite inlines the UI stylesheet's
// WOFF2 files, so include the OFL notices in the same offline package.
const ui = createRequire(
  import.meta.resolve("@work-system/ui/styles/globals.css"),
);
for (const font of ["geist", "geist-mono"]) {
  await copyFile(
    ui.resolve(`@fontsource-variable/${font}/LICENSE`),
    join(dist, "licenses", `${font}.txt`),
  );
}
const ofl = await readFile(
  ui.resolve("@fontsource-variable/geist/LICENSE"),
  "utf8",
);
await writeFile(
  join(dist, "licenses", "pretendard.txt"),
  "Copyright (c) 2021 Kil Hyung-jin, with Reserved Font Name Pretendard.\n" +
    ofl.slice(ofl.indexOf("\n")),
);
const tables = {};
const decoders = {};
for (const [kind, folder] of [
  ["cMapUrl", "cmaps"],
  ["standardFontDataUrl", "standard_fonts"],
  ["wasmUrl", "wasm"],
]) {
  tables[kind] = {};
  for (const name of (await readdir(join(pdf, folder))).sort()) {
    const path = join(pdf, folder, name);
    if (name === "LICENSE_LIBERATION" || name.endsWith(".ttf")) continue;
    if (folder === "wasm" && name.endsWith("_nowasm_fallback.js")) {
      decoders[`ws-pdf:decoder/${name}`] =
        "data:text/javascript;base64," +
        (await readFile(path)).toString("base64");
    } else if (name.startsWith("LICENSE")) {
      await copyFile(path, join(dist, "licenses", `${folder}-${name}.txt`));
    } else if (/\.(?:bcmap|pfb)$/.test(name)) {
      tables[kind][name] = (await readFile(path)).toString("base64");
    }
  }
}
for (const entry of ["viewer", "global"]) {
  const result = await build({
    root,
    configFile: false,
    plugins: [tailwind(), bundleReport("pdf-" + entry)],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: {
        entry: join(root, `${entry}.tsx`),
        name: "WorkSystemPDF",
        formats: ["iife"],
      },
      rolldownOptions: {
        onwarn(warning, warn) {
          if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
        },
      },
    },
  });
  const parts = (Array.isArray(result) ? result : [result]).flatMap(
    (bundle) => bundle.output,
  );
  const script = parts.find((part) => part.type === "chunk" && part.isEntry);
  const css = parts.find(
    (part) => part.type === "asset" && part.fileName.endsWith(".css"),
  );
  if (!script || !css)
    throw Error("Missing PDF application script or stylesheet");
  const assets =
    entry === "viewer"
      ? `<script type="importmap">${JSON.stringify({ imports: decoders })}</script><script type="application/json" id="pdf-data">${JSON.stringify(tables)}</script>`
      : "";
  const scriptUrl =
    "data:text/javascript;base64," +
    Buffer.from(script.code).toString("base64");
  // Keep the inline fonts out of a second layer of base64 encoding.
  const sheet = Buffer.from(css.source)
    .toString("utf8")
    .replace(/<\/style/gi, "<\\/style");
  for (const mode of entry === "viewer" ? ["file", "preview"] : ["global"]) {
    await writeFile(
      join(dist, `${mode}.html`),
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PDF</title><style>${sheet}</style><body><main id="root" data-entry="${mode}"></main>${assets}<script src="${scriptUrl}"></script></body></html>`,
    );
  }
}
