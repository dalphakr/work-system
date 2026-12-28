import assert from "node:assert/strict";
import test from "node:test";
import { replyDay } from "../src/reply-day.tsx";

test("a reply or interrupted send only starts a divider on a new local day", () => {
  const late = new Date(2026, 11, 26, 23, 59);
  const now = new Date(2026, 11, 27, 0, 1);
  const next = new Date(2026, 11, 27, 0, 3);
  assert.equal(replyDay(late.toISOString(), now.getTime(), now), "Today");
  assert.equal(replyDay(now.toISOString(), next.getTime(), next), undefined);
  assert.equal(
    replyDay(late.getTime(), now.toISOString(), new Date(2027, 0, 1)),
    "Sunday, December 27, 2026",
  );
  assert.equal(replyDay(late.toISOString(), undefined, now), undefined);
  assert.equal(replyDay(undefined, now.getTime(), now), undefined);
});
