import assert from "node:assert/strict";
import test from "node:test";
import { activePull, desktopEffect } from "../src/composer-issue-impact.ts";

test("a mixed pull is one destination and stops requiring a merge once its files land", () => {
  const pull = {
    threadId: "work",
    number: 27,
    state: "open",
    dataVersion: 3,
  } as const;
  const dataPull = {
    threadId: pull.threadId,
    state: pull.state,
    dataVersion: 3,
  };
  const mixed = { pulls: [pull], dataPull };
  assert.equal(desktopEffect("need_review", mixed), undefined);
  const action = desktopEffect("completed", mixed);
  assert.equal(action?.threadId, pull.threadId);
  assert.match(
    action?.message ?? "",
    /merges pull request #27 and applies its data changes/,
  );
  const partial = {
    pulls: [{ ...pull, state: "files_merged" as const }],
    dataPull,
  };
  assert.equal(desktopEffect("completed", partial)?.kind, "apply");
  assert.equal(desktopEffect("closed", partial), undefined);
  const standalone = desktopEffect("completed", { pulls: [], dataPull });
  assert.equal(standalone?.kind, "apply");
  assert.doesNotMatch(standalone?.message ?? "", /#|merges/);
});

test("only an identified active pull can be opened from a status explanation", () => {
  const first = { threadId: "old", number: 5, state: "closed" } as const;
  const next = { threadId: "new", number: 6, state: "draft" } as const;
  const links = { pulls: [first, next] };
  assert.equal(desktopEffect("need_review", links)?.threadId, next.threadId);
  assert.equal(desktopEffect("closed", links)?.label, "Closes pull request #6");
  assert.equal(
    activePull({ pulls: [{ ...first, state: "open" }, next] }),
    undefined,
  );
  assert.equal(desktopEffect("completed", { pulls: [first] }), undefined);
});
