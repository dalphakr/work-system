#!/usr/bin/env node
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { agentInstructions } from "../../src/agent-instructions.ts";

const { values } = parseArgs({
  strict: false,
  allowPositionals: true,
  options: {
    "append-system-prompt": { type: "string" },
    "permission-mode": { type: "string" },
    "permission-prompt-tool": { type: "string" },
    "system-prompt-snapshot": { type: "string" },
    resume: { type: "string" },
  },
});
if (
  !values["append-system-prompt"]?.startsWith(agentInstructions(null, false)) ||
  values["permission-mode"] !== "default" ||
  values["permission-prompt-tool"] !== "stdio" ||
  values["system-prompt-snapshot"] !== "off"
)
  process.exit(1);

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "user") {
    if (
      (values.resume
        ? values.resume !== "claude-fixture" || m.session_id !== values.resume
        : !m.message.content.includes("Earlier answer") || !!m.session_id) ||
      m.message.content.includes("SUMMARY EXCLUDED")
    )
      process.exit(2);
    send({ type: "system", subtype: "init", session_id: "claude-fixture" });
    send({
      type: "control_request",
      request_id: "approval",
      request: {
        subtype: "can_use_tool",
        tool_name: "Edit",
        input: { file_path: "test.md" },
      },
    });
  }
  if (m.type === "control_response") {
    if (m.response?.response?.behavior !== "deny") process.exit(3);
    send({
      type: "result",
      is_error: false,
      result: "New answer after denial",
    });
  }
});
