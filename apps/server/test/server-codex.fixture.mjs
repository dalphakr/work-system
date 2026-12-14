#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  access,
  readdir,
  readFile,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.env.CODEX_HOME;
assert.match(
  dir,
  /\/server-codex(?:\/subscriptions\/[a-f0-9-]{36})?\/credentials$/,
);
assert.equal(
  dirname(await realpath(process.cwd())),
  await realpath(join(process.env.HOME, "empty")),
);
assert.deepEqual(await readdir(process.cwd()), []);
assert.equal(process.env.OPENAI_API_KEY, undefined);
assert.equal(process.env.DATABASE_URL, undefined);
const grant = join(dir, "fixture-login");
const profile = async () => {
  const text = await readFile(grant, "utf8");
  return text === "confirmed"
    ? { email: "fixture@example.test", models: ["server-fixture"] }
    : JSON.parse(text);
};
const notify = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const present = () =>
  access(grant).then(
    () => true,
    () => false,
  );
async function response(prompt) {
  if (/^Queue probe [123]$/.test(prompt)) {
    const id = prompt.slice(-1);
    await writeFile(join(dir, "started-" + id), "yes");
    const until = Date.now() + 15000;
    while (
      !(await access(join(dir, "release-" + id)).then(
        () => true,
        () => false,
      ))
    ) {
      assert.ok(Date.now() < until, "Timed out waiting for release");
      await new Promise((r) => setTimeout(r, 20));
    }
    return { text: prompt, inputTokens: 1, outputTokens: 2 };
  }
  if (prompt.includes("P120 acceptance source")) {
    assert.ok(dir.endsWith("/server-codex/credentials"));
    assert.equal((await profile()).email, "legacy@example.test");
    return {
      text: JSON.stringify({ title: "Verified migrated subscription" }),
      inputTokens: 4,
      outputTokens: 2,
    };
  }
  if (
    prompt === "Subscription probe" ||
    prompt === "Concurrent subscription probe"
  ) {
    const p = await profile();
    if (prompt.startsWith("Concurrent")) {
      await writeFile(join(dir, "probe-started"), "yes");
      const deadline = Date.now() + 12000;
      while (
        !(await access(join(dir, "probe-release")).then(
          () => true,
          () => false,
        ))
      ) {
        assert.ok(Date.now() < deadline);
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    return { text: p.email, inputTokens: 1, outputTokens: 1 };
  }
  assert.equal(await readFile(grant, "utf8"), "confirmed");
  assert.ok(
    prompt === "Controlled server summary." ||
      (prompt.startsWith("Write a channel summary") &&
        prompt.includes("Quota window observation")),
  );
  return { text: "Workspace summary", inputTokens: 4, outputTokens: 2 };
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result = {};
  switch (method) {
    case "initialize":
      result = { codexHome: dir };
      break;
    case "account/read":
      result = {
        account: (await present())
          ? {
              type: "chatgpt",
              email: (await profile()).email,
              planType: "plus",
            }
          : null,
      };
      break;
    case "account/login/start":
      assert.equal(params.type, "chatgptDeviceCode");
      result = {
        type: "chatgptDeviceCode",
        loginId: "controlled-login",
        verificationUrl: "https://auth.openai.com/device",
        userCode: "TEST-ONLY",
      };
      {
        const timer = setInterval(async () => {
          if (
            await access(join(dir, "fixture-fail")).then(
              () => true,
              () => false,
            )
          ) {
            clearInterval(timer);
            await unlink(join(dir, "fixture-fail"));
            notify({
              method: "account/login/completed",
              params: { loginId: "controlled-login", success: false },
            });
            return;
          }
          if (await present()) {
            clearInterval(timer);
            notify({
              method: "account/login/completed",
              params: { loginId: "controlled-login", success: true },
            });
          }
        }, 30);
        timer.unref();
      }
      break;
    case "account/login/cancel":
      break;
    case "account/logout":
      await unlink(grant).catch(() => {});
      break;
    case "model/list":
      assert.ok(await present());
      result = {
        data: (await profile()).models.map((id) => ({
          id,
          model: id,
          displayName: id === "server-fixture" ? "Server test" : id,
          hidden: false,
        })),
        nextCursor: null,
      };
      break;
    case "config/read":
      result = { config: { mcp_servers: {} } };
      break;
    case "thread/start":
      assert.equal(params.ephemeral, true);
      {
        assert.equal(params.config.web_search, "disabled");
        for (const flag of [
          "shell_tool",
          "unified_exec",
          "view_image",
          "image_generation",
          "browser_use",
          "in_app_browser",
          "computer_use",
          "apps",
          "plugins",
          "multi_agent",
        ])
          assert.equal(params.config.features[flag], false);
      }
      assert.deepEqual(params.environments, []);
      assert.equal(params.approvalPolicy, "never");
      assert.equal(params.sandbox, "read-only");
      assert.equal(params.modelProvider, "openai");
      assert.deepEqual(params.dynamicTools, []);
      result = {
        thread: { id: "controlled-thread" },
        model: params.model,
        modelProvider: "openai",
      };
      break;
    case "account/rateLimits/read":
      result = {
        rateLimits: {
          primary: {
            usedPercent: 83,
            windowDurationMins: 300,
            resetsAt: 1893456000,
          },
        },
      };
      break;
    case "turn/start": {
      assert.equal(params.sandboxPolicy.networkAccess, false);
      const base = { threadId: "controlled-thread", turnId: "controlled-turn" };
      const event = (method, extra) =>
        notify({ method, params: { ...base, ...extra } });
      const prompt = params.input[0].text;
      notify({
        method: "account/rateLimits/updated",
        params: {
          rateLimits: {
            secondary: {
              usedPercent: prompt === "Queue probe 1" ? 91 : 64,
              windowDurationMins: 10080,
            },
          },
        },
      });
      event("item/started", {
        item: { id: "text", type: "agentMessage", phase: "final_answer" },
      });
      if (["tool fixture", "stop fixture", "stream fixture"].includes(prompt)) {
        event("item/agentMessage/delta", { itemId: "text", delta: "First " });
      }
      if (prompt === "completed tool fixture") {
        event("turn/completed", {
          turn: {
            id: "controlled-turn",
            status: "completed",
            items: [{ id: "cmd", type: "commandExecution" }],
          },
        });
      } else if (prompt === "tool fixture") {
        event("item/started", { item: { id: "rejected", type: "webSearch" } });
      } else if (prompt !== "stop fixture") {
        const answer =
          prompt === "stream fixture"
            ? { text: "First second.", inputTokens: 3, outputTokens: 2 }
            : await response(prompt);
        event("item/completed", {
          item: {
            id: "text",
            type: "agentMessage",
            phase: "final_answer",
            text: answer.text,
          },
        });
        event("thread/tokenUsage/updated", {
          tokenUsage: {
            last: {
              inputTokens: answer.inputTokens,
              outputTokens: answer.outputTokens,
            },
          },
        });
        event("turn/completed", {
          turn: { id: "controlled-turn", status: "completed", items: [] },
        });
      }
      result = { turn: { id: "controlled-turn" } };
      break;
    }
    case "turn/interrupt":
      await writeFile(join(dir, "fixture-interrupted"), "yes");
      notify({
        method: "turn/completed",
        params: {
          threadId: "controlled-thread",
          turn: { id: "controlled-turn", status: "interrupted" },
        },
      });
      break;
    case "thread/delete":
      break;
    default:
      throw new Error("Unexpected Codex command");
  }
  notify({ id, result });
}
