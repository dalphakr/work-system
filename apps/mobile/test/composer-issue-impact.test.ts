import assert from "node:assert/strict";
import test from "node:test";
import { issuePullEffect, issueStatus } from "@work-system/protocol/projects";
import {
  activePull,
  desktopEffect,
  desktopNotice,
  desktopSubtitle,
} from "../src/composer-issue-impact.ts";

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
  assert.equal(desktopEffect("closed", links)?.label, "Closes #6");
  assert.equal(
    activePull({ pulls: [{ ...first, state: "open" }, next] }),
    undefined,
  );
  assert.equal(desktopEffect("completed", { pulls: [first] }), undefined);
});

const opened = { threadId: "files", number: 14, state: "open" } as const;

test("status choices follow the server for every pull lifecycle including partial merges", () => {
  for (const state of [
    "draft",
    "open",
    "files_merged",
    "closed",
    "merged",
  ] as const) {
    for (const status of issueStatus.options) {
      const effect = desktopEffect(status, { pulls: [{ ...opened, state }] });
      assert.equal(
        effect?.kind,
        issuePullEffect(status, state),
        `${state} to ${status}`,
      );
    }
  }
  for (const state of ["draft", "open"] as const) {
    const links = {
      pulls: [],
      dataPull: { threadId: "data", dataVersion: 1, state },
    };
    for (const status of issueStatus.options) {
      const kind = issuePullEffect(status, state);
      const effect = desktopEffect(status, links);
      assert.equal(effect?.kind, kind === "merge" ? "apply" : kind);
      if (effect) assert.doesNotMatch(effect.message, /#|merge/i);
    }
  }
  for (const status of issueStatus.options) {
    assert.equal(desktopEffect(status, undefined), undefined);
    assert.equal(desktopEffect(status, { pulls: [] }), undefined);
  }
});

test("pending checks and a draft explain the live hold before the desktop action", () => {
  const pending = {
    ...opened,
    dataVersion: 2,
    checksState: "pending",
  } as const;
  const waiting = desktopEffect("completed", { pulls: [pending] });
  assert.ok(waiting);
  assert.equal(waiting.label, "Checks are running");
  assert.equal(
    desktopSubtitle(waiting, true),
    "Desktop only\u00a0·\nChecks are running",
  );
  assert.deepEqual(desktopNotice("completed", "DSH-001", waiting), {
    title: "Complete DSH\u2011001 on desktop",
    message:
      "Checks are still running on pull request #14. Completing this issue also merges it and applies its data changes, which the mobile app can't do. Finish this in Work System on a computer.",
    threadId: "files",
    dismiss: "Cancel",
  });
  assert.equal(
    desktopEffect("closed", { pulls: [pending] })?.label,
    "Closes #14",
  );
  assert.equal(desktopEffect("need_review", { pulls: [pending] }), undefined);
  const draft = { pulls: [{ ...pending, state: "draft" as const }] };
  const completed = desktopEffect("completed", draft);
  assert.equal(completed?.label, "Pull request is a draft");
  assert.match(
    completed?.message ?? "",
    /^Pull request #14 is still a draft\./,
  );
  const ready = desktopEffect("need_review", draft);
  assert.ok(ready);
  assert.equal(ready.label, "Marks #14 ready");
  assert.equal(
    desktopNotice("need_review", "DSH-001", ready).title,
    "Move DSH\u2011001 to Need review on desktop",
  );
  assert.match(
    ready.message,
    /marks draft pull request #14 as ready for review/,
  );
});

test("the mixed menu retains the file number and the data effect on both platforms", () => {
  const file = { ...opened, dataVersion: 2, checksState: "passing" } as const;
  const effect = desktopEffect("completed", { pulls: [file] });
  assert.ok(effect);
  assert.equal(
    desktopSubtitle(effect, false),
    "Desktop only\u00a0· Merges #14 and applies its data changes",
  );
  assert.equal(
    desktopSubtitle(effect, true),
    "Desktop only\u00a0·\nMerges\u00a0#14 and applies its data changes",
  );
  assert.match(
    effect.message,
    /can't change pull requests or apply data changes/,
  );
  assert.equal(
    desktopEffect("completed", { pulls: [{ ...file, state: "files_merged" }] })
      ?.label,
    "Applies its data changes",
  );
  assert.equal(
    desktopEffect("completed", {
      pulls: [{ ...opened, checksState: "failing" }],
    })?.label,
    "Merges #14",
  );
});
