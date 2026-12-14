import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

// The opaque iframe loads a classic script without a cross-origin module grant.
export default defineConfig({
  publicDir: false,
  plugins: [tailwind()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "public/build/preview-widget",
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(
        new URL("./src/features/plugins/embed-widget.tsx", import.meta.url),
      ),
      name: "WorkSystemPreviewWidget",
      formats: ["iife"],
      fileName: () => "widget.js",
      cssFileName: "widget",
    },
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
    },
  },
});
