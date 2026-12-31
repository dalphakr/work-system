import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { speechAssets } from "../../ops/speech-assets.mjs";

export default defineConfig({
  base: "./",
  worker: { format: "es" },
  plugins: [speechAssets(), tailwindcss()],
  build: {
    target: ["safari16.4", "chrome112"],
    assetsInlineLimit: 1024,
    sourcemap: false,
  },
});
