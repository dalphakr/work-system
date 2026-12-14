// Compares the Tailwind classes of src/components/ui with the shadcn base-nova registry source.
// Outside the differences recorded in the vault's "shadcn base-nova와 Figma 라이브러리 차이" document
// and 02 기초 토큰, the components follow the original. shadcn-differences.json lists those allowed
// differences per component, and shadcn-base-nova.json keeps the registry classes the comparison uses.
//
// Usage:
//   pnpm compare:shadcn [component ...]   prints the classes only the original has (-) and only ours has (+)
//   pnpm check:shadcn                     fails when a difference is missing from shadcn-differences.json
//   pnpm compare:shadcn --refresh         downloads the current registry into shadcn-base-nova.json
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const componentDirectory = new URL("../src/components/ui/", import.meta.url);
const snapshotFile = new URL("./shadcn-base-nova.json", import.meta.url);
const differencesFile = new URL("./shadcn-differences.json", import.meta.url);
const registryUrl = "https://ui.shadcn.com/r/styles/base-nova";

const flags = process.argv
  .slice(2)
  .filter((argument) => argument.startsWith("--"));
const requested = process.argv
  .slice(2)
  .filter((argument) => !argument.startsWith("--"));
const components = readdirSync(componentDirectory)
  .filter((file) => file.endsWith(".tsx") && !file.endsWith(".stories.tsx"))
  .map((file) => file.replace(/\.tsx$/, ""))
  .filter((name) => requested.length === 0 || requested.includes(name));

function classTokens(source) {
  const tokens = new Set();
  // The registry source has no semicolons, so an import ends at its module string.
  const withoutImports = source.replace(/^import[^"']*["'][^"']+["'];?/gm, "");
  for (const match of withoutImports.matchAll(/"([^"\n]*)"|`([^`]*)`/g)) {
    for (const token of (match[1] ?? match[2]).split(/\s+/)) {
      const looksLikeClass =
        token.length > 1 &&
        /[-:[]/.test(token) &&
        !token.startsWith("@") &&
        !token.startsWith("cn-");
      if (looksLikeClass) tokens.add(token);
    }
  }
  return tokens;
}

if (flags.includes("--refresh")) {
  const snapshot = {
    source: registryUrl,
    fetchedAt: new Date().toISOString().slice(0, 10),
    components: {},
  };
  for (const name of components) {
    const response = await fetch(registryUrl + "/" + name + ".json");
    if (!response.ok) {
      snapshot.components[name] = null;
      continue;
    }
    const item = await response.json();
    const file = item.files.find((entry) =>
      entry.path.endsWith("/" + name + ".tsx"),
    );
    snapshot.components[name] = [...classTokens(file.content)].sort();
  }
  writeFileSync(snapshotFile, JSON.stringify(snapshot, null, 2) + "\n");
  console.log(
    "Saved " +
      Object.keys(snapshot.components).length +
      " components from " +
      registryUrl,
  );
  process.exit(0);
}

const snapshot = JSON.parse(readFileSync(snapshotFile, "utf8"));
const differences = JSON.parse(readFileSync(differencesFile, "utf8"));
const checking = flags.includes("--check");
const unexpected = [];

for (const name of components) {
  const originalClasses = snapshot.components[name];
  if (!originalClasses) {
    if (!checking) console.log("## " + name + ": not in the registry");
    continue;
  }
  const original = new Set(originalClasses);
  const ours = classTokens(
    readFileSync(new URL(name + ".tsx", componentDirectory), "utf8"),
  );
  const onlyOriginal = [...original].filter((token) => !ours.has(token));
  const onlyOurs = [...ours].filter((token) => !original.has(token));
  if (!checking) {
    const summary =
      onlyOriginal.length === 0 && onlyOurs.length === 0 ? ": same" : "";
    console.log("## " + name + summary);
    if (summary === "")
      console.log("- " + onlyOriginal.join(" ") + "\n+ " + onlyOurs.join(" "));
    continue;
  }
  const allowed = differences[name] ?? { originalOnly: [], oursOnly: [] };
  const missing = onlyOriginal.filter(
    (token) => !allowed.originalOnly.includes(token),
  );
  const added = onlyOurs.filter((token) => !allowed.oursOnly.includes(token));
  if (missing.length > 0 || added.length > 0)
    unexpected.push({ name, missing, added });
}

if (checking) {
  if (unexpected.length === 0) {
    console.log("check:shadcn: every difference from base-nova is recorded");
    process.exit(0);
  }
  console.error(
    "check:shadcn: these classes differ from shadcn base-nova without a recorded reason.",
  );
  for (const { name, missing, added } of unexpected) {
    console.error("## " + name);
    if (missing.length > 0)
      console.error("- original only: " + missing.join(" "));
    if (added.length > 0) console.error("+ ours only: " + added.join(" "));
  }
  console.error(
    "Follow the original, or record the difference in the vault's difference document and in scripts/shadcn-differences.json.",
  );
  process.exit(1);
}
