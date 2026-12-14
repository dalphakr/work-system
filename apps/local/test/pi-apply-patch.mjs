import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codingTools } from "../src/pi/coding-tools.ts";

function context(cwd, decision) {
  const items = [];
  const approvals = [];
  return {
    items,
    approvals,
    ctx: {
      cwd,
      signal: new AbortController().signal,
      permission: decision ? "ask" : "full-access",
      approve: async (request) => {
        approvals.push(request);
        return { decision };
      },
      record: {
        notify() {},
        started: (item) => items.push(["started", item]),
        completed: (item) => items.push(["completed", item]),
        subagent() {
          throw new Error("unused");
        },
      },
    },
  };
}
const options = (patches) => ({
  readOnly: false,
  threadId: crypto.randomUUID(),
  images: false,
  patches,
});

test("apply_patch edits, adds, moves and deletes files as one file change card (04 3-7, 5-3)", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-apply-patch-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(
    join(cwd, "app.py"),
    'def greet():\n    print("Hi")\n\ngreet()\n',
  );
  await writeFile(join(cwd, "old.txt"), "old\n");
  await writeFile(join(cwd, "obsolete.txt"), "gone\n");
  assert.equal(
    codingTools(context(cwd).ctx, options(false)).some(
      (tool) => tool.name === "apply_patch",
    ),
    false,
  );
  const patch = [
    "*** Begin Patch",
    "*** Update File: app.py",
    "@@ def greet():",
    '-    print("Hi")',
    '+    print("Hello, world!")',
    "*** Add File: notes/hello.txt",
    "+Hello",
    "+world",
    "*** Update File: old.txt",
    "*** Move to: new.txt",
    "-old",
    "+new",
    "*** Delete File: obsolete.txt",
    "*** End Patch",
  ].join("\n");

  // Declining the card leaves every file as it was.
  const declined = context(cwd, "decline");
  const tool = (c) =>
    codingTools(c.ctx, options(true)).find((x) => x.name === "apply_patch");
  await assert.rejects(
    tool(declined).execute("call_1", { input: patch }),
    /denied/,
  );
  assert.equal(declined.approvals.length, 1);
  assert.deepEqual(
    declined.items.map(([phase, item]) => [phase, item.status]),
    [
      ["started", "inProgress"],
      ["completed", "declined"],
    ],
  );
  assert.equal(existsSync(join(cwd, "notes/hello.txt")), false);
  assert.equal(existsSync(join(cwd, "obsolete.txt")), true);

  const accepted = context(cwd, "accept");
  const result = await tool(accepted).execute("call_2", { input: patch });
  assert.equal(
    result.content[0].text,
    "Success. Updated the following files:\nM app.py\nA notes/hello.txt\nD old.txt\nA new.txt\nD obsolete.txt",
  );
  assert.equal(
    await readFile(join(cwd, "app.py"), "utf8"),
    'def greet():\n    print("Hello, world!")\n\ngreet()\n',
  );
  assert.equal(
    await readFile(join(cwd, "notes/hello.txt"), "utf8"),
    "Hello\nworld",
  );
  assert.equal(await readFile(join(cwd, "new.txt"), "utf8"), "new\n");
  assert.equal(existsSync(join(cwd, "old.txt")), false);
  assert.equal(existsSync(join(cwd, "obsolete.txt")), false);
  // One card and one work log row list every file of the patch.
  assert.equal(accepted.approvals.length, 1);
  const [, completed] = accepted.items.at(-1);
  assert.equal(completed.status, "completed");
  assert.deepEqual(
    completed.changes.map((c) => [c.path.slice(cwd.length + 1), c.kind.type]),
    [
      ["app.py", "update"],
      ["notes/hello.txt", "add"],
      ["old.txt", "delete"],
      ["new.txt", "add"],
      ["obsolete.txt", "delete"],
    ],
  );
  assert.match(
    completed.changes[0].diff,
    /- {4}print\("Hi"\)\n\+ {4}print\("Hello, world!"\)/,
  );

  // A patch whose context isn't in the file changes nothing and says why.
  await assert.rejects(
    tool(context(cwd)).execute("call_3", {
      input:
        "*** Begin Patch\n*** Update File: app.py\n-missing line\n+x\n*** End Patch",
    }),
    /Invalid Context/,
  );
});
