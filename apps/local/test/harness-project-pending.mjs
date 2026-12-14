import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HarnessProjects } from "../src/harness-projects.ts";

test("a Codex session opened while its project could not be registered joins the project once it is (04 14-8)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws harness pending "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  const projects = {
    dir,
    resolve: async () => ({
      m: { name: "Local project", repository: "fixture/repo" },
      root,
    }),
    listMappings: async () => [],
  };
  const harness = new HarnessProjects(
    projects,
    async () => undefined,
    () => {},
  );
  const calls = [];
  let reachable = false;
  const codex = {
    rpc: async (method, params) => {
      calls.push([method, params]);
      if (!reachable) throw new Error("Codex is restarting.");
      if (method === "project/list") return { data: [], nextCursor: null };
      if (method === "project/create")
        return {
          project: {
            id: "native-project",
            name: params.name,
            roots: params.roots,
            metadata: params.metadata,
          },
        };
      if (method === "thread/metadata/update" && params.threadId === "gone")
        throw new Error("thread not found: gone");
      return {};
    },
  };

  assert.equal(await harness.sync("project", codex), null);
  assert.equal((await harness.status("project")).state, "failed");
  await harness.awaitProject("project", "session-1");
  await harness.awaitProject("project", "gone");
  await harness.awaitProject("project", "session-1");

  reachable = true;
  assert.equal(await harness.sync("project", codex), "native-project");
  const updates = () =>
    calls.filter(([method]) => method === "thread/metadata/update");
  assert.deepEqual(updates(), [
    [
      "thread/metadata/update",
      { threadId: "session-1", projectId: "native-project" },
    ],
    [
      "thread/metadata/update",
      { threadId: "gone", projectId: "native-project" },
    ],
  ]);

  // Joined sessions are not moved again by the next registration.
  calls.length = 0;
  await harness.sync("project", codex);
  assert.deepEqual(updates(), []);
});
