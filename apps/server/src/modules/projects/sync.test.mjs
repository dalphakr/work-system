import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  projectIssues,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import {
  projectContentSchedule,
  startProjectPolling,
  syncProjects,
} from "./sync.ts";

test("polls PRs every 30 seconds while access jobs and permissions keep their cadence", async (t) => {
  let fire;
  const timer = { unref() {} };
  t.mock.method(globalThis, "setInterval", (callback, ms) => {
    assert.equal(ms, 30_000);
    fire = callback;
    return timer;
  });
  const clear = t.mock.method(globalThis, "clearInterval");
  const calls = [];
  let now = 0;
  const stalled = Promise.withResolvers();
  const stop = startProjectPolling(async (due, stopped) => {
    calls.push({ now, ...due });
    if (now === 630) {
      await stalled.promise;
      assert.equal(stopped(), true);
    }
  });
  await setImmediate();
  for (now = 30; now <= 630; now += 30) {
    fire();
    await setImmediate();
  }
  assert.equal(calls.length, 22);
  assert.deepEqual(
    calls.filter((c) => c.maintenance).map((c) => c.now),
    [0, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600],
  );
  assert.deepEqual(
    calls.filter((c) => c.permissions).map((c) => c.now),
    [0, 600],
  );
  fire();
  const closing = stop();
  fire();
  assert.equal(calls.length, 22);
  assert.deepEqual(clear.mock.calls[0].arguments, [timer]);
  stalled.resolve();
  await closing;
});

test("a 30-second tick also checks files when the project has no PRs or maintenance jobs", async () => {
  const tables = [];
  let transactions = 0;
  const db = {
    select() {
      return {
        from(table) {
          tables.push(table);
          if (table === projects)
            return {
              innerJoin: () => ({
                where: () => [
                  {
                    project: { id: "project", workspaceId: "workspace" },
                    owner: "member",
                  },
                ],
              }),
            };
          assert([projectIssues, projectPulls].includes(table));
          return { where: () => [] };
        },
      };
    },
    async transaction() {
      transactions++;
    },
  };
  await syncProjects(
    db,
    () => assert.fail("No writes expected"),
    false,
    () => false,
    false,
  );
  assert.deepEqual(tables, [projects, projectIssues, projectPulls]);
  assert.equal(transactions, 1);
});

test("each project follows its workspace's verified delivery state across a mode change", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now * 1000);
  const verified = new Set(["A"]);
  let unavailable = false;
  const schedule = projectContentSchedule(async () => {
    if (unavailable) throw new Error("state unavailable");
    return verified;
  });
  const projects = [
    { id: "a1", workspaceId: "A" },
    { id: "a2", workspaceId: "A" },
    { id: "b", workspaceId: "B" },
  ];
  const checked = async (seconds) => {
    now = seconds;
    const due = await schedule();
    return projects.filter(due).map((p) => p.id);
  };
  assert.deepEqual(await checked(0), ["a1", "a2", "b"]);
  for (let second = 30; second < 300; second += 30)
    assert.deepEqual(await checked(second), ["b"]);
  assert.deepEqual(await checked(300), ["a1", "a2", "b"]);
  verified.delete("A");
  verified.add("B");
  assert.deepEqual(await checked(330), ["a1", "a2"]);
  projects.push({ id: "b2", workspaceId: "B" });
  assert.deepEqual(await checked(360), ["a1", "a2", "b2"]);
  unavailable = true;
  assert.deepEqual(await checked(390), ["a1", "a2", "b", "b2"]);
  unavailable = false;
  assert.deepEqual(await checked(420), ["a1", "a2"]);
  assert.deepEqual(await checked(690), ["a1", "a2", "b", "b2"]);
});
