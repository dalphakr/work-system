import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { codexApproval } from "../src/codex-approval.ts";
import { requestCard } from "../src/codex-requests.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("a managed checkpoint with no one-time decision is unsupported (04 5-3, 5-9)", () => {
  const card = requestCard("item/commandExecution/requestApproval", {
    kind: "humanCommand",
    command: null,
    availableDecisions: ["acceptForSession"],
  });
  assert.deepEqual([card.kind, card.choices], ["unknown", []]);
  assert.deepEqual(card.respond({ unsupported: true }).log, {
    unsupported: true,
  });
  assert.throws(() => card.respond({ decision: "acceptForSession" }));
});

test("approval decisions stay inside the offered command or permission profile", () => {
  const request = {
    network: { enabled: false },
    fileSystem: {
      entries: [
        {
          access: "read",
          path: {
            type: "special",
            value: { kind: "project_roots", subpath: "docs" },
          },
        },
      ],
      globScanMaxDepth: 1,
    },
  };
  const approval = codexApproval("item/permissions/requestApproval", {
    permissions: request,
    cwd: "fixture",
  });
  assert.deepEqual(approval.response("allow"), {
    permissions: request,
    scope: "turn",
  });
  assert.deepEqual(approval.response("session"), {
    permissions: request,
    scope: "session",
  });
  assert.deepEqual(approval.response("deny"), {
    permissions: {},
    scope: "turn",
  });
  assert.throws(() =>
    codexApproval("item/permissions/requestApproval", {
      permissions: { fileSystem: { unrecognized: true } },
    }),
  );
  const command = codexApproval("item/commandExecution/requestApproval", {
    command: "git status",
    availableDecisions: ["accept", "cancel"],
    additionalPermissions: request,
  });
  assert.deepEqual(command.decisions, ["deny", "allow"]);
  assert.deepEqual(command.response("deny"), { decision: "cancel" });
  assert.match(command.target, /globScanMaxDepth/);
});

async function mappedFixture(t, extra = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "permission card ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, "selected repo");
  await git(dir, "init", "-b", "main", repo);
  await git(
    repo,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/permissions.git",
  );
  const env = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "runtime"),
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/codex.mjs", import.meta.url),
    ),
    WS_FIXTURE_PERMISSION_CARD: "1",
    ...extra,
  };
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  const rt = new Runtime();
  t.after(() => rt.close());
  await rt.parent({
    type: "bind",
    accountId: "tester",
    serverOrigin: "https://example.invalid",
  });
  await rt.projects.command("local.connectFolder", {
    projectId: "project",
    repository: "fixture/permissions",
    defaultBranch: "main",
    method: "existing",
    ...(await rt.projects.grant(repo)),
  });
  const payload = {
    channelId: "channel",
    projectId: "project",
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    prompt: "edit fixture note",
  };
  return { rt, repo, payload };
}
function watch(rt, threadId) {
  const read = () => rt.command("local.agent.read", { threadId });
  async function until(f) {
    for (let i = 0; i < 100; i++) {
      const value = f(await read());
      if (value) return value;
      await wait(20);
    }
    assert.fail("Fixture did not reach expected state.");
  }
  return until;
}
test("a file-scoped native permissions request waits for a decision before the fixture edits its selected repository", async (t) => {
  const { rt, repo, payload } = await mappedFixture(t);
  const { threadId } = await rt.command("local.agent.start", payload);
  const until = watch(rt, threadId);
  const path = join(repo, "approved-note.md");
  for (const decision of ["deny", "allow"]) {
    if (decision === "allow")
      await rt.command("local.agent.reply", { threadId, prompt: "try again" });
    const card = await until(
      (v) => v.runs.at(-1).state === "waiting_approval" && v.approvals[0],
    );
    assert.ok(card.target.includes(path));
    assert.equal(card.turnScoped, true);
    await assert.rejects(readFile(path), { code: "ENOENT" });
    await rt.command("local.agent.approve", {
      threadId,
      requestId: card.id,
      decision,
    });
    const run = await until(
      (v) => v.runs.at(-1).state === "completed" && v.runs.at(-1),
    );
    const { scope, permissions } = JSON.parse(run.answer);
    assert.equal(scope, "turn");
    if (decision === "deny") {
      assert.deepEqual(permissions, {});
      await assert.rejects(readFile(path), { code: "ENOENT" });
    } else {
      assert.deepEqual(permissions, {
        fileSystem: {
          entries: [{ access: "write", path: { type: "path", path } }],
        },
      });
      assert.equal(await readFile(path, "utf8"), "Approved fixture edit");
    }
    await assert.rejects(
      rt.command("local.agent.approve", {
        threadId,
        requestId: card.id,
        decision: "allow",
      }),
    );
  }
});

test("read approval, denial and withdrawal retain one unchanged file", async (t) => {
  for (const outcome of ["allow", "deny", "withdraw"]) {
    await t.test(outcome, async (t) => {
      const { rt, repo, payload } = await mappedFixture(t, {
        WS_FIXTURE_PERMISSION_READ: outcome,
      });
      const folder = join(repo, "qa"),
        path = join(folder, "desktop-update-agent.md");
      await mkdir(folder);
      await writeFile(path, "existing acceptance note");
      const { threadId } = await rt.command("local.agent.start", payload);
      const until = watch(rt, threadId);
      const card = await until(
        (v) => v.runs[0].state === "waiting_approval" && v.approvals[0],
      );
      assert.equal(card.turnScoped, true);
      assert.ok(card.target.includes(path));
      if (outcome === "withdraw") {
        await until(
          (v) => v.runs[0].state === "running" && !v.approvals.length,
        );
        await assert.rejects(
          rt.command("local.agent.approve", {
            threadId,
            requestId: card.id,
            decision: "allow",
          }),
          (e) => e.code === "approval_expired",
        );
        await rt.command("local.agent.stop", { threadId });
      } else {
        await rt.command("local.agent.approve", {
          threadId,
          requestId: card.id,
          decision: outcome,
        });
        const result = await until(
          (v) =>
            v.runs[0].state === "completed" && JSON.parse(v.runs[0].answer),
        );
        assert.deepEqual(result, {
          permissions:
            outcome === "allow"
              ? {
                  fileSystem: {
                    entries: [{ access: "read", path: { type: "path", path } }],
                  },
                }
              : {},
          scope: "turn",
        });
      }
      assert.equal(await readFile(path, "utf8"), "existing acceptance note");
      assert.equal(
        (
          await git(repo, "status", "--porcelain=v1", "--untracked-files=all")
        ).trimEnd(),
        "?? qa/desktop-update-agent.md",
      );
    });
  }
});

test("unavailable feature and already enabled versions launch without a config override", async (t) => {
  for (const support of ["absent", "no-list", "removed", "enabled"]) {
    await t.test(support, async (t) => {
      const { rt, payload } = await mappedFixture(t, {
        WS_FIXTURE_PERMISSION_SUPPORT: support,
        WS_FIXTURE_PERMISSION_READ: "deny",
      });
      const { threadId } = await rt.command("local.agent.start", payload);
      const until = watch(rt, threadId);
      const card = await until((v) => v.approvals[0]);
      assert.equal(card.turnScoped, support === "enabled");
      await rt.command("local.agent.approve", {
        threadId,
        requestId: card.id,
        decision: "deny",
      });
      await until((v) => v.runs[0].state === "completed");
    });
  }
});
