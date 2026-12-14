import assert from "node:assert/strict";
import test from "node:test";
import {
  channelReadCursorOf,
  isPostAfterReadCursor,
  isReadCursorEarlier,
} from "../src/features/conversations/read-cursor.ts";

test("UR-01 & UR-04 web read cursor distinguishes same-millisecond posts and Mark as unread", () => {
  const sameMs = "2026-12-07T00:00:00.000Z";
  const postA = {
    id: "00000000-0000-4000-8000-000000000001",
    publishedAt: sameMs,
    createdAt: sameMs,
  };
  const postB = {
    id: "00000000-0000-4000-8000-000000000002",
    publishedAt: sameMs,
    createdAt: sameMs,
  };

  // Legacy time-only cursor treats same-ms posts as read and later-ms posts as unread.
  const legacy = channelReadCursorOf({ lastReadAt: sameMs });
  assert.equal(isPostAfterReadCursor(postA, legacy), false);
  assert.equal(isPostAfterReadCursor(postB, legacy), false);
  assert.equal(
    isPostAfterReadCursor(
      { ...postB, publishedAt: "2026-12-07T00:00:00.001Z" },
      legacy,
    ),
    true,
  );

  // Inclusive tuple cursor at postA leaves postB unread in the exact same ms.
  const atA = channelReadCursorOf({
    lastReadAt: sameMs,
    lastReadCreatedAt: sameMs,
    lastReadId: postA.id,
    lastReadExclusive: false,
  });
  assert.equal(isPostAfterReadCursor(postA, atA), false);
  assert.equal(isPostAfterReadCursor(postB, atA), true);

  // Exclusive Mark as unread cursor at postB marks postB unread while keeping postA read.
  const unreadB = channelReadCursorOf({
    lastReadAt: sameMs,
    lastReadCreatedAt: sameMs,
    lastReadId: postB.id,
    lastReadExclusive: true,
  });
  assert.equal(isPostAfterReadCursor(postA, unreadB), false);
  assert.equal(isPostAfterReadCursor(postB, unreadB), true);

  // Moving from inclusive postB to exclusive postB is strictly earlier (pauses auto-read).
  const atB = channelReadCursorOf({
    lastReadAt: sameMs,
    lastReadCreatedAt: sameMs,
    lastReadId: postB.id,
    lastReadExclusive: false,
  });
  assert.ok(unreadB && atB);
  assert.equal(isReadCursorEarlier(unreadB, atB), true);
  assert.equal(isReadCursorEarlier(atB, unreadB), false);
});
