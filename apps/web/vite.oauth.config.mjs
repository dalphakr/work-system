import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Server images and the embedded server build only the cloud Agent OAuth
// consent page, the one browser page they serve besides the app notice (P-271).
export default defineConfig({
  publicDir: false,
  plugins: [tailwind()],
  build: {
    outDir: "dist",
    rollupOptions: {
      input: { oauth: fileURLToPath(new URL("oauth.html", import.meta.url)) },
    },
  },
});
