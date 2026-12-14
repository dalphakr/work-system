import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { claudeSkillPrompt, skillReferences } from "../src/prompt-skills.ts";
import { Runtime } from "../src/runtime.ts";

test("skill chips resolve only against the selected device catalog, including a skill-only native turn", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "skill input ")),
    trace = join(dir, "turns");
  const variables = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WS_SIDE_TRACE: trace,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/side-harness.mjs", import.meta.url),
    ),
  };
  for (const [k, v] of Object.entries(variables)) process.env[k] = v;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of Object.keys(variables)) delete process.env[k];
    await rm(dir, { force: true, recursive: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "w",
    serverOrigin: "https://fixture.invalid",
  });
  const conn = {
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    expectedMemberId: "owner",
    expectedWorkspaceId: "w",
  };
  const list = await rt.command("local.agent.listActions", conn);
  assert.equal(list.actions[0].id, "skill://codex/qa-skill");
  assert.equal(list.actions[0].available, true);
  assert(!JSON.stringify(list).includes("SKILL.md"));
  await assert.rejects(
    rt.command("local.agent.listActions", { ...conn, connectionId: "other" }),
    { code: "invalid_connection" },
  );
  const chip = "[/qa-skill](skill://codex/qa-skill)";
  async function submit(prompt) {
    const { threadId, runId } = await rt.command("local.agent.start", {
      ...conn,
      channelId: "c",
      model: "fixture",
      prompt,
      context: "Context fixture",
    });
    for (let i = 0; i < 150; i++) {
      const { runs, thread } = await rt.command("local.agent.read", {
        threadId,
      });
      if (runs[0].endedAt)
        return {
          run: runs[0],
          thread,
          events: await rt.command("local.agent.events", { threadId, runId }),
        };
      await delay(25);
    }
    assert.fail("Skill turn timeout");
  }
  const only = await submit(chip),
    mixed = await submit("before " + chip + " after");
  const requests = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  const skill = fileURLToPath(
    new URL("../skills/work-system-plugin/SKILL.md", import.meta.url),
  );
  assert.match(await readFile(skill, "utf8"), /^name: work-system-plugin$/m);
  // 04 9-16: every run gets the work-system skill's SKILL.md path.
  const workSystemSkill = fileURLToPath(
    new URL("../skills/work-system/SKILL.md", import.meta.url),
  );
  assert.match(await readFile(workSystemSkill, "utf8"), /^name: work-system$/m);
  const starts = requests.filter((x) => x.method === "thread/start");
  assert.equal(starts.length, 2);
  for (const start of starts) {
    assert.ok(
      start.params.developerInstructions.includes(JSON.stringify(skill)),
    );
    assert.ok(
      start.params.developerInstructions.includes(
        `Read the work-system skill before you change anything other people can see.`,
      ),
    );
    assert.ok(
      start.params.developerInstructions.includes(
        JSON.stringify(workSystemSkill),
      ),
    );
    assert.match(
      start.params.developerInstructions,
      /Actions that can't be undone, such as deleting, publishing, merging, closing, and archiving, take two calls\./,
    );
  }
  const records = requests.filter((x) => x.method === "turn/start");
  assert.equal(only.run.state, "completed");
  assert.equal(only.run.prompt, chip);
  // A skill-only prompt keeps the same context prefix as a mixed prompt, and
  // both close the <request> block after the prompt (04 8-7).
  assert.deepEqual(
    records[0].params.input.map((i) => i.type),
    ["text", "skill", "text"],
  );
  assert.equal(records[0].params.input.at(-1).text, "\n</request>");
  assert.equal(
    records[0].params.input[0].text,
    records[1].params.input[0].text,
  );
  const native = records[0].params.input[1];
  assert.equal(native.type, "skill");
  assert.equal(native.name, "qa-skill");
  assert(native.path.endsWith("SKILL.md"));
  for (const result of [only, mixed]) {
    assert(!JSON.stringify(result.events).includes(native.path));
    assert(!result.run.answer.includes("SKILL.md"));
  }
  assert.deepEqual(
    records[1].params.input.map((i) => i.type),
    ["text", "text", "skill", "text", "text"],
  );
  assert.equal(records[1].params.input[1].text, "before ");
  assert.equal(records[1].params.input.at(-2).text, " after");
  assert.equal(records[1].params.input.at(-1).text, "\n</request>");
  const unavailable = await submit("[/removed](skill://codex/removed)");
  assert.equal(
    unavailable.run.error,
    "removed is not available on this device.",
  );
  assert.equal(
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse)
      .filter((x) => x.method === "turn/start").length,
    2,
  );
  assert.deepEqual(skillReferences("`" + chip + "`", "codex"), []);
  assert.throws(() => skillReferences(chip, "claude"), {
    code: "skill_unavailable",
  });
  const claude = "[/qa-skill](skill://claude/qa-skill)";
  assert.equal(
    claudeSkillPrompt(claude, "Context\n" + claude, [
      { name: "qa-skill", enabled: true },
    ]),
    "/qa-skill Context",
  );
});

