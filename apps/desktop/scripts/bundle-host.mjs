import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Bundled CommonJS dependencies still require Node builtins from the ESM entry.
const nodeBanner = {
  js: 'import {createRequire as createBundleRequire} from "node:module";const require=createBundleRequire(import.meta.url);',
};

export async function bundleLocal(directory) {
  await build({
    entryPoints: [
      fileURLToPath(new URL("../../local/src/main.ts", import.meta.url)),
    ],
    outfile: join(directory, "local.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22.18",
    banner: nodeBanner,
    legalComments: "eof",
  });
}

export async function bundleHost(directory) {
  await build({
    entryPoints: [
      fileURLToPath(new URL("../native/host.mjs", import.meta.url)),
    ],
    outfile: join(directory, "host.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22.18",
    banner: nodeBanner,
    external: ["bufferutil", "utf-8-validate"],
    legalComments: "eof",
  });
  await copyFile(
    new URL(
      "../../web/src/features/plugins/sandbox-proxy.html",
      import.meta.url,
    ),
    join(directory, "plugin-proxy.html"),
  );
}
