import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { build } from "vite";
import { bundleReport } from "../../ops/compliance/modules.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
async function bundle(entry) {
  const result = await build({
    root,
    configFile: false,
    plugins: [tailwind(), bundleReport("markdown-" + entry)],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    esbuild: { jsx: "automatic" },
    build: {
      write: false,
      rolldownOptions: {
        onwarn(warning, warn) {
          if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
        },
      },
      lib: { entry, name: "WorkSystemMarkdown", formats: ["iife"] },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(
    (bundle) => bundle.output,
  );
  const script = outputs.find((part) => part.type === "chunk" && part.isEntry);
  const style = outputs.find(
    (part) => part.type === "asset" && part.fileName.endsWith(".css"),
  );
  if (!script || typeof style?.source !== "string")
    throw new Error(`Expected one script and one stylesheet for ${entry}.`);
  return {
    script: Buffer.from(script.code).toString("base64"),
    style: Buffer.from(style.source).toString("base64"),
  };
}

const dist = new URL("dist/", import.meta.url);
const html = (mode, bundle) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Markdown</title>
<link rel="stylesheet" href="data:text/css;base64,${bundle.style}">
<body>
<div id="root" data-mode="${mode}"></div>
<script src="data:text/javascript;base64,${bundle.script}"></script>
</body>
</html>
`;
const viewer = await bundle("viewer.tsx");
const global = await bundle("global.tsx");
await mkdir(dist, { recursive: true });
await copyFile(
  new URL("plugin.json", import.meta.url),
  new URL("plugin.json", dist),
);
await Promise.all([
  writeFile(new URL("viewer.html", dist), html("file", viewer)),
  writeFile(new URL("preview.html", dist), html("preview", viewer)),
  writeFile(new URL("global.html", dist), html("global", global)),
]);
