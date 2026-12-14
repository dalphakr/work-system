// Finds imports of packages that packages/ui/package.json does not declare.
// An undeclared import works in a full workspace install but breaks installs filtered to this
// package, such as the Storybook preview build. A relative import into another workspace
// package counts as using that package.
// Usage: node scripts/check-imports.mjs
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";

const packageRoot = join(import.meta.dirname, "..");
const workspaceRoot = resolve(packageRoot, "..", "..");
const scannedDirectories = ["src", ".storybook"];

const manifest = JSON.parse(
  readFileSync(join(packageRoot, "package.json"), "utf8"),
);
const declaredPackages = new Set([
  manifest.name,
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.devDependencies ?? {}),
  ...Object.keys(manifest.peerDependencies ?? {}),
]);
const builtins = new Set(builtinModules);

// Workspace package directories and their names, for relative imports that leave this package.
const workspacePackages = [];
for (const group of ["apps", "packages"]) {
  for (const name of readdirSync(join(workspaceRoot, group))) {
    const directory = join(workspaceRoot, group, name);
    const manifestPath = join(directory, "package.json");
    if (existsSync(manifestPath)) {
      const packageName = JSON.parse(readFileSync(manifestPath, "utf8")).name;
      workspacePackages.push({ directory, packageName });
    }
  }
}

const scriptImport =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
const styleImport = /@import\s+["']([^"']+)["']/g;

function listFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return listFiles(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

// "@scope/name/sub/path" -> "@scope/name", "name/sub" -> "name".
function packageNameOf(specifier) {
  const segments = specifier.split("/");
  return specifier.startsWith("@")
    ? segments.slice(0, 2).join("/")
    : segments[0];
}

function findProblem(file, specifier) {
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier);
    if (target.startsWith(packageRoot + sep)) return null;
    const owner = workspacePackages.find(({ directory }) =>
      target.startsWith(directory + sep),
    );
    if (!owner)
      return `imports "${specifier}" from outside any workspace package`;
    if (declaredPackages.has(owner.packageName)) return null;
    return `imports "${specifier}" from ${owner.packageName}, which package.json does not declare`;
  }
  if (specifier.startsWith("node:")) return null;
  const packageName = packageNameOf(specifier);
  if (builtins.has(packageName) || declaredPackages.has(packageName))
    return null;
  return `imports "${specifier}", but package.json does not declare ${packageName}`;
}

const findings = [];
for (const directory of scannedDirectories) {
  const root = join(packageRoot, directory);
  if (!existsSync(root)) continue;
  for (const file of listFiles(root)) {
    const pattern = file.endsWith(".css") ? styleImport : scriptImport;
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      for (const match of line.matchAll(pattern)) {
        const problem = findProblem(file, match[1]);
        if (problem)
          findings.push(
            `${relative(packageRoot, file)}:${index + 1} ${problem}`,
          );
      }
    });
  }
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  console.error(`\n${findings.length} import(s) of undeclared packages.`);
  process.exit(1);
}
console.log("Import check passed.");
