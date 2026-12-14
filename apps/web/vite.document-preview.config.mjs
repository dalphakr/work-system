import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

// The embed frame loads this classic script only for .canvas and .base files.
export default defineConfig({
  publicDir: false,
  plugins: [tailwind()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "public/build/document-preview",
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(
        new URL("./src/features/plugins/document-preview.tsx", import.meta.url),
      ),
      name: "WorkSystemDocumentPreview",
      formats: ["iife"],
      fileName: () => "preview.js",
      cssFileName: "preview",
    },
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
    },
  },
});
