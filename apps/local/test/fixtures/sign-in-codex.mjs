#!/usr/bin/env node
// A Codex that signs in through `codex login` for the harness card's Sign in (v0.1 04, rule 1-3).
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const account = process.env.WS_FIXTURE_SIGN_IN_ACCOUNT;
const mode = process.env.WS_FIXTURE_SIGN_IN;
if (process.argv[2] === "login") {
  if (mode === "fail") {
    process.stderr.write(
      "Starting local login server on http://localhost:1455.\nError logging in: OAuth error: access_denied\n",
    );
    process.exit(1);
  }
  if (mode === "succeed") {
    writeFileSync(account, "member@example.com");
    process.stdout.write("Successfully logged in\n");
    process.exit(0);
  }
  if (mode === "no-account") process.exit(0);
  writeFileSync(process.env.WS_FIXTURE_SIGN_IN_PID, String(process.pid));
  // Waits for the browser until the runtime stops it.
  setInterval(() => {}, 1000);
} else {
  const reply = (id, result) =>
    process.stdout.write(`${JSON.stringify({ id, result })}\n`);
  createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.id === undefined) return;
    if (m.method === "account/read")
      return reply(m.id, {
        account: existsSync(account)
          ? { type: "chatgpt", email: "member@example.com" }
          : null,
      });
    if (m.method === "model/list")
      return reply(m.id, {
        data: [
          {
            model: "fixture-model",
            displayName: "Fixture",
            supportedReasoningEfforts: [],
          },
        ],
      });
    reply(m.id, {});
  });
}