test("Review offers the git targets and runs Codex review/start, and skills/changed refreshes the list (04 4-15)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "codex review ")),
    trace = join(dir, "turns");
  const variables = {
    WORK_SYSTEM_LOCAL_DATA_DIR: dir,
    WS_SIDE_TRACE: trace,
    WORK_SYSTEM_CODEX_PATH: fileURLToPath(
      new URL("./fixtures/side-harness.mjs", import.meta.url),
    ),
  };
  for (const [k, v] of Object.entries(variables)) process.env[k] = v;
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const k of Object.keys(variables)) delete process.env[k];
    await rm(dir, { force: true, recursive: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "w",
    serverOrigin: "https://fixture.invalid",
  });
  const conn = {
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    expectedMemberId: "owner",
    expectedWorkspaceId: "w",
    workspaceName: "Review",
  };
  // Outside a git working tree only the skills are offered.
  const plain = await rt.command("local.agent.listActions", conn);
  assert(!plain.actions.some((a) => a.kind === "command"));
  const folder = (
    await rt.command("local.agent.workspaceFolder.get", {
      workspaceName: "Review",
    })
  ).path;
  await mkdir(folder, { recursive: true });
  const git = (...args) =>
    execFileSync("git", ["-C", folder, ...args], { encoding: "utf8" });
  git("init", "-q");
  await writeFile(join(folder, "note.md"), "first\n");
  git("add", ".");
  git(
    "-c",
    "user.name=QA",
    "-c",
    "user.email=qa@example.com",
    "commit",
    "-qm",
    "Add note",
  );
  const sha = git("rev-parse", "HEAD").trim();
  const listed = await rt.command("local.agent.listActions", conn);
  const review = listed.actions.find((a) => a.kind === "command");
  assert.equal(review.command, "review");
  assert.equal(review.name, "Review");
  assert.deepEqual(
    review.targets.map((target) => [target.label, JSON.parse(target.id)]),
    [
      ["Uncommitted changes", { type: "uncommittedChanges" }],
      ["Last commit", { type: "commit", sha, title: "Add note" }],
    ],
  );
  const { threadId, runId } = await rt.command("local.agent.start", {
    ...conn,
    channelId: "c",
    model: "fixture",
    prompt: "Review uncommitted changes",
    reviewTarget: JSON.parse(review.targets[0].id),
  });
  let read;
  for (let i = 0; i < 150; i++) {
    read = await rt.command("local.agent.read", { threadId });
    if (read.runs[0].endedAt) break;
    await delay(25);
  }
  assert.equal(read.runs[0].id, runId);
  assert.equal(read.runs[0].state, "completed");
  assert.equal(read.runs[0].answer, "No findings for uncommittedChanges");
  assert.deepEqual(read.runs[0].reviewTarget, { type: "uncommittedChanges" });
  const requests = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert.deepEqual(requests.find((x) => x.method === "review/start").params, {
    threadId: requests.find((x) => x.method === "thread/start").session,
    target: { type: "uncommittedChanges" },
    delivery: "inline",
  });
  assert(!requests.some((x) => x.method === "turn/start"));
  // The composer keys its skill list on this revision.
  assert.equal(read.skillsRevision, 1);
  // Claude has no review/start.
  await assert.rejects(
    rt.command("local.agent.start", {
      ...conn,
      harness: "claude",
      connectionId: rt.agents.connection("claude"),
      channelId: "c",
      prompt: "Review uncommitted changes",
      reviewTarget: { type: "uncommittedChanges" },
    }),
    { code: "review_unavailable" },
  );
});
