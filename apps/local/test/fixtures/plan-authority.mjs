#!/usr/bin/env node
// Synthetic Codex app server. Record only the requested policy and model inputs.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

if (["--help", "--version", "features"].includes(process.argv[2]))
  process.exit(0);
const trace = (row) =>
  appendFileSync(process.env.WS_PLAN_TRACE, `${JSON.stringify(row)}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const turnId = randomUUID();
let threadId = randomUUID();
const notify = (method, item) =>
  send({ method, params: { threadId, turnId, item } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params: p } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === "model/list")
    return reply({ data: [{ model: "fixture", contextWindow: 120000 }] });
  if (method === "project/list") return reply({ data: [], nextCursor: null });
  if (method === "collaborationMode/list")
    return reply({ data: [{ mode: "default" }, { mode: "plan" }] });
  if (["thread/start", "thread/fork", "thread/resume"].includes(method)) {
    trace({ method, policy: p.approvalPolicy });
    if (method === "thread/resume") {
      if (process.env.WS_PLAN_MODE === "refuse")
        return send({ id, error: { code: -1, message: "thread not found" } });
      threadId = p.threadId;
    }
    return reply({
      thread: { id: threadId },
      cwd: process.cwd(),
      approvalPolicy: p.approvalPolicy,
      approvalsReviewer: "user",
      sandbox: {
        type:
          p.approvalPolicy === "never" ? "dangerFullAccess" : "workspaceWrite",
      },
    });
  }
  if (method === "thread/inject_items") trace({ method, items: p.items });
  if (method === "turn/start") {
    trace({
      method,
      input: p.input,
      policy: p.approvalPolicy,
      mode: p.collaborationMode?.mode,
    });
    reply({ turn: { id: turnId } });
    send({
      method: "turn/started",
      params: { threadId, turn: { id: turnId, status: "inProgress" } },
    });
    notify("item/completed", {
      id: "echo",
      type: "userMessage",
      content: p.input,
    });
    if (p.collaborationMode?.mode === "plan") {
      notify("item/completed", {
        id: "draft",
        type: "plan",
        text: "Superseded draft 390",
      });
      notify("item/completed", {
        id: "approved",
        type: "plan",
        text: process.env.WS_PLAN_TEXT,
      });
    }
    notify("item/completed", {
      id: "reply",
      type: "agentMessage",
      text: "Separate visible answer",
    });
    send({
      method: "turn/completed",
      params: {
        threadId,
        turn: {
          id: turnId,
          status: process.env.WS_PLAN_MODE === "fail" ? "failed" : "completed",
        },
      },
    });
    return;
  }
  if (id !== undefined) reply({});
});
