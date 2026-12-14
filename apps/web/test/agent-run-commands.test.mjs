import assert from "node:assert/strict";
import test from "node:test";
import { commandAction } from "../src/features/conversations/agent-run-commands.ts";

test("read, search and list commands are classified for folding (04 3-6)", () => {
  assert.equal(commandAction("/bin/zsh -lc 'rg -n \"foo\" src'"), "search");
  assert.equal(commandAction("/bin/zsh -lc \"sed -n '1,200p' a.ts\""), "read");
  assert.equal(commandAction("bash -lc 'rg --files | head -50'"), "list");
  assert.equal(commandAction("cat package.json"), "read");
  assert.equal(commandAction("ls -la apps"), "list");
  assert.equal(commandAction("find . -name '*.ts'"), "list");
  assert.equal(commandAction("cd apps/web && grep -rn useQuery src"), "search");
  assert.equal(commandAction("git grep thread.get"), "search");
  assert.equal(commandAction("git ls-files"), "list");
  assert.equal(commandAction("nl -ba src/a.ts | sed -n 1,40p"), "read");
});

test("commands that change anything or chain other work keep their own row", () => {
  for (const command of [
    "pnpm test",
    "sed -i 's/a/b/' a.ts",
    "find . -name '*.tmp' -delete",
    "cat a.ts > b.ts",
    "rg foo; rm -rf dist",
    "rg foo && pnpm build",
    "ls $(pwd)",
    "rg foo | xargs rm",
    "git status",
    "",
  ])
    assert.equal(commandAction(command), undefined, command);
});
