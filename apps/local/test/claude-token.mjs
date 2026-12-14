import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { claudeTurn } from "../src/claude.ts";
import { HarnessExecutables } from "../src/harness-executable.ts";

test("Claude receives separate API key and MCP credentials for a direct model", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws claude token "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fake = join(dir, "claude");
  const apiKey = "fixture-anthropic-key";
  const auth = process.env.ANTHROPIC_AUTH_TOKEN;
  process.env.ANTHROPIC_AUTH_TOKEN = "fixture-previous-login";
  t.after(() => {
    if (auth === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
    else process.env.ANTHROPIC_AUTH_TOKEN = auth;
  });
  // Stands in for Claude Code: reads its MCP config and runs a Bash command with its own environment.
  await writeFile(
    fake,
    `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
const config = JSON.parse(process.argv[process.argv.indexOf("--mcp-config") + 1]);
const header = config.mcpServers.work_system?.headers.Authorization ?? null;
const bash = execFileSync("/bin/bash", ["-c", 'printf %s "\${WORK_SYSTEM_RUN_TOKEN-unset}"'], { encoding: "utf8" }).trim();
const setup = {
  apiKey: process.env.ANTHROPIC_API_KEY === "fixture-anthropic-key",
  leakedInArgs: process.argv.some((arg) => arg.includes("fixture-anthropic-key")),
  inheritedLogin: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
  subprocessScrub: process.env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB,
  baseUrl: process.env.ANTHROPIC_BASE_URL,
};
createInterface({ input: process.stdin }).once("line", () => {
  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "s" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ header, bash, setup }) }) + "\\n");
});
`,
  );
  await chmod(fake, 0o755);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const executables = new HarnessExecutables(dir, db);
  executables.choose("claude", fake);
  const binary = await executables.resolve("claude");
  /** @type {ReturnType<typeof claudeTurn> | undefined} */
  let turn;
  const result = await new Promise((resolve, reject) => {
    let text = "";
    turn = claudeTurn(
      binary,
      dir,
      null,
      null,
      "hello",
      { url: "http://127.0.0.1:1/mcp", token: "run-secret" },
      undefined,
      "Fixture instructions",
      {
        session: () => {},
        text: (value) => {
          text = value;
        },
        approval: () => {},
        item: () => {},
        subagent: () => {},
        todos: () => {},
        confirmed: () => {},
        finish: (error) => (error ? reject(new Error(error)) : resolve(text)),
      },
      undefined,
      false,
      undefined,
      undefined,
      apiKey,
    );
  });
  assert.ok(turn);
  turn.stop();
  assert.deepEqual(JSON.parse(result), {
    header: "Bearer run-secret",
    bash: "unset",
    setup: {
      apiKey: true,
      leakedInArgs: false,
      inheritedLogin: false,
      subprocessScrub: "1",
      baseUrl: "https://api.anthropic.com",
    },
  });
});
