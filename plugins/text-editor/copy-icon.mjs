import { copyFile, mkdir } from "node:fs/promises";

const assets = new URL("dist/assets/", import.meta.url);
await mkdir(assets, { recursive: true });
await copyFile(
  new URL("assets/icon.svg", import.meta.url),
  new URL("icon.svg", assets),
);
