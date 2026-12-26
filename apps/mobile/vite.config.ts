import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [tailwindcss()],
  build: {
    target: ["safari16.4", "chrome112"],
    assetsInlineLimit: 1024,
    sourcemap: false,
  },
});
