import assert from "node:assert/strict";
import test from "node:test";
import {
  compactionFailure,
  compactionNotice,
} from "../src/features/conversations/agent-run-compaction.ts";

const started = "2026-12-02T03:00:00.000Z";
const finished = "2026-12-02T03:00:20.000Z";
const compaction = (state, extra = {}) => ({
  id: `c-${state}`,
  runId: "run-1",
  state,
  startedAt: started,
  ...extra,
});

test("Compact context rows read Compacting context…, then Context compacted or the error (04 4-16)", () => {
  const [running, completed, failed] = [
    compaction("running"),
    compaction("completed", { finishedAt: finished }),
    compaction("failed", { finishedAt: finished, error: "Codex is offline." }),
  ].map(compactionNotice);
  assert.deepEqual(
    [running.message, running.streaming, running.category],
    ["Compacting context…", true, "compaction"],
  );
  assert.deepEqual(
    [completed.message, completed.streaming, completed.category],
    ["Context compacted", false, "compaction"],
  );
  assert.deepEqual(
    [failed.message, failed.streaming, failed.category],
    ["Codex is offline.", false, "error"],
  );
});

test("Try again stays for the latest failed compaction until a later turn starts (04 4-16)", () => {
  const failed = compaction("failed", { error: "Codex is offline." });
  const earlier = { createdAt: "2026-12-02T02:59:00.000Z" };
  const later = { createdAt: "2026-12-02T03:01:00.000Z" };
  assert.equal(compactionFailure([failed], [earlier]), failed);
  assert.equal(compactionFailure([failed], [earlier, later]), undefined);
  assert.equal(
    compactionFailure([failed, compaction("completed")], [earlier]),
    undefined,
  );
  assert.equal(compactionFailure([], [earlier]), undefined);
});
