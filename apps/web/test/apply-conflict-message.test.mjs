import assert from "node:assert/strict";
import test from "node:test";
import { resolutionFailureMessage } from "../src/features/structured-data/apply-conflicts.ts";

test("the stale choice prompt reflects the values the member can actually see", () => {
  const stale = {
    code: "conflict",
    message:
      "This conflict is out of date. Reopen it to review the current values.",
  };
  assert.equal(
    resolutionFailureMessage(stale, "B", "C"),
    "The original changed. Review the current values and choose again.",
  );
  assert.equal(resolutionFailureMessage(stale, "B", undefined), stale.message);
  assert.equal(resolutionFailureMessage(stale, "B", "B"), stale.message);
  const pending = {
    code: "conflict",
    message: "Recover the pending apply request first.",
  };
  assert.equal(resolutionFailureMessage(pending, "B", "C"), pending.message);
  const failed = {
    code: "unavailable",
    message: "Original data cannot be inspected now.",
  };
  assert.equal(resolutionFailureMessage(failed, "B", "C"), failed.message);
});
