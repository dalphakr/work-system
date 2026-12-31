import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { releaseIdentity } from "@work-system/protocol/account";
import { defineConfig, loadEnv } from "vite";
import { bundleReport } from "../../ops/compliance/modules.mjs";
import { speechAssets } from "../../ops/speech-assets.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
function git(...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, "VITE_WORK_SYSTEM_RELEASE_");
  const stamped =
    env.VITE_WORK_SYSTEM_RELEASE_VERSION || env.VITE_WORK_SYSTEM_RELEASE_BUILD;
  const release = releaseIdentity.parse(
    stamped
      ? {
          version: env.VITE_WORK_SYSTEM_RELEASE_VERSION,
          build: env.VITE_WORK_SYSTEM_RELEASE_BUILD,
        }
      : {
          version:
            git("rev-parse", "--is-shallow-repository") === "true"
              ? "0.1.0"
              : execFileSync(
                  process.execPath,
                  ["../../ops/release-version.mjs"],
                  { cwd: root, encoding: "utf8" },
                ).trim(),
          build: git("rev-parse", "HEAD").slice(0, 12),
        },
  );
  return {
    worker: { format: "es" },
    plugins: [speechAssets(), tailwindcss(), bundleReport("web")],
    define: {
      "import.meta.env.VITE_WORK_SYSTEM_RELEASE_VERSION": JSON.stringify(
        release.version,
      ),
      "import.meta.env.VITE_WORK_SYSTEM_RELEASE_BUILD": JSON.stringify(
        release.build,
      ),
    },
    build: {
      outDir: "dist",
      // The OAuth consent page for cloud Agents is its own page (P-271).
      rollupOptions: {
        input: {
          main: fileURLToPath(new URL("index.html", import.meta.url)),
          oauth: fileURLToPath(new URL("oauth.html", import.meta.url)),
        },
      },
    },
  };
});
