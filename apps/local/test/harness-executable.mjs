import assert from "node:assert/strict";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  claudeCompact,
  claudeFlags,
  claudeRewind,
  claudeTurn,
  inspectClaude,
} from "../src/claude.ts";
import {
  Codex,
  personalFeatureOverrides,
  readHarnessVersion,
} from "../src/codex.ts";
import { HarnessSignIn } from "../src/harness-sign-in.ts";
import { Runtime } from "../src/runtime.ts";

const invalid = { code: "invalid_executable" };
const reselect = { code: "not_found" };
const key = {
  memberId: "member",
  workspaceId: "ws",
  origin: "https://example.test",
};

/** @param {import("node:test").TestContext} t */
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws harness "));
  const chosen = join(dir, "Custom (local) CLI.mjs");
  const other = join(dir, "codex");
  const trace = join(dir, "other-started");
  await copyFile(
    new URL("./fixtures/sign-in-codex.mjs", import.meta.url),
    chosen,
  );
  await chmod(chosen, 0o700);
  await writeFile(
    other,
    `#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(trace)}, "started");
`,
    { mode: 0o700 },
  );
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "local"),
    WORK_SYSTEM_CODEX_PATH: "",
    WORK_SYSTEM_CLAUDE_PATH: other,
    WS_FIXTURE_SIGN_IN_ACCOUNT: join(dir, "account"),
    PATH: `${dir}:${process.env.PATH}`,
  };
  const saved = new Map(
    Object.keys(env).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, env);
  /** @type {Runtime[]} */
  const runtimes = [];
  const runtime = () => {
    const rt = new Runtime();
    runtimes.push(rt);
    return rt;
  };
  t.after(async () => {
    for (const rt of runtimes) rt.close();
    for (const [name, value] of saved)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    await rm(dir, { recursive: true, force: true });
  });
  const open = async (registration = key) => {
    const rt = runtime();
    const binding = await rt.parent({
      type: "bind",
      accountId: registration.memberId,
      workspaceId: registration.workspaceId,
      serverOrigin: registration.origin,
    });
    assert.ok(rt.agents && rt.projects);
    return {
      rt,
      binding,
      registry: rt.agents.executables,
      store: rt.projects.dir,
    };
  };
  return { dir, chosen, other, trace, runtime, open };
}

/** @param {Runtime} rt */
async function inspect(rt, extra = {}) {
  const result = await rt.command("local.agent.inspect", {
    harness: "codex",
    ...extra,
  });
  assert.ok(
    result &&
      typeof result === "object" &&
      "path" in result &&
      "state" in result,
  );
  assert.equal("binary" in result, false);
  return result;
}

/**
 * @param {Runtime} rt
 * @param {string} path
 */
function pick(rt, path) {
  return rt.parent({ type: "codexExecutable", requestId: "1", path });
}

test("legacy paths prompt for native reselection without running either the JSON path or PATH", async (t) => {
  const { chosen, other, dir, trace, open, runtime } = await fixture(t);
  await assert.rejects(pick(runtime(), chosen), { code: "account_required" });
  const { rt, binding, store } = await open();
  assert.ok("legacyAgentImport" in binding && binding.legacyAgentImport);
  const legacyDir = join(store, "harness-executables");
  await mkdir(legacyDir);
  const legacy = join(legacyDir, "codex.json");
  await writeFile(legacy, JSON.stringify(chosen), { mode: 0o600 });
  await assert.rejects(inspect(rt), reselect);
  await assert.rejects(
    rt.command("local.agent.signIn", { harness: "codex" }),
    reselect,
  );
  await assert.rejects(rt.command("local.codex.loginStart", {}), reselect);
  await assert.rejects(rt.command("codexExecutable", { path: other }));
  const agent = {
    harness: "codex",
    connectionId: binding.legacyAgentImport.codex,
    model: "fixture",
    alias: "QA",
    prefix: "QA",
    efforts: [],
    path: other,
    binary: { path: other },
  };
  await rt.parent({
    type: "importLegacyAgentRegistrations",
    key,
    legacyAgentImport: binding.legacyAgentImport,
    agents: [agent],
  });
  await assert.rejects(inspect(rt), reselect);
  for (const path of [
    dir,
    "codex",
    `${chosen} --version`,
    `${chosen}\n`,
    `${chosen}\0`,
  ])
    await assert.rejects(pick(rt, path), invalid);
  await chmod(chosen, 0o600);
  await assert.rejects(pick(rt, chosen), invalid);
  await chmod(chosen, 0o777);
  await assert.rejects(pick(rt, chosen), invalid);
  await chmod(chosen, 0o700);
  assert.deepEqual(await pick(rt, chosen), { ok: true });
  const status = await inspect(rt, {
    path: other,
    binary: { path: other },
  });
  assert.equal(status.state, "signed_out");
  assert.equal(status.path, chosen);
  assert.equal(await readFile(legacy, "utf8"), JSON.stringify(chosen));
  await rt.shutdown();
  const restarted = (await open()).rt;
  assert.equal((await inspect(restarted)).path, chosen);
  const next = join(dir, "Updated CLI.mjs");
  await rename(chosen, next);
  await assert.rejects(inspect(restarted), reselect);
  await pick(restarted, next);
  assert.equal((await inspect(restarted)).path, next);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
});

