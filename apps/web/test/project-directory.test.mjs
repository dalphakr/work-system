import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import {
  joinActiveProject,
  projectJoinFailureReason,
} from "../src/features/projects/join-project.ts";

test("an owner cannot use an older server's public Join from outside the directory", async () => {
  const calls = [];
  const owner = {
    session: { member: { role: "owner" } },
    command: async ({ name }, input) => {
      calls.push([name, input]);
      throw new CommandError("not_found", "Unknown command.", 404);
    },
  };
  await assert.rejects(joinActiveProject(owner, "design"), { status: 404 });
  assert.deepEqual(calls, [["projects.directory", { archived: false }]]);
});

test("only workspace owners check directory support before a public Join", async () => {
  for (const role of ["owner", "admin", "member"]) {
    const calls = [];
    await joinActiveProject(
      {
        session: { member: { role } },
        command: async ({ name }, input) => {
          calls.push([name, input]);
          if (name === "projects.directory")
            return { projects: [{ id: "design", archived: false }] };
          return { role: "member" };
        },
      },
      "design",
    );
    assert.deepEqual(calls, [
      ...(role === "owner"
        ? [["projects.directory", { archived: false }]]
        : []),
      ["projects.join", { projectId: "design" }],
    ]);
  }
});

test("Join explains a missing write permission without disclosing provider errors", () => {
  const denied = new CommandError(
    "repository_write_required",
    "upstream detail",
    403,
  );
  assert.equal(
    projectJoinFailureReason(denied),
    "You need write access to the GitHub repository.",
  );
  for (const [code, status, reason] of [
    ["github_error", 403, "Couldn't verify access to the GitHub repository."],
    ["not_found", 404, "This project is no longer available to join."],
    ["github_unreachable", 502, "GitHub is unavailable."],
    ["server_unreachable", 0, "Can't reach the server."],
  ]) {
    assert.equal(
      projectJoinFailureReason(
        new CommandError(code, "upstream detail", status),
      ),
      reason,
    );
  }
  assert.equal(
    projectJoinFailureReason(new Error("upstream detail")),
    undefined,
  );
});
