import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { build } from "vite";
import { bundleReport } from "../../ops/compliance/modules.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "dist");
const monaco = dirname(
  fileURLToPath(import.meta.resolve("monaco-editor/editor")),
);
await mkdir(join(dist, "licenses"), { recursive: true });
await copyFile(join(root, "plugin.json"), join(dist, "plugin.json"));
for (const name of ["LICENSE", "ThirdPartyNotices.txt"]) {
  await copyFile(
    join(monaco, "../..", name),
    join(dist, "licenses", `monaco-${name}`),
  );
}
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
for (const entry of ["viewer", "global"]) {
  const result = await build({
    root,
    configFile: false,
    plugins: [tailwind(), bundleReport(`text-editor-${entry}`)],
    // The sandbox has no module base URL or workers. No language
    // service is registered, even for TypeScript or JSON.
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.url": "undefined",
    },
    build: {
      write: false,
      lib: {
        entry: join(root, `${entry}.tsx`),
        name: "WorkSystemTextEditor",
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
    throw Error("Missing Text Editor application script or stylesheet");
  if (
    parts.some((part) => part !== script && part !== css) ||
    script.imports.length ||
    script.dynamicImports.length
  )
    throw Error("Text Editor requires a self-contained script and stylesheet.");
  // WebKit pays a large cold-start cost when the entire Monaco bundle is
  // the script URL. Install the exact bundled source as an inline classic
  // script. Quoting it keeps HTML grammar literals out of the HTML parser.
  const loader =
    entry === "viewer"
      ? `<script>{const script=document.createElement("script");script.textContent=${JSON.stringify(script.code).replaceAll("<", "\\u003c")};document.currentScript.replaceWith(script)}</script>`
      : `<script src="data:text/javascript;base64,${Buffer.from(script.code).toString("base64")}"></script>`;
  // Keep the inline fonts out of a second layer of base64 encoding.
  const sheet = Buffer.from(css.source)
    .toString("utf8")
    .replace(/<\/style/gi, "<\\/style");
  for (const mode of entry === "viewer" ? ["file", "preview"] : ["global"]) {
    await writeFile(
      join(dist, `${mode}.html`),
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Text Editor</title><style>${sheet}</style><body><main id="root" data-entry="${mode}"></main>${loader}</body></html>`,
    );
  }
}
