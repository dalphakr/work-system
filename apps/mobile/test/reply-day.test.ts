import assert from "node:assert/strict";
import test from "node:test";
import { replyDay, timelineDays } from "../src/reply-day.tsx";

test("prepending older pages keeps the existing day and never sorts a resumed send", () => {
  const at = (day: number, hour: number) =>
    new Date(2026, 11, day, hour).getTime();
  const current = at(27, 8);
  const before = at(26, 22);
  const groups = (rows: number[]) => {
    const starts: number[] = [];
    const rendered = timelineDays(
      rows,
      (time) => time,
      (time, start) => {
        if (start) starts.push(time);
        return time;
      },
    );
    return { starts, keys: rendered.map((group) => group.key) };
  };
  assert.deepEqual(groups([]).starts, []);
  const page = groups([current, at(27, 14)]);
  assert.deepEqual(page.starts, [current]);
  const earlier = groups([before, at(27, 1), current, at(27, 14), before]);
  assert.deepEqual(earlier.starts, [before, at(27, 1), before]);
  assert.equal(earlier.keys[1], page.keys[0]);
  assert.equal(new Set(earlier.keys).size, 3);
});

test("the first reply starts a day even when the original was posted today", () => {
  const now = new Date(2026, 11, 27, 0, 1);
  assert.equal(replyDay(undefined, now.getTime(), now), "Today");
  assert.equal(replyDay(undefined, "invalid", now), undefined);
  assert.equal(replyDay(undefined, undefined, now), undefined);
});

test("subsequent replies and interrupted sends only start a new local day once", () => {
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
  assert.equal(replyDay("invalid", next.getTime(), now), undefined);
});
