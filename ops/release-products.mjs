import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { allTargets as publicProducts, repository } from "./release-assets.mjs";
import { releaseVersion } from "./release-version.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const mobile = {
  iphone: [
    "mobile",
    "Work-System-iPhone-Readers",
    "apps/mobile/ios/WorkSystem.xcodeproj/project.pbxproj",
  ],
  ipad: [
    "ipad",
    "Work-System-iPad",
    "apps/ipad/ios/WorkSystemPad.xcodeproj/project.pbxproj",
  ],
  android: [
    "mobile",
    "Work-System-Android-debug",
    "apps/mobile/android/app/build.gradle",
  ],
};
const products = [...publicProducts, ...Object.keys(mobile)];

export function selection(args) {
  const requested =
    args
      .find((arg) => arg.startsWith("--targets="))
      ?.slice(10)
      .split(",") ?? [];
  const modes = args.filter((arg) => !arg.startsWith("--targets="));
  const [mode = "--plan"] = modes;
  if (
    !requested.length ||
    new Set(requested).size !== requested.length ||
    requested.some((key) => !products.includes(key)) ||
    args.length !== 1 + modes.length ||
    modes.length > 1 ||
    !["--plan", "--stage", "--publish"].includes(mode)
  )
    throw Error(
      "Select one or more --targets=" +
        products.join(",") +
        " and one of --plan, --stage or --publish.",
    );
  return {
    mode,
    macAndServer: publicProducts.filter((key) => requested.includes(key)),
    testBuilds: Object.keys(mobile).filter((key) => requested.includes(key)),
  };
}

export function nativeVersion(source) {
  function one(re) {
    const values = new Set(Array.from(source.matchAll(re), (m) => m[1]));
    if (values.size !== 1)
      throw Error("Missing or inconsistent native versions.");
    return [...values][0];
  }
  return {
    version: one(
      /^\s*(?:MARKETING_VERSION|versionName)\s*=\s*['"]?(\d+\.\d+\.\d+)['"]?;?\s*$/gm,
    ),
    build: Number(
      one(
        /^\s*(?:CURRENT_PROJECT_VERSION|versionCode)\s*=\s*([1-9]\d*);?\s*$/gm,
      ),
    ),
  };
}

function gh(endpoint) {
  return JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "repos/" + repository + "/" + endpoint,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ),
  );
}

export function testedArtifact(key, sha, api = gh) {
  const [workflow, name] = mobile[key];
  const runs = api(
    "actions/workflows/" +
      workflow +
      ".yml/runs?branch=main&head_sha=" +
      sha +
      "&per_page=50",
  ).workflow_runs;
  for (const run of runs) {
    if (
      run.head_sha !== sha ||
      run.head_branch !== "main" ||
      run.head_repository?.full_name !== repository ||
      !["push", "workflow_dispatch"].includes(run.event) ||
      run.path !== ".github/workflows/" + workflow + ".yml" ||
      run.conclusion !== "success"
    )
      continue;
    const artifact = api(
      "actions/runs/" + run.id + "/artifacts?per_page=100",
    ).artifacts.find((a) => a.name === name && !a.expired);
    if (!artifact) continue;
    if (
      !Number.isSafeInteger(artifact.id) ||
      artifact.workflow_run?.head_sha !== sha ||
      artifact.workflow_run?.id !== run.id ||
      !/^sha256:[0-9a-f]{64}$/.test(artifact.digest)
    )
      throw Error("Unverified build for " + key);
    return {
      sha,
      branch: "main",
      event: run.event,
      workflow: run.path,
      run: run.id,
      name,
      id: artifact.id,
      digest: artifact.digest,
    };
  }
  throw Error(
    "No successful " +
      key +
      " build for " +
      sha +
      " on main. Check the existing " +
      workflow +
      " run.",
  );
}

// An Actions archive contains private test outputs, never public release files.
// Verify the outer digest before extracting only the expected device archive.
function stage(folder, key, record, version) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const dest = join(folder, key);
  const temp = dest + ".partial-" + process.pid;
  mkdirSync(temp, { mode: 0o700 });
  try {
    const outer = join(temp, record.name + "-CI.zip");
    const fd = openSync(outer, "wx", 0o600);
    try {
      execFileSync(
        "gh",
        [
          "api",
          "--hostname",
          "github.com",
          "repos/" + repository + "/actions/artifacts/" + record.id + "/zip",
        ],
        { stdio: ["ignore", fd, "inherit"] },
      );
    } finally {
      closeSync(fd);
    }
    const hash = (file) =>
      createHash("sha256").update(readFileSync(file)).digest("hex");
    if ("sha256:" + hash(outer) !== record.digest)
      throw Error("Actions archive digest mismatch for " + key);
    const expected = {
      iphone: "Work-System-iPhone-Device-Unsigned.zip",
      ipad: "Work-System-iPad-Device-Unsigned.zip",
      android: "app-debug.apk",
    }[key];
    const entries = execFileSync("unzip", ["-Z1", outer], {
      encoding: "utf8",
    }).split("\n");
    if (entries.filter((e) => e === expected).length !== 1)
      throw Error("Missing or duplicate " + expected);
    const file = join(temp, expected);
    const input = openSync(file, "wx", 0o600);
    try {
      execFileSync("unzip", ["-p", outer, expected], {
        stdio: ["ignore", input, "inherit"],
      });
    } finally {
      closeSync(input);
    }
    writeFileSync(
      join(temp, "receipt.json"),
      JSON.stringify(
        { ...record, ...version, zips: { [expected]: hash(file) } },
        null,
        2,
      ) + "\n",
    );
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main() {
  const { mode, macAndServer, testBuilds } = selection(process.argv.slice(2));
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const sha = git("rev-parse", "HEAD");
  const versions = Object.fromEntries(
    testBuilds.map((key) => [
      key,
      nativeVersion(git("show", sha + ":" + mobile[key][2])),
    ]),
  );
  const targets = Object.fromEntries(
    macAndServer.map((key) => [key, releaseVersion(root, sha, true)]),
  );
  console.log(
    JSON.stringify(
      { sha, mode, macAndServer: targets, internalTestOnly: versions },
      null,
      2,
    ),
  );
  if (mode === "--plan") return;
  if (git("status", "--porcelain") || gh("commits/main").sha !== sha)
    throw Error("Use a clean checkout of the current main commit.");
  const folder = join(
    process.env.WORK_SYSTEM_RELEASE_HOME || join(root, "dist", "releases"),
    "internal",
    sha,
  );
  for (const key of testBuilds) {
    stage(folder, key, testedArtifact(key, sha), versions[key]);
    console.log("Internal test input for", key, join(folder, key));
  }
  if (macAndServer.length)
    execFileSync(
      "pnpm",
      [
        "release:mac",
        mode === "--publish" ? mode : "--build-only",
        "--targets=" + macAndServer.join(","),
      ],
      { cwd: root, stdio: "inherit" },
    );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
