import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PluginSkillCache } from "../src/plugins/skill-cache.ts";
import { Runtime } from "../src/runtime.ts";

const pluginId = "11111111-1111-4111-8111-111111111111";
const first = "22222222-2222-4222-8222-222222222222";
const second = "33333333-3333-4333-8333-333333333333";
const base64 = (text) => Buffer.from(text).toString("base64");
const skillFile = (description) =>
  `---\nname: board-review\ndescription: ${description}\n---\nReview the board.\n`;
function release(releaseId, description, withFiles) {
  return {
    pluginId,
    releaseId,
    pluginName: "Board",
    skills: [
      {
        path: "skills/board-review/SKILL.md",
        name: "board-review",
        description,
      },
    ],
    ...(withFiles && {
      files: [
        {
          path: "skills/board-review/SKILL.md",
          data: base64(skillFile(description)),
        },
        { path: "skills/board-review/notes.md", data: base64("notes") },
        { path: "manifest.json", data: base64("{}") },
      ],
    }),
  };
}
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

test("07 AG-04 caches each enabled plugin's skills by release on the device", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plugin skills "));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const calls = [];
  let answer;
  const cache = new PluginSkillCache(dir, async (cachedReleaseIds) => {
    calls.push(cachedReleaseIds);
    if (answer instanceof Error) throw answer;
    return answer;
  });

  answer = { plugins: [release(first, "Check cards", true)] };
  const [skill] = await cache.sync();
  assert.deepEqual(calls.at(-1), []);
  assert.equal(skill.pluginName, "Board");
  assert.equal(skill.name, "board-review");
  assert.equal(
    skill.path,
    join(dir, pluginId, first, "skills/board-review/SKILL.md"),
  );
  assert.match(await readFile(skill.path, "utf8"), /Review the board/);
  assert.equal(
    await readFile(
      join(dir, pluginId, first, "skills/board-review/notes.md"),
      "utf8",
    ),
    "notes",
  );
  // Only the skills/ folder of a release is written.
  assert.equal(
    await exists(join(dir, pluginId, first, "manifest.json")),
    false,
  );

  // Runs that start together share one request.
  answer = { plugins: [release(first, "Check cards", false)] };
  const together = await Promise.all([cache.sync(), cache.sync()]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.at(-1), [first]);
  assert.deepEqual(together[0], together[1]);
  assert.match(await readFile(together[0][0].path, "utf8"), /Review the board/);

  // A new active release replaces the earlier one.
  answer = { plugins: [release(second, "Check columns", true)] };
  const [next] = await cache.sync();
  assert.equal(next.description, "Check columns");
  assert.equal(await exists(join(dir, pluginId, first)), false);
  assert.match(await readFile(next.path, "utf8"), /Check columns/);

  // Offline, the last synced skills stay usable.
  answer = new Error("offline");
  assert.deepEqual(await cache.sync(), [next]);

  // A plugin that is no longer enabled loses its cache.
  answer = { plugins: [] };
  assert.deepEqual(await cache.sync(), []);
  assert.equal(await exists(join(dir, pluginId)), false);
});

test("07 AG-04 a run's instructions name each plugin skill and its SKILL.md path", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "plugin skill run ")),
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
  const cache = new PluginSkillCache(join(dir, "skills"), async () => ({
    plugins: [release(first, "Check cards", true)],
  }));
  rt.agents.pluginSkills = () => cache.sync();
  const conn = {
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    expectedMemberId: "owner",
    expectedWorkspaceId: "w",
  };
  async function run(next) {
    rt.agents.pluginSkills = next;
    const { threadId } = await rt.command("local.agent.start", {
      ...conn,
      channelId: "c",
      model: "fixture",
      prompt: "Review the launch board",
      context: "Context fixture",
    });
    for (let i = 0; i < 150; i++) {
      const { runs } = await rt.command("local.agent.read", { threadId });
      if (runs[0].endedAt) return runs[0];
      await delay(25);
    }
    assert.fail("Run timeout");
  }
  const done = await run(() => cache.sync());
  assert.equal(done.state, "completed");
  // A failed sync leaves the run without plugin skills.
  const failed = await run(() => Promise.reject(Error("offline")));
  assert.equal(failed.state, "completed");
  const starts = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((x) => x.method === "thread/start");
  assert.equal(starts.length, 2);
  const path = join(
    dir,
    "skills",
    pluginId,
    first,
    "skills/board-review/SKILL.md",
  );
  const instructions = starts[0].params.developerInstructions;
  assert.ok(
    instructions.includes(
      "Available skill from the Board plugin: board-review. Check cards.",
    ),
  );
  assert.ok(instructions.includes(JSON.stringify(path)));
  assert.ok(!starts[1].params.developerInstructions.includes("board-review"));
});
