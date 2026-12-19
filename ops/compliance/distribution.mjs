import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
export const publicNotices = [
  "LICENSE",
  "NOTICE",
  "THIRD-PARTY-NOTICES.txt",
  "sbom.cdx.json",
];
export const sourceArchive = "Work-System-Third-Party-Sources.tar.gz";
const fixed = ["LICENSE", "NOTICE", "TRADEMARK.md", "THIRD_PARTY_NOTICES.md"];
const read = (p) => readFile(join(root, p), "utf8");
const json = async (p) => JSON.parse(await read(p));

function component(kind, row) {
  const { name, version, source, scope, license, sha256 } = row;
  const type = kind === "native" ? "generic" : kind;
  const id =
    "pkg:" +
    type +
    "/" +
    name.split("/").map(encodeURIComponent).join("/") +
    "@" +
    encodeURIComponent(version);
  return {
    type: "library",
    name,
    version,
    "bom-ref": id,
    purl: id,
    scope:
      scope === "runtime"
        ? "required"
        : scope === "development"
          ? "excluded"
          : "optional",
    licenses: [{ expression: license }],
    externalReferences: [{ type: "distribution", url: source }],
    ...(sha256 ? { hashes: [{ alg: "SHA-256", content: sha256 }] } : {}),
    properties: [
      { name: "work-system:scope", value: scope },
      ...(row.modified
        ? [{ name: "work-system:modified", value: "true" }]
        : []),
    ],
  };
}

export async function distribution(out, version, commit) {
  await mkdir(out, { recursive: true });
  for (const file of fixed) await copyFile(join(root, file), join(out, file));
  await cp(join(root, "licenses"), join(out, "licenses"), { recursive: true });
  const components = [];
  const parts = [
    "Work System | Third-party software",
    "Includes build and optional dependencies. See licenses/README.md for scope and sources.",
    await read("NOTICE"),
    await read("THIRD_PARTY_NOTICES.md"),
    await read("licenses/README.md"),
  ];
  for (const kind of ["npm", "cargo", "native"]) {
    const dir = "licenses/" + kind;
    for (const row of await json(dir + "/components.json"))
      components.push(component(kind, row));
    const texts =
      kind === "native"
        ? (await readdir(join(root, dir)))
            .filter((f) => f !== "components.json")
            .sort()
        : ["notices.txt"];
    for (const file of texts)
      parts.push(dir + "/" + file, await read(dir + "/" + file));
  }
  for (const file of [
    "legacy/README.md",
    "legacy/libiconv-COPYING.LIB.txt",
    "legacy/libiconv-COPYING.txt",
  ])
    parts.push(await read("licenses/" + file));
  const identity =
    "pkg:github/dalphakr/work-system@" + encodeURIComponent(commit);
  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      component: {
        type: "application",
        name: "Work System",
        version,
        "bom-ref": identity,
        purl: identity,
        licenses: [{ expression: "Elastic-2.0" }],
        properties: [{ name: "work-system:revision", value: commit }],
      },
    },
    components,
  };
  if (
    !components.length ||
    new Set(components.map((c) => c["bom-ref"])).size !== components.length
  )
    throw Error("Invalid component inventory");
  await writeFile(
    join(out, "sbom.cdx.json"),
    JSON.stringify(sbom, null, 2) + "\n",
  );
  await writeFile(
    join(out, "THIRD-PARTY-NOTICES.txt"),
    parts.join("\n\n") + "\n",
  );
  await verifyDistribution(out, version, commit);
}
export async function verifyDistribution(out, version, commit) {
  for (const file of fixed) {
    if (
      !(await readFile(join(out, file))).equals(
        await readFile(join(root, file)),
      )
    )
      throw Error("Mismatched " + file);
  }
  const notices = await readFile(join(out, "THIRD-PARTY-NOTICES.txt"), "utf8");
  const sbom = JSON.parse(await readFile(join(out, "sbom.cdx.json"), "utf8"));
  if (
    sbom.metadata.component.version !== version ||
    sbom.metadata.component.properties[0].value !== commit
  )
    throw Error("SBOM release mismatch");
  let count = 0;
  for (const kind of ["npm", "cargo", "native"]) {
    const file = join("licenses", kind, "components.json");
    const rows = await json(file);
    if (
      !rows.length ||
      !(await readFile(join(out, file))).equals(
        await readFile(join(root, file)),
      )
    )
      throw Error("Missing package list: " + kind);
    for (const row of rows) {
      if (
        JSON.stringify(component(kind, row)) !==
        JSON.stringify(sbom.components[count++])
      )
        throw Error("SBOM package mismatch");
    }
    if (
      kind !== "native" &&
      !notices.includes(await read("licenses/" + kind + "/notices.txt"))
    )
      throw Error("Incomplete notices: " + kind);
  }
  if (
    sbom.components.length !== count ||
    !notices.includes(await read("THIRD_PARTY_NOTICES.md"))
  )
    throw Error("Stale release notices");
  for (const file of publicNotices)
    if (!(await stat(join(out, file))).size) throw Error("Empty " + file);
}

export async function hashFile(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [out, version, commit] = process.argv.slice(2);
  if (!out) throw Error("Provide a distribution directory");
  await distribution(
    resolve(out),
    version || "development",
    commit || "development",
  );
}
