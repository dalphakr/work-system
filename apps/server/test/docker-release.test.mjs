import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { builtinExtensions } from "@work-system/plugin-runtime";
import { builtinIndex, readIncluded } from "../src/modules/plugins/included.ts";

const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const script = join(repo, "ops/build-server-release.mjs");

async function writePluginFixture(root) {
  for (const [name, extensions] of Object.entries(builtinExtensions)) {
    const dir = join(root, "plugins", name);
    const out = name === "media" ? dir : join(dir, "dist");
    await mkdir(out, { recursive: true });
    const screens = [
      ...["file", "preview"].map((type) => ({
        type,
        resource: `${type}.html`,
        extensions: [...extensions],
      })),
      { type: "global", resource: "global.html" },
    ];
    const manifest = {
      name,
      version: "0.1.0",
      description: `${name} fixture`,
      extensions: {
        "work-system": {
          fileTypes: extensions.map((extension) => ({
            name: extension,
            kind: "file",
            extension,
          })),
          screens,
        },
      },
    };
    await writeFile(join(out, "plugin.json"), JSON.stringify(manifest));
    for (const screen of ["file.html", "preview.html", "global.html"])
      await writeFile(
        join(out, screen),
        `<!doctype html><title>${name} ${screen}</title>\n`,
      );
    if (name === "pdf") {
      await mkdir(join(out, "licenses"), { recursive: true });
      await writeFile(join(out, "licenses", "pdfjs.txt"), "Apache-2.0\n");
    }
  }
}

test("docker release script packages gitless plugin catalog matching server validation", async (t) => {
  const work = await mkdtemp(join(tmpdir(), "ws-docker-release-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  await writePluginFixture(work);
  const dist = join(work, "apps/server/dist");

  // Omitting both version and commit is a clean no-op for plain docker build.
  execFileSync(process.execPath, [
    "--import",
    "tsx",
    script,
    "--root",
    work,
    "--skip-build",
  ]);
  await assert.rejects(stat(join(dist, "release.json")), { code: "ENOENT" });

  // Passing only one of version/commit must fail loudly.
  assert.throws(() =>
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        script,
        "--root",
        work,
        "--skip-build",
        "--version",
        "0.1.42",
      ],
      { stdio: "pipe" },
    ),
  );

  // Passing valid version and commit creates release.json + included-plugins
  // verified by the live server's builtinIndex() and readIncluded().
  const commit = "a".repeat(40);
  execFileSync(process.execPath, [
    "--import",
    "tsx",
    script,
    "--root",
    work,
    "--skip-build",
    "--version",
    "0.1.42",
    "--commit",
    commit,
  ]);

  const stamp = JSON.parse(await readFile(join(dist, "release.json"), "utf8"));
  assert.deepEqual(stamp, { version: "0.1.42", build: commit.slice(0, 12) });

  const catalogDir = join(dist, "included-plugins");
  const index = await builtinIndex(catalogDir);
  assert.ok(index);
  assert.equal(index.commit, commit);
  assert.deepEqual(index.packages.map((p) => p.name).sort(), [
    "markdown",
    "media",
    "pdf",
    "text-editor",
  ]);
  for (const pkg of index.packages) {
    const source = await readIncluded(pkg.name, catalogDir, pkg.treeSha);
    assert.equal(source.commitSha, commit);
    assert.equal(source.treeSha, pkg.treeSha);
  }

  // Cross-check nested directory tree hash against real `git write-tree`.
  const pdfDir = join(catalogDir, "pdf");
  const gitCheck = await mkdtemp(join(tmpdir(), "ws-docker-git-tree-"));
  t.after(() => rm(gitCheck, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet", gitCheck]);
  execFileSync("cp", ["-R", `${pdfDir}/.`, gitCheck]);
  execFileSync("git", ["-C", gitCheck, "add", "--force", "."]);
  const expectedPdfTree = execFileSync("git", ["-C", gitCheck, "write-tree"], {
    encoding: "utf8",
  }).trim();
  const pdfEntry = index.packages.find((p) => p.name === "pdf");
  assert.equal(pdfEntry?.treeSha, expectedPdfTree);
});

test("server Docker image, dockerignore, workspace allowBuilds and manual Actions workflow meet spec", async () => {
  const dockerfile = await readFile(join(repo, "Dockerfile"), "utf8");
  assert.match(dockerfile, /HOST=0\.0\.0\.0/);
  assert.match(dockerfile, /WORK_SYSTEM_DATA_DIR=\/data/);
  assert.doesNotMatch(dockerfile, /apps\/web\/dist\/downloads/);
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^EXPOSE 3000$/m);
  assert.match(dockerfile, /^HEALTHCHECK\b.*\/healthz/ms);
  assert.match(dockerfile, /@openai\/codex/);
  assert.match(
    dockerfile,
    /CMD \["\/usr\/bin\/python3", "-I", "\/app\/ops\/standalone-serve\.py"\]/,
  );
  const launcher = await readFile(
    join(repo, "ops/standalone-serve.py"),
    "utf8",
  );
  assert.match(launcher, /"node"|\/bin\/node"/);
  assert.match(launcher, /"--import", "tsx", "src\/start\.ts"/);

  const dockerignore = await readFile(join(repo, ".dockerignore"), "utf8");
  assert.match(dockerignore, /^\.git$/m);
  assert.match(dockerignore, /^\*\*\/node_modules$/m);
  assert.match(dockerignore, /^!apps\/desktop\/package\.json$/m);
  assert.match(dockerignore, /^!apps\/local\/package\.json$/m);
  assert.match(dockerignore, /^!apps\/web\/package\.json$/m);

  const workspace = await readFile(join(repo, "pnpm-workspace.yaml"), "utf8");
  assert.match(
    workspace,
    /"@embedded-postgres\/linux-x64@18\.7\.0-beta\.19": true/,
  );
  assert.match(
    workspace,
    /"@embedded-postgres\/linux-arm64@18\.7\.0-beta\.19": true/,
  );

  const workflow = await readFile(
    join(repo, ".github/workflows/server-docker.yml"),
    "utf8",
  );
  assert.match(workflow, /^on:\n\s+workflow_dispatch:\s*$/m);
  assert.doesNotMatch(workflow, /^\s+(?:push|pull_request|schedule):/m);
  assert.match(workflow, /runs-on:\s*ubuntu-latest/);
  assert.match(workflow, /docker build/);
  assert.match(workflow, /\/healthz/);
  assert.match(workflow, /Open this link in Work System on your Mac or iPad/);
  assert.match(workflow, /WORK_SYSTEM_TRUSTED_PROXIES/);
  assert.match(workflow, /plugin_unavailable/);

  const standaloneDoc = await readFile(
    join(repo, "ops/docker-standalone.md"),
    "utf8",
  );
  assert.match(standaloneDoc, /WORK_SYSTEM_PUBLIC_URL/);
  assert.match(standaloneDoc, /WORK_SYSTEM_TRUSTED_PROXIES/);
  assert.match(standaloneDoc, /DATABASE_URL/);
  assert.match(standaloneDoc, /\/healthz/);
  assert.match(standaloneDoc, /plugin_unavailable/);
  assert.match(standaloneDoc, /idle timeout/i);
  assert.match(standaloneDoc, /WebSocket/);
});
