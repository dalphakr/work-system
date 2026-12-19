import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Never include absolute checkout paths in the distributed report.
export function recordModules(label, paths) {
  const out = process.env.WORK_SYSTEM_MODULE_REPORT;
  if (!out) return;
  const known = new Set(
    JSON.parse(
      readFileSync(
        new URL("../../licenses/npm/components.json", import.meta.url),
        "utf8",
      ),
    ).map((x) => x.name + "@" + x.version),
  );
  const packages = new Set(),
    dirs = new Set();
  for (const input of paths) {
    if (!input.includes("node_modules/")) continue;
    const file = resolve(input.replace(/^\0/, "").split("?")[0]);
    const index = file.lastIndexOf("/node_modules/");
    if (index < 0) continue;
    const [first, second] = file.slice(index + 14).split("/");
    const name = first.startsWith("@") ? first + "/" + second : first;
    if (name === ".pnpm" || name.startsWith("@work-system/")) continue;
    const folder = join(file.slice(0, index), "node_modules", name);
    if (dirs.has(folder)) continue;
    dirs.add(folder);
    const metadata = join(folder, "package.json");
    if (!existsSync(metadata))
      throw Error("Unidentified bundle input: " + name);
    const pkg = JSON.parse(readFileSync(metadata, "utf8"));
    const id = pkg.name + "@" + pkg.version;
    if (!known.has(id))
      throw Error("Bundle dependency absent from notices: " + id);
    packages.add(id);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, label + ".json"),
    JSON.stringify([...packages].sort(), null, 2) + "\n",
  );
}

export function bundleReport(label) {
  return {
    name: "work-system-license-inventory",
    generateBundle(_options, output) {
      recordModules(
        label,
        Object.values(output).flatMap((x) =>
          x.type === "chunk" ? Object.keys(x.modules) : [],
        ),
      );
    },
  };
}
