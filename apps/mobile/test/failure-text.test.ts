import assert from "node:assert/strict";
import test from "node:test";
import { withFailureTitle } from "../src/failure-text.ts";

test("a remote failure already naming the list is read only once", () => {
  const server = "Couldn't load threads. Check your connection and try again.";
  assert.equal(withFailureTitle("Couldn’t load threads.", server), server);
  assert.equal(
    withFailureTitle("Couldn't send.", "  Couldn’t send.  "),
    "Couldn’t send.",
  );
});

test("keep a distinct cause and any relevant recovery detail", () => {
  assert.equal(
    withFailureTitle(
      "Couldn't upload.",
      "Couldn't upload this image. Use a smaller file.",
    ),
    "Couldn't upload. Couldn't upload this image. Use a smaller file.",
  );
  assert.equal(
    withFailureTitle("Couldn't save changes.", "Access revoked."),
    "Couldn't save changes. Access revoked.",
  );
  assert.equal(withFailureTitle("Couldn't share.", "   "), "Couldn't share.");
});
