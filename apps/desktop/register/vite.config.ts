import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { bundleReport } from "../../../ops/compliance/modules.mjs";

export default defineConfig({
  base: "./",
  plugins: [tailwindcss(), bundleReport("register")],
  build: { outDir: "../dist/register", emptyOutDir: true },
});
