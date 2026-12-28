import assert from "node:assert/strict";
import test from "node:test";
import { compactInvite, invitePosition } from "../src/auth-layout.ts";

function bounds(top: number, height: number) {
  return { top, bottom: top + height };
}

test("Moving between Name and Password keeps the first whole field and Join in view", () => {
  for (const compact of [false, true]) {
    const view = compact ? bounds(20, 287) : bounds(62, 409);
    for (const scroll of [0, 100, 224, 350]) {
      const email = bounds(286 - scroll, 76);
      const name = bounds(email.bottom + (compact ? 24 : 20), 74);
      const gap = compact ? 12 : 20;
      const password = bounds(name.bottom + gap, 100);
      const join = bounds(password.bottom + gap + 4, 48);
      assert.equal(compactInvite(view, name, password, join), compact);
      for (const field of [name, password]) {
        const offset = invitePosition(
          view,
          [email, name, password],
          field,
          join,
          scroll,
        );
        assert.equal(
          (compact ? name : email).top + scroll - offset,
          view.top + 24,
        );
        assert.equal(
          view.bottom - (join.bottom + scroll - offset),
          compact ? 13 : 23,
        );
      }
    }
  }
});

test("A wrapped invitation stays reachable and the full viewport returns to the top", () => {
  const email = bounds(286, 120);
  const name = bounds(426, 74);
  const password = bounds(520, 100);
  const fields = [email, name, password];
  const join = bounds(644, 48);
  const view = bounds(62, 409);
  assert.equal(compactInvite(view, name, password, join), false);
  assert.equal(invitePosition(view, fields, password, join, 0), name.top - 86);
  assert.equal(invitePosition(bounds(62, 812), fields, password, join, 0), 0);
  // A taller warning or shorter keyboard viewport must not hide the active field.
  const short = bounds(20, 228);
  assert.equal(invitePosition(short, fields, name, join, 0), name.top - 44);
  assert.equal(
    invitePosition(short, fields, password, join, 0),
    password.top - 44,
  );
});