test("a native approval follows its registration through migration and a closed session cannot launch", async (t) => {
  const { open, runtime, chosen, other, dir } = await fixture(t);
  const { rt, registry } = await open();
  await pick(rt, chosen);
  const previous = await registry.resolve("codex");
  await rt.shutdown();
  assert.throws(() => new Codex(previous, dir), invalid);
  const maint = runtime();
  const migration = {
    oldKey: key,
    newOrigin: "https://new.example.test",
    migrationId: "move",
  };
  await maint.parent({ type: "prepareRegistrationMigration", ...migration });
  await maint.parent({ type: "finalizeRegistrationMigration", ...migration });
  const moved = (await open({ ...key, origin: migration.newOrigin })).rt;
  assert.equal((await inspect(moved)).path, chosen);
  const separate = await open({ ...key, memberId: "someone-else" });
  assert.equal((await separate.registry.resolve("codex")).path, other);
});

test("process entry points reject paths, copied handles, wrong harnesses and changed selections", async (t) => {
  const { dir, chosen, other, trace, open } = await fixture(t);
  const { rt, registry } = await open();
  await assert.rejects(
    rt.command("local.agent.inspect", { harness: "../codex" }),
  );
  await pick(rt, chosen);
  const codex = await registry.resolve("codex");
  const claude = await registry.resolve("claude");
  const signIn = new HarnessSignIn();
  // Simulate values arriving over JSON, including a serialization of a real grant.
  for (const value of JSON.parse(
    JSON.stringify([other, { path: other }, codex]),
  )) {
    assert.throws(() => new Codex(value, dir), invalid);
    assert.throws(() => signIn.run("codex", value, dir), invalid);
    await assert.rejects(readHarnessVersion(value, dir), invalid);
    await assert.rejects(
      personalFeatureOverrides(value, dir, new AbortController().signal),
      invalid,
    );
    await assert.rejects(claudeFlags(value), invalid);
    await assert.rejects(inspectClaude(value, dir), invalid);
    await assert.rejects(claudeRewind(value, dir, "s", "m", true), invalid);
    await assert.rejects(
      claudeCompact(value, dir, "s", null, () => {}),
      invalid,
    );
    assert.throws(
      () =>
        claudeTurn(value, dir, null, null, "test", undefined, undefined, "", {
          session: () => {},
          text: () => {},
          approval: () => {},
          confirmed: () => {},
          item: () => {},
          subagent: () => {},
          todos: () => {},
          finish: () => {},
        }),
      invalid,
    );
  }
  assert.throws(() => new Codex(claude, dir), invalid);
  assert.throws(() => signIn.run("claude", codex, dir), invalid);
  await assert.rejects(inspectClaude(codex, dir), invalid);
  await pick(rt, other);
  assert.throws(() => new Codex(codex, dir), invalid);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
});

test("a symlink retarget, replacement, in-place edit or lost execute bit invalidates the choice before launch", async (t) => {
  const { dir, chosen, other, trace, open } = await fixture(t);
  const { rt, registry } = await open();
  const alias = join(dir, "My harness");
  await symlink(chosen, alias);
  await pick(rt, alias);
  assert.equal((await inspect(rt)).path, alias);
  const before = await registry.resolve("codex");
  await rm(alias);
  await symlink(other, alias);
  assert.throws(() => new Codex(before, dir), invalid);
  await assert.rejects(inspect(rt), reselect);
  await pick(rt, chosen);
  const ready = await registry.resolve("codex");
  const replacement = join(dir, "replacement");
  await copyFile(other, replacement);
  await rename(replacement, chosen);
  await assert.rejects(
    personalFeatureOverrides(ready, dir, new AbortController().signal),
    invalid,
  );
  await assert.rejects(inspect(rt), reselect);
  await rt.parent({ type: "claudeExecutable", path: chosen });
  const old = await registry.resolve("claude");
  await writeFile(chosen, "// edited\n", { flag: "a" });
  await assert.rejects(claudeFlags(old), invalid);
  await assert.rejects(registry.resolve("claude"), reselect);
  await pick(rt, chosen);
  const last = await registry.resolve("codex");
  await chmod(chosen, 0o600);
  assert.throws(() => new HarnessSignIn().run("codex", last, dir), invalid);
  await assert.rejects(inspect(rt), reselect);
  await assert.rejects(readFile(trace), { code: "ENOENT" });
});
