import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime.ts";

async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check();
    if (value) return value;
    await wait(30);
  }
  assert.fail("Timed out waiting for fixture");
}

test("Sign in runs the harness login, keeps its failure, and Cancel stops the waiting command", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "harness sign in "));
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/sign-in-codex.mjs", import.meta.url),
  );
  process.env.WS_FIXTURE_SIGN_IN_ACCOUNT = join(dir, "account");
  process.env.WS_FIXTURE_SIGN_IN_PID = join(dir, "login.pid");
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const name of [
      "WORK_SYSTEM_LOCAL_DATA_DIR",
      "WORK_SYSTEM_CODEX_PATH",
      "WS_FIXTURE_SIGN_IN",
      "WS_FIXTURE_SIGN_IN_ACCOUNT",
      "WS_FIXTURE_SIGN_IN_PID",
    ])
      delete process.env[name];
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    serverOrigin: "https://fixture.invalid",
  });
  const inspect = () => rt.command("local.agent.inspect", { harness: "codex" });
  const signIn = () => rt.command("local.agent.signIn", { harness: "codex" });
  assert.equal((await inspect()).state, "signed_out");

  process.env.WS_FIXTURE_SIGN_IN = "fail";
  const failed = await signIn();
  assert.equal(failed.state, "signed_out");
  assert.equal(
    failed.signInError,
    "Error logging in: OAuth error: access_denied",
  );
  assert.equal((await inspect()).signInError, failed.signInError);

  process.env.WS_FIXTURE_SIGN_IN = "no-account";
  assert.equal(
    (await signIn()).signInError,
    "The sign-in ended without an account.",
  );

  process.env.WS_FIXTURE_SIGN_IN = "wait";
  const waiting = signIn();
  const shown = await until(async () => {
    const status = await inspect();
    return status.state === "signing_in" && status;
  });
  assert.equal(shown.signInError, undefined);
  const pid = Number(
    await until(() =>
      readFile(process.env.WS_FIXTURE_SIGN_IN_PID, "utf8").catch(() => ""),
    ),
  );
  const cancelled = await rt.command("local.agent.cancelSignIn", {
    harness: "codex",
  });
  assert.equal(cancelled.state, "signed_out");
  assert.equal(cancelled.signInError, undefined);
  assert.equal((await waiting).state, "signed_out");
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });

  process.env.WS_FIXTURE_SIGN_IN = "succeed";
  const ready = await signIn();
  assert.equal(ready.state, "ready");
  assert.equal(ready.account.email, "member@example.com");
  assert.equal(ready.signInError, undefined);
});
