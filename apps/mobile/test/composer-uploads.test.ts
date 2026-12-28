import assert from "node:assert/strict";
import test from "node:test";
import { issueLabelFits } from "../src/composer-layout.ts";
import {
  inPickerOrder,
  uploadBlocker,
  uploadFailure,
  uploadPercent,
} from "../src/composer-uploads-state.ts";

test("a failed upload takes precedence over a transfer still running", () => {
  const uploading = { id: "first", file: { name: "Photo.png" } };
  const failed = {
    id: "second",
    file: { name: "Agenda.pdf" },
    error: "Connection lost.",
  };
  const next = { ...failed, id: "third" };
  assert.deepEqual(uploadBlocker([uploading, failed, next]), {
    ids: ["second", "third"],
    message: "Not sent. Try again or remove Agenda.pdf, then tap Send.",
    hint: "Not sent. Try again or remove, then tap Send.",
  });
  assert.deepEqual(uploadBlocker([uploading]), {
    ids: ["first"],
    message: "Not sent. Tap Send after Photo.png finishes uploading.",
    hint: "Not sent. Tap Send after the upload.",
  });
  assert.equal(uploadBlocker([]), undefined);
});

test("transport failure copy preserves other upload rejections", () => {
  assert.equal(
    uploadFailure(
      "Couldn't reach this workspace. Check your connection and try again.",
    ),
    "Couldn't upload. Can't reach the server.",
  );
  assert.equal(
    uploadFailure("The upload position changed."),
    "Couldn't upload. The upload position changed.",
  );
});

test("upload progress is bounded for empty files and rounds at display precision", () => {
  assert.equal(uploadPercent(0, 0), 0);
  assert.equal(uploadPercent(695, 1000), 70);
  assert.equal(uploadPercent(704, 1000), 70);
  assert.equal(uploadPercent(1000, 1000), 100);
});

test("the Issue label yields to the four full button targets at 320", () => {
  const width = 320 - 32;
  assert.ok(issueLabelFits(width, 44, 24, 52));
  assert.ok(!issueLabelFits(width, 48, 24, 52));
  assert.ok(issueLabelFits(width, 48, 16, 36));
  assert.ok(issueLabelFits(412 - 32, 48, 24, 52));
});

test("attachment order survives an earlier retry, removing a sibling and a later pick", () => {
  const a = { id: "a" },
    b = { id: "b" },
    c = { id: "c" },
    d = { id: "d" };
  let done = inPickerOrder([], c, new Set(["a", "b"]));
  done = inPickerOrder(done, d, new Set(["a", "b", "c"]));
  done = inPickerOrder(done, b, new Set(["a"]));
  assert.deepEqual(done, [b, c, d]);
  done = done.filter((file) => file.id !== "b");
  assert.deepEqual(inPickerOrder(done, a, new Set()), [a, c, d]);
});
