import assert from "node:assert/strict";
import test from "node:test";
import { canLeaveChannel } from "../src/features/conversations/channel-actions.ts";

test("participants can leave default and regular workspace or project channels (01 C-03, C-07)", () => {
  for (const type of ["workspace", "project"]) {
    assert.equal(
      canLeaveChannel({ type, joined: true, isDefault: true }),
      true,
    );
    assert.equal(
      canLeaveChannel({ type, joined: true, isDefault: false }),
      true,
    );
    assert.equal(
      canLeaveChannel({ type, joined: false, isDefault: true }),
      false,
    );
    assert.equal(
      canLeaveChannel({ type, joined: false, isDefault: false }),
      false,
    );
  }
});

test("file comment channels and 1:1 or self direct conversations do not offer channel leave (06 FC-04)", () => {
  for (const type of ["file", "dm", "self"]) {
    assert.equal(
      canLeaveChannel({ type, joined: true, isDefault: false }),
      false,
    );
    assert.equal(
      canLeaveChannel({ type, joined: false, isDefault: false }),
      false,
    );
  }
});
