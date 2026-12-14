import assert from "node:assert/strict";
import test from "node:test";
import { canApplyLinkInput } from "./src/link-input.ts";

test("image link input disables mailto and unsafe schemes while allowing valid image URLs", () => {
  assert.equal(
    canApplyLinkInput({ value: "mailto:user@example.com", kind: "image" }),
    false,
  );
  assert.equal(
    canApplyLinkInput({ value: "javascript:alert(1)", kind: "image" }),
    false,
  );
  assert.equal(canApplyLinkInput({ value: "   ", kind: "image" }), false);
  assert.equal(
    canApplyLinkInput({
      value: "https://example.com/photo.png",
      kind: "image",
    }),
    true,
  );
  assert.equal(
    canApplyLinkInput({ value: "assets/photo.png", kind: "image" }),
    true,
  );
  assert.equal(canApplyLinkInput({ value: "", kind: "image" }), true);
});

test("regular link input allows mailto and rejects unsafe schemes", () => {
  assert.equal(canApplyLinkInput({ value: "mailto:user@example.com" }), true);
  assert.equal(canApplyLinkInput({ value: "https://example.com" }), true);
  assert.equal(canApplyLinkInput({ value: "javascript:alert(1)" }), false);
  assert.equal(canApplyLinkInput({ value: "" }), true);
});

test("a thread reference applies as a link but not as an image", () => {
  const reference = "thread://0f8fad5b-d9cb-469f-a165-70867728950e";
  assert.equal(canApplyLinkInput({ value: reference }), true);
  assert.equal(canApplyLinkInput({ value: reference, kind: "image" }), false);
});
