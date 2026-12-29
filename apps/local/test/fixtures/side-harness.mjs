#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "features") process.exit(0);
if (process.env.WS_WRONG_FORK && args.includes("--resume-session-at")) {
  process.stderr.write("error: unknown option '--resume-session-at'\n");
  process.exit(1);
}
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const log = (data) =>
  appendFileSync(
    process.env.WS_SIDE_TRACE,
    JSON.stringify({ ...data, cwd: process.cwd(), session }) + "\n",
  );
let session = randomUUID();
const turn = randomUUID();
const value = (flag) => args[args.indexOf(flag) + 1];
const providerOption = args.find((arg) =>
  arg.startsWith("model_providers.work_system.base_url="),
);
createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (args.includes("--output-format")) {
    if (m.type === "control_request" && m.request_id === "inspect") {
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "inspect",
          response: {
            account: { tokenSource: "fixture" },
            models: [],
            commands: [{ name: "qa-skill", description: "Fixture skill" }],
          },
        },
      });
      return;
    }
    // Claude Code applies the run's model and effort before the prompt (04 4-17).
    if (
      m.type === "control_request" &&
      ["set_model", "apply_flag_settings"].includes(m.request.subtype)
    ) {
      send({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: m.request_id,
          response: {},
        },
      });
      return;
    }
    if (m.type !== "user") return;
    if (args.includes("--resume") && !args.includes("--fork-session"))
      session = value("--resume");
    log({ method: "claude", args, content: m.message.content });
    send({ type: "system", subtype: "init", session_id: session });
    send({
      type: "assistant",
      uuid: turn,
      message: { content: [{ type: "text", text: "Claude completed item" }] },
    });
    if (
      typeof m.message.content === "string" &&
      m.message.content === "hold Claude"
    ) {
      send({
        type: "assistant",
        uuid: randomUUID(),
        message: {
          content: [
            {
              type: "tool_use",
              id: "closed-tool",
              name: "Read",
              input: { name: "closed" },
            },
            {
              type: "tool_use",
              id: "open-tool",
              name: "Read",
              input: { name: "uncompleted call" },
            },
          ],
        },
      });
      send({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "closed-tool",
              content: "closed Claude result",
            },
          ],
        },
      });
      send({
        type: "control_request",
        request_id: "pending",
        request: {
          subtype: "can_use_tool",
          tool_name: "Read",
          input: { name: "uncompleted call" },
        },
      });
      return;
    }
    send({
      type: "result",
      uuid: randomUUID(),
      is_error: false,
      result: "Claude answer",
    });
    return;
  }
  const p = m.params;
  if (m.method === "thread/resume") session = p.threadId;
  log({ method: m.method, params: p, turn });
  const reply = (result) => send({ id: m.id, result });
  const notify = (method, params) =>
    send({ method, params: { threadId: session, ...params } });
  // Codex projects (04 14-3), kept in WS_SIDE_PROJECTS across processes.
  const projectsFile = process.env.WS_SIDE_PROJECTS;
  const projectError = process.env.WS_SIDE_PROJECT_ERROR;
  if (m.method.startsWith("project/") && projectError) {
    send({
      id: m.id,
      error:
        projectError === "unsupported"
          ? { code: -32601, message: "Method not found" }
          : { code: -32000, message: "Fixture project registration failed." },
    });
  } else if (projectsFile && m.method.startsWith("project/")) {
    const projects = existsSync(projectsFile)
      ? JSON.parse(readFileSync(projectsFile, "utf8"))
      : [];
    let project = projects.find(
      (x) =>
        x.id === p.projectId ||
        x.metadata.work_system_key === p.metadata?.work_system_key,
    );
    if (m.method === "project/create" && !project) {
      project = {
        id: `project-${projects.length + 1}`,
        name: p.name,
        roots: p.roots,
        metadata: p.metadata,
      };
      projects.push(project);
    }
    if (m.method === "project/update")
      Object.assign(project, { name: p.name, roots: p.roots });
    // The workspace test polls this file from a separate process while
    // a folder change is in flight. Publish a complete snapshot at once.
    if (m.method !== "project/list" || !existsSync(projectsFile)) {
      const pending = `${projectsFile}.${randomUUID()}.tmp`;
      try {
        writeFileSync(pending, JSON.stringify(projects), { flag: "wx" });
        renameSync(pending, projectsFile);
      } finally {
        rmSync(pending, { force: true });
      }
    }
    reply(
      m.method === "project/list"
        ? { data: projects, nextCursor: null }
        : { project },
    );
  } else if (
    ["thread/start", "thread/fork", "thread/resume"].includes(m.method)
  )
    reply({
      thread: {
        id: session,
        ...(p.lastTurnId && {
          turns: [
            { id: process.env.WS_WRONG_FORK ? "later-turn" : p.lastTurnId },
          ],
        }),
      },
      ...(providerOption && { model: p.model }),
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: { type: "workspaceWrite" },
      cwd: process.cwd(),
    });
  else if (m.method === "account/read") reply({ account: { type: "chatgpt" } });
  else if (m.method === "model/list")
    reply({
      data: process.env.WS_SIDE_NO_MODELS
        ? []
        : [
            {
              model: "fixture-model",
              displayName: "Fixture",
              supportedReasoningEfforts: [{ reasoningEffort: "high" }],
            },
          ],
    });
  else if (m.method === "skills/list") {
    const cwd = p.cwds[0];
    reply({
      data: [
        {
          cwd,
          errors: [],
          skills: [
            {
              name: "qa-skill",
              description: "Fixture",
              scope: "repo",
              enabled: true,
              path: join(cwd, ".agents/skills/qa-skill/SKILL.md"),
            },
          ],
        },
      ],
    });
  } else if (m.method === "collaborationMode/list")
    reply({
      data: [
        { mode: "default", reasoning_effort: null },
        { mode: "plan", reasoning_effort: "medium" },
      ],
    });
  else if (
    m.method === "thread/inject_items" &&
    process.env.WS_FAIL_SIDE_MARKER === "1"
  )
    send({
      id: m.id,
      error: { code: -1, message: "Boundary injection unavailable" },
    });
  else if (m.method === "turn/start") {
    if (providerOption && process.env.WS_SIDE_MODEL_PROOF) {
      const base = JSON.parse(
        providerOption.slice(providerOption.indexOf("=") + 1),
      );
      const response = await fetch(base + "/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.WORK_SYSTEM_MODEL_API_KEY}`,
        },
      });
      log({
        method: "fixture/modelRoute",
        ok: response.ok,
        dedicatedKey: !args.some((arg) =>
          arg.includes(process.env.WORK_SYSTEM_MODEL_API_KEY),
        ),
        excluded: args.some(
          (arg) =>
            arg.startsWith("shell_environment_policy.exclude=") &&
            arg.includes("WORK_SYSTEM_MODEL_API_KEY"),
        ),
      });
    }
    reply({ turn: { id: turn } });
    notify("turn/started", { turn: { id: turn, status: "inProgress" } });
    if (p.input[0]?.text === "first parent") {
      notify("item/completed", {
        turnId: turn,
        item: {
          id: "past-note",
          type: "agentMessage",
          phase: "commentary",
          text: "completed first-turn progress",
        },
      });
      notify("item/completed", {
        turnId: turn,
        item: {
          id: "past-tool",
          type: "mcpToolCall",
          tool: "fixture_read",
          arguments: { name: "first-turn input" },
          result: {
            content: [
              {
                type: "text",
                text: "x".repeat(18000) + " unabridged first-turn result",
              },
            ],
          },
          status: "completed",
        },
      });
    }
    if (p.input.some((i) => i.type === "skill")) {
      notify("item/completed", {
        turnId: turn,
        item: { id: "prompt-skill", type: "userMessage", content: p.input },
      });
      const path = p.input.find((i) => i.type === "skill").path;
      notify("item/completed", {
        turnId: turn,
        item: {
          id: "skill-answer",
          type: "agentMessage",
          text: "Used " + path,
        },
      });
      notify("turn/completed", { turn: { id: turn, status: "completed" } });
      return;
    }
    if (
      p.input[0].text.includes("hold parent") &&
      !process.env.WS_SIDE_FINISH_HELD
    ) {
      notify("item/completed", {
        turnId: turn,
        item: {
          id: randomUUID(),
          type: "agentMessage",
          phase: "commentary",
          text: "confirmed progress",
        },
      });
      notify("item/completed", {
        turnId: turn,
        item: {
          id: randomUUID(),
          type: "commandExecution",
          command: "pwd",
          aggregatedOutput: "closed result",
          status: "completed",
        },
      });
      notify("item/started", {
        turnId: turn,
        item: {
          id: "open-tool",
          type: "commandExecution",
          command: "uncompleted call",
        },
      });
      notify("item/agentMessage/delta", {
        itemId: "draft",
        turnId: turn,
        delta: "pending delta",
      });
      send({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: session,
          turnId: turn,
          itemId: "open-tool",
          command: "uncompleted call",
        },
      });
    } else {
      notify("item/completed", {
        turnId: turn,
        item: {
          id: randomUUID(),
          type: "agentMessage",
          text:
            process.env.WS_SIDE_FIXED_ANSWER ?? `Answer to ${p.input[0].text}`,
        },
      });
      notify("turn/completed", { turn: { id: turn, status: "completed" } });
    }
  } else if (m.method === "review/start") {
    // Codex 0.174 starts the reviewer as a child turn of the returned turn,
    // and its turn/started can arrive before the response.
    notify("turn/started", {
      turn: { id: "review-child", rootTurnId: turn, status: "inProgress" },
    });
    reply({ turn: { id: turn }, reviewThreadId: session });
    notify("item/completed", {
      turnId: turn,
      item: { id: "review-entered", type: "enteredReviewMode", review: "x" },
    });
    // Codex reports skill file changes without a thread.
    send({ method: "skills/changed", params: {} });
    notify("item/completed", {
      turnId: turn,
      item: {
        id: "review-exited",
        type: "exitedReviewMode",
        review: "No findings for " + p.target.type,
      },
    });
    notify("turn/completed", { turn: { id: turn, status: "completed" } });
  } else if (m.method) reply({});
});
