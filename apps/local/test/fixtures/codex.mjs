#!/usr/bin/env node
import {
  appendFileSync,
  writeFileSync as awaitWrite,
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { agentInstructions } from "../../src/agent-instructions.ts";
import { connectMcpFixture } from "./issue-mcp-client.mjs";

const dataFixture =
  process.env.WS_FIXTURE_CUSTOMER_CHANNEL ||
  process.env.WS_FIXTURE_METRIC_CHANNEL;
const session = "fixture-session";
const interactive = process.env.WS_FIXTURE_INTERACTIVE === "1";
const answered = new Set();
const permissionFixture = process.env.WS_FIXTURE_PERMISSION_CARD === "1";
const support =
  process.env.WS_FIXTURE_PERMISSION_SUPPORT ??
  (permissionFixture ? "disabled" : "absent");
if (process.argv[2] === "features" && process.argv[3] === "list") {
  if (support === "no-list") process.exit(2);
  const row = {
    enabled: "request_permissions_tool      stable             true",
    disabled: "request_permissions_tool       under development  false",
    removed: "request_permissions_tool       removed            false",
  }[support];
  if (interactive)
    awaitWrite(
      1,
      "default_mode_request_user_input       under development  false\n",
    );
  if (row) awaitWrite(1, row + "\n");
  process.exit(0);
}
const overridden = process.argv.includes(
  "features.request_permissions_tool=true",
);
const readMode = process.env.WS_FIXTURE_PERMISSION_READ;
const targetFile = join(
  process.cwd(),
  readMode ? "qa/desktop-update-agent.md" : "approved-note.md",
);
const requested = {
  fileSystem: {
    entries: [
      {
        access: readMode ? "read" : "write",
        path: { type: "path", path: targetFile },
      },
    ],
  },
};
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const reply = (id, result) => send({ id, result });
const notify = (method, params) =>
  send({ method, params: { threadId: session, ...params } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (
    process.env.WS_FIXTURE_TURN_TRACE &&
    [
      "thread/start",
      "thread/resume",
      "thread/inject_items",
      "thread/compact/start",
      "turn/start",
      "review/start",
    ].includes(m.method)
  ) {
    appendFileSync(
      process.env.WS_FIXTURE_TURN_TRACE,
      JSON.stringify({
        method: m.method,
        threadId: m.params.threadId,
        input: m.params.input,
        items: m.params.items,
        developerInstructions: m.params.developerInstructions,
      }) + "\n",
    );
  }
  if (overridden && m.method === "account/read") process.exit(5);
  if (m.method === "account/rateLimits/read") {
    reply(m.id, {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 10 },
        secondary: { usedPercent: 91, resetsAt: 1890000000 },
      },
    });
    return;
  }
  if (m.method === "thread/name/set") reply(m.id, {});
  if (m.method === "thread/inject_items") {
    const items = m.params.items;
    if (
      !items.some(
        (i) => i.role === "assistant" && i.content[0].text === (process.env.WS_FIXTURE_EXPECT_REPLY ?? "Earlier answer"),
      ) ||
      JSON.stringify(items).includes("SUMMARY EXCLUDED")
    )
      process.exit(3);
    if (process.env.WS_FIXTURE_HISTORY_FILE)
      awaitWrite(process.env.WS_FIXTURE_HISTORY_FILE, JSON.stringify(items));
    reply(m.id, {});
  }
  // Answers like a Codex without project registration, so runs start
  // without a project (04 14-3).
  if (m.method?.startsWith("project/"))
    send({
      id: m.id,
      error: {
        code: -32601,
        message: "Project registration unavailable in this fixture.",
      },
    });
  if (m.method === "collaborationMode/list")
    reply(m.id, {
      data:
        process.env.WS_FIXTURE_PLAN === "unsupported"
          ? [{ mode: "default" }]
          : [
              { mode: "plan", reasoning_effort: "medium" },
              { mode: "default", reasoning_effort: null },
            ],
    });
  if (
    (process.env.WS_FIXTURE_PLAN || dataFixture) &&
    m.method === "account/read"
  )
    reply(m.id, { account: { type: "chatgpt" } });
  if (process.env.WS_FIXTURE_IMAGE_TRACE && m.method === "model/list")
    return reply(m.id, {
      data: [
        {
          model: "fixture-image",
          isDefault: true,
          inputModalities: ["text", "image"],
        },
      ],
    });
  if ((process.env.WS_FIXTURE_PLAN || dataFixture) && m.method === "model/list")
    reply(m.id, {
      data: [
        {
          model: "fixture-model",
          displayName: "Fixture",
          supportedReasoningEfforts: [{ reasoningEffort: "high" }],
        },
      ],
    });
  if (m.method === "initialize") {
    // A client that presents managed checkpoints declares it (04 5-3).
    if (interactive && m.params.capabilities?.requiredHumanApproval !== true)
      process.exit(14);
    reply(m.id, {});
  }
  if (m.method === "thread/start" || m.method === "thread/resume") {
    const full =
      process.env.WS_FIXTURE_SETTINGS &&
      m.params.sandbox === "danger-full-access";
    // Turned-off action groups are appended after the permission paragraph.
    if (
      !m.params.developerInstructions.startsWith(
        agentInstructions(
          { permissionMode: full ? "full-access" : "ask" },
          false,
          undefined,
          JSON.parse(process.env.WS_FIXTURE_PLUGIN_SKILLS ?? "[]"),
        ),
      )
    )
      process.exit(7);
    if (m.params.threadId && m.params.threadId !== session) process.exit(1);
    if (
      m.params.sandbox !== (full ? "danger-full-access" : "workspace-write") ||
      m.params.approvalsReviewer !== "user" ||
      m.params.approvalPolicy !== (full ? "never" : "on-request")
    )
      process.exit(2);
    reply(m.id, {
      thread: { id: session },
      approvalPolicy:
        full && process.env.WS_FIXTURE_SETTINGS !== "restricted"
          ? "never"
          : "on-request",
      approvalsReviewer: "user",
      sandbox: {
        type:
          full && process.env.WS_FIXTURE_SETTINGS !== "restricted"
            ? "dangerFullAccess"
            : "workspaceWrite",
      },
    });
  }
  if (m.method === "thread/compact/start") {
    if (m.params.threadId !== session) process.exit(31);
    // Codex answers before the compaction turn starts (paperclip fake app server).
    reply(m.id, {});
    const turnId = "compact-turn";
    const item = { id: "compact-item", type: "contextCompaction" };
    notify("turn/started", { turn: { id: turnId, status: "inProgress" } });
    notify("item/started", { turnId, item });
    const failFile = process.env.WS_FIXTURE_COMPACT_FAIL_FILE;
    const fail = failFile && existsSync(failFile);
    if (fail) rmSync(failFile);
    const finish = () => {
      if (process.env.WS_FIXTURE_TURN_TRACE)
        appendFileSync(
          process.env.WS_FIXTURE_TURN_TRACE,
          `${JSON.stringify({
            method: "thread/compact/completed",
            threadId: session,
            failed: !!fail,
          })}\n`,
        );
      if (fail) {
        notify("turn/completed", {
          turn: {
            id: turnId,
            status: "failed",
            error: { message: "The model could not summarize the context." },
          },
        });
        return;
      }
      notify("thread/compacted", { turnId });
      notify("item/completed", { turnId, item });
      notify("turn/completed", { turn: { id: turnId, status: "completed" } });
    };
    const gateFile = process.env.WS_FIXTURE_COMPACT_GATE_FILE;
    if (gateFile) {
      const waitGate = setInterval(() => {
        if (!existsSync(gateFile)) return;
        clearInterval(waitGate);
        rmSync(gateFile, { force: true });
        finish();
      }, 15);
      waitGate.unref();
      return;
    }
    setTimeout(finish, Number(process.env.WS_FIXTURE_COMPACT_DELAY ?? 0));
    return;
  }
  if (m.method === "turn/steer" && process.env.WS_FIXTURE_STEER) {
    if (
      m.params.threadId !== session ||
      m.params.expectedTurnId !== "turn" ||
      !m.params.clientUserMessageId ||
      m.params.input.length !== 1 ||
      m.params.model ||
      m.params.effort
    )
      process.exit(26);
    if (m.params.input[0].text === "Not accepted") {
      send({
        id: m.id,
        error: { code: -32602, message: "Active turn changed" },
      });
      return;
    }
    // Acknowledges a different turn, so the instruction is never confirmed.
    if (m.params.input[0].text === "Unconfirmed") {
      reply(m.id, { turnId: "other-turn" });
      return;
    }
    if (answered.has(m.params.clientUserMessageId)) process.exit(27);
    answered.add(m.params.clientUserMessageId);
    const item = {
      type: "userMessage",
      id: "native-message",
      clientId: m.params.clientUserMessageId,
      content: m.params.input,
    };
    notify("item/completed", { turnId: "turn", item });
    reply(m.id, { turnId: "turn" });
    return;
  }
  if (m.method === "turn/start") {
    reply(m.id, { turn: { id: "turn" } });
    const failure = process.env.WS_FIXTURE_TURN_FAILURE;
    if (failure === "mcp") {
      send({
        method: "mcpServer/startupStatus/updated",
        params: {
          threadId: null,
          name: "work_system",
          environmentId: null,
          status: "failed",
          error: "spawn failed",
          failureReason: null,
        },
      });
      return;
    }
    if (failure) {
      send({
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            limitId: "codex",
            primary: {
              usedPercent: 100,
              resetsAt: Math.floor(Date.now() / 1000) + 3600,
            },
          },
        },
      });
      notify("turn/completed", {
        turn: {
          id: "turn",
          status: "failed",
          error: {
            message: "raw harness failure",
            codexErrorInfo: JSON.parse(failure),
          },
        },
      });
      return;
    }
    if (dataFixture) {
      const execute = process.env.WS_FIXTURE_METRIC_CHANNEL
        ? import("./metric-channel-turn.mjs").then(({ metricChannelTurn }) =>
            metricChannelTurn(m.params, notify),
          )
        : import("./customer-channel-turn.mjs").then(
            ({ customerChannelTurn }) => customerChannelTurn(m.params, notify),
          );
      execute
        .then((text) => {
          notify("item/completed", {
            turnId: "turn",
            item: { type: "agentMessage", id: "answer", text },
          });
          notify("turn/completed", {
            turn: { id: "turn", status: "completed" },
          });
        })
        .catch((error) =>
          notify("turn/completed", {
            turn: {
              id: "turn",
              status: "failed",
              error: { message: error.message },
            },
          }),
        );
      return;
    }
    if (process.env.WS_FIXTURE_AUTO_COMPACT) {
      // Codex compacts by itself during a turn: the item and the older notification.
      const item = { id: "auto-compact", type: "contextCompaction" };
      notify("item/started", { turnId: "turn", item });
      notify("thread/compacted", { turnId: "turn" });
      notify("item/completed", { turnId: "turn", item });
      if (process.env.WS_FIXTURE_AUTO_COMPACT === "again")
        // A second compaction in the same turn is still running.
        notify("item/started", {
          turnId: "turn",
          item: { id: "auto-compact-2", type: "contextCompaction" },
        });
    }
    if (process.env.WS_FIXTURE_IMAGE_TRACE) {
      const [text, image] = m.params.input;
      awaitWrite(
        process.env.WS_FIXTURE_IMAGE_TRACE,
        JSON.stringify({
          text: text.text,
          type: image.type,
          path: image.path,
          original: readFileSync(image.path, "base64"),
          cwd: process.cwd(),
        }),
      );
      notify("item/completed", {
        turnId: "turn",
        item: { type: "userMessage", id: "prompt", content: m.params.input },
      });
      if (process.env.WS_FIXTURE_VIEW_IMAGE) {
        const viewed = [
          ["seen", process.env.WS_FIXTURE_VIEW_IMAGE],
          ["input-original", image.path],
          ["outside", process.env.WS_FIXTURE_IMAGE_TRACE],
          ["symlink", `${process.env.WS_FIXTURE_VIEW_IMAGE}-link`],
        ];
        for (const [id, path] of viewed) {
          for (const method of ["item/started", "item/completed"]) {
            notify(method, {
              turnId: "turn",
              item: { type: "imageView", id, path },
            });
          }
        }
        notify("item/imageGeneration/partialImage", {
          turnId: "turn",
          itemId: "picture",
          partialImageB64: process.env.WS_FIXTURE_GENERATED_PNG,
        });
      }
      const item = {
        type: "imageGeneration",
        id: "picture",
        status: "completed",
        result: process.env.WS_FIXTURE_GENERATED_PNG,
      };
      notify("item/completed", { turnId: "turn", item });
      notify("item/completed", { turnId: "turn", item });
      notify("item/completed", {
        turnId: "turn",
        item: { type: "agentMessage", id: "answer", text: "Fixture chart." },
      });
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      return;
    }
    if (process.env.WS_FIXTURE_ISSUE_SOCKET) {
      connectMcpFixture(
        process.env.WS_FIXTURE_ISSUE_SOCKET,
        () => {
          notify("item/completed", {
            turnId: "turn",
            item: {
              type: "agentMessage",
              id: "answer",
              text: "Fixture completed.",
            },
          });
          notify("turn/completed", {
            turn: { id: "turn", status: "completed" },
          });
        },
        notify,
      );
      return;
    }
    if (process.env.WS_FIXTURE_USAGE) {
      const last = { inputTokens: 300, outputTokens: 100, totalTokens: 400 };
      const total = { inputTokens: 1600, outputTokens: 400, totalTokens: 2000 };
      notify("thread/tokenUsage/updated", {
        turnId: "turn",
        tokenUsage: { last, total, modelContextWindow: 1000 },
      });
      send({
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            limitId: "codex",
            primary: { usedPercent: 86 },
            planType: "PRIVATE-PLAN",
          },
        },
      });
    }
    if (process.env.WS_FIXTURE_REVIEW) {
      const mode = m.params.collaborationMode.mode;
      notify("turn/plan/updated", {
        turnId: "turn",
        explanation: null,
        plan: [{ step: "Inspect", status: "inProgress" }],
      });
      notify("turn/plan/updated", {
        turnId: "turn",
        explanation: null,
        plan: [{ step: "Inspect", status: "completed" }],
      });
      if (mode === "plan" && !m.params.input[0].text.includes("todos only")) {
        notify("item/started", {
          item: { id: "plan-id", type: "plan", text: "" },
        });
        notify("item/plan/delta", { itemId: "plan-id", delta: "Draft" });
        notify("item/completed", {
          item: { id: "plan-id", type: "plan", text: "## Finished plan" },
        });
      }
      notify("item/completed", {
        item: {
          type: "agentMessage",
          id: "outcome",
          text: mode + ":" + m.params.input[0].text,
        },
      });
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      return;
    }
    if (process.env.WS_FIXTURE_RUN_SCREENS) {
      // 04 3-6 and 3-7: consecutive read, search and list commands, then a
      // file change whose patch has not arrived yet waits for approval.
      const commands = ["cat README.md", "rg -n TODO src", "ls src"];
      for (const [index, command] of commands.entries())
        notify("item/completed", {
          turnId: "turn",
          item: {
            type: "commandExecution",
            id: `read-${index}`,
            command,
            cwd: process.cwd(),
            aggregatedOutput: `${command} output`,
            exitCode: 0,
            status: "completed",
          },
        });
      notify("item/started", {
        turnId: "turn",
        item: {
          type: "fileChange",
          id: "edit-notes",
          changes: [{ path: "notes.md", kind: { type: "update" } }],
        },
      });
      send({
        id: 44,
        method: "item/fileChange/requestApproval",
        params: {
          threadId: session,
          turnId: "turn",
          itemId: "edit-notes",
          reason: "Update the notes",
        },
      });
      return;
    }
    if (process.env.WS_FIXTURE_SETTINGS) {
      const full = m.params.approvalPolicy === "never";
      const seen = {
        model: m.params.model,
        effort: m.params.effort,
        sandbox: m.params.sandboxPolicy?.type,
        full,
      };
      notify("item/completed", {
        turnId: "turn",
        item: {
          type: "agentMessage",
          id: "result",
          text: JSON.stringify(seen),
        },
      });
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      return;
    }
    if (process.env.WS_FIXTURE_PLAN) {
      const mode = process.env.WS_FIXTURE_PLAN;
      if (
        !isDeepStrictEqual(m.params.collaborationMode, {
          mode,
          settings: {
            model: "fixture-model",
            reasoning_effort: mode === "plan" ? "high" : null,
            developer_instructions: null,
          },
        })
      )
        process.exit(21);
      if (mode === "plan")
        send({
          id: 0,
          method: "item/tool/requestUserInput",
          params: {
            threadId: session,
            turnId: "turn",
            itemId: "question",
            isBlocking: true,
            questions: [
              {
                id: "choice",
                header: "Select",
                question: "Which tree?",
                options: [{ label: "Maple", description: "Tree" }],
                isOther: false,
                isSecret: false,
              },
            ],
          },
        });
      else
        notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      return;
    }
    if (process.env.WS_FIXTURE_IDLE_MCP === "1") {
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      setTimeout(
        () =>
          send({
            id: 91,
            method: "mcpServer/elicitation/request",
            params: {
              threadId: session,
              turnId: null,
              serverName: "fixture",
              mode: "form",
              message: "Choose",
              requestedSchema: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  password: { type: "string", format: "password" },
                },
                required: ["name", "password"],
              },
              _meta: { privateKey: "hidden-metadata" },
            },
          }),
        35,
      );
      return;
    }
    if (interactive) {
      if (
        !process.argv.includes("features.default_mode_request_user_input=true")
      )
        process.exit(13);
      const basis = { threadId: session, turnId: "turn", itemId: "shared" };
      const req = (id, method, params) =>
        send({ id, method, params: { ...basis, ...params } });
      req(101, "item/commandExecution/requestApproval", {
        availableDecisions: ["decline", "cancel"],
        reason: "Command",
      });
      req("101", "item/fileChange/requestApproval", { reason: "File" });
      req(102, "item/permissions/requestApproval", {
        reason: "Network",
        permissions: { network: { enabled: true } },
      });
      req(103, "item/tool/requestUserInput", {
        questions: [
          {
            id: "q",
            header: "Choice",
            question: "Value",
            isSecret: true,
            isOther: true,
            options: null,
          },
        ],
      });
      req(104, "mcpServer/elicitation/request", {
        mode: "form",
        requestedSchema: {
          type: "object",
          properties: { n: { type: "number" } },
          required: ["n"],
        },
      });
      req(105, "item/tool/call", {
        namespace: null,
        tool: "undeclared",
        arguments: {},
      });
      req(106, "future/request", { availableDecisions: ["stop"] });
      notify("serverRequest/resolved", { requestId: 106 });
      req(107, "item/tool/requestUserInput", {
        isBlocking: false,
        questions: [
          {
            id: "note",
            header: "Note",
            question: "Any notes?",
            isSecret: false,
            isOther: true,
            options: null,
          },
        ],
      });
      req(108, "item/commandExecution/requestApproval", {
        kind: "humanCommand",
        command: null,
        reason: "Managed checkpoint",
        startedAtMs: 0,
      });
      req(109, "mcpServer/elicitation/request", {
        serverName: "codex",
        mode: "openai/userVerification",
        title: "Confirm deployment",
        description: "Verify on this device to continue.",
        challenge: "fixture-challenge",
        _meta: null,
      });
      return;
    }
    notify("item/reasoning/textDelta", { delta: "PRIVATE INTERNAL" });
    notify("item/reasoning/summaryTextDelta", { delta: "Public summary" });
    notify("item/completed", {
      turnId: "turn",
      item: {
        id: "summary",
        type: "reasoning",
        content: ["PRIVATE INTERNAL"],
        summary: ["Public summary"],
      },
    });
    notify("item/commandExecution/outputDelta", {
      turnId: "turn",
      itemId: "cmd",
      delta: "hello",
    });
    notify("turn/diff/updated", { turnId: "turn", diff: "+a" });
    notify("item/started", {
      turnId: "turn",
      item: { id: "future", type: "futureItem", label: "Future item" },
    });
    if (overridden !== (support === "disabled")) process.exit(6);
    if (permissionFixture && (overridden || support === "enabled")) {
      send({
        id: 43,
        method: "item/permissions/requestApproval",
        params: {
          itemId: "edit-note",
          cwd: process.cwd(),
          startedAtMs: Date.now(),
          threadId: session,
          turnId: "turn",
          permissions: requested,
        },
      });
      if (readMode === "withdraw")
        setTimeout(
          () => notify("serverRequest/resolved", { requestId: 43 }),
          300,
        );
      return;
    }
    send({
      id: 42,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: session,
        turnId: "turn",
        command: "fixture command",
        cwd: process.cwd(),
      },
    });
  }
  if (m.id === 0 && m.result && process.env.WS_FIXTURE_PLAN === "plan") {
    if (
      !isDeepStrictEqual(m.result, {
        answers: { choice: { answers: ["Maple"] } },
      })
    )
      process.exit(22);
    notify("item/completed", {
      turnId: "turn",
      item: { id: "answer", type: "agentMessage", text: "Maple" },
    });
    notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  }
  if (m.method === "turn/interrupt") {
    reply(m.id, {});
  }
  if (m.method === "skills/list")
    reply(m.id, { data: [{ cwd: m.params.cwds[0], skills: [], errors: [] }] });
  // Codex 0.174 review/start: the reviewer is a child turn of the returned turn.
  // Its turn/started can arrive before the response is handled.
  if (m.method === "review/start") {
    notify("turn/started", {
      turn: { id: "review-child", rootTurnId: "turn", status: "inProgress" },
    });
    reply(m.id, { turn: { id: "turn" }, reviewThreadId: session });
    notify("item/completed", {
      turnId: "turn",
      item: {
        id: "review-exited",
        type: "exitedReviewMode",
        review: "No findings for " + m.params.target.type,
      },
    });
    notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  }
  if (m.id === 91 && m.result && process.env.WS_FIXTURE_IDLE_MCP === "1") {
    if (
      m.result.content?.password !== "input-only" ||
      m.result.content?.name !== "example"
    )
      process.exit(15);
    send({
      id: "next",
      method: "mcpServer/elicitation/request",
      params: {
        threadId: session,
        turnId: null,
        serverName: "fixture",
        mode: "url",
        message: "Link",
        url: "https://example.invalid/authorize?code=hidden",
        elicitationId: "link",
      },
    });
  }
  if (interactive && m.result && Number(m.id) >= 101) {
    if (answered.has(m.id)) process.exit(11);
    const r = m.result;
    const ok =
      m.id === 101
        ? r.decision === "decline"
        : m.id === "101"
          ? r.decision === "cancel"
          : m.id === 102
            ? r.scope === "turn" && Object.keys(r.permissions).length === 0
            : m.id === 103
              ? r.answers.q.answers[0] === "secret-stdio"
              : m.id === 104
                ? r.action === "accept" && r.content.n === 2
                : m.id === 105
                  ? r.success === false
                  : m.id === 107
                    ? r.answers.note.answers[0] === "Continue"
                    : m.id === 108
                      ? r.decision === "accept"
                      : m.id === 109 &&
                        r.action === "decline" &&
                        r.content === null;
    if (!ok) process.exit(12);
    answered.add(m.id);
    if (answered.size === 9) {
      notify("item/completed", {
        turnId: "turn",
        item: { type: "agentMessage", id: "final", text: "Acknowledged" },
      });
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
    }
    return;
  }
  if (m.id === 43 && m.result) {
    const { permissions, scope } = m.result;
    if (
      !["turn", "session"].includes(scope) ||
      !(
        isDeepStrictEqual(permissions, requested) ||
        isDeepStrictEqual(permissions, {})
      )
    )
      process.exit(4);
    if (!readMode && isDeepStrictEqual(permissions, requested))
      awaitWrite(targetFile, "Approved fixture edit");
    notify("item/completed", {
      item: { type: "agentMessage", text: JSON.stringify(m.result) },
    });
    notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  }
  if (m.id === 42 && m.result) {
    const answer = m.result.decision === "accept" ? "Allowed" : "Denied";
    notify("item/agentMessage/delta", { delta: answer });
    notify("item/completed", { item: { type: "agentMessage", text: answer } });
    notify("turn/completed", { turn: { id: "turn", status: "completed" } });
  }
});
