import assert from "node:assert/strict";
import test from "node:test";
import { nearestFolder } from "../src/files/kinds.ts";
import { pageLayout, pageNumber } from "../src/files/pdf-layout.ts";
import {
  resultAge,
  resultHeading,
  resultText,
} from "../src/files/report-values.ts";

test("rotating mixed pages preserves their document slots and limits mounted pages", () => {
  const ratios = new Map([
    [1, 2],
    [2, 0.5],
  ]);
  const portrait = pageLayout(10000, 300, 0, ratios);
  assert.equal(portrait.height(2), 150);
  assert.equal(portrait.top(3), 782);
  assert.deepEqual(portrait.windowAt(portrait.top(2) - 28, 160), {
    first: 1,
    last: 3,
    current: 2,
  });
  const turned = pageLayout(10000, 300, 270, ratios);
  assert.equal(turned.height(1), 150);
  assert.equal(turned.height(2), 600);
  assert.equal(turned.at(turned.top(9930)), 9930);
  assert.deepEqual(turned.windowAt(turned.end - 145, 145), {
    first: 9999,
    last: 10000,
    current: 10000,
  });
});

test("the chosen PDF page survives rotation when both pages fit the phone", () => {
  const ratios = new Map([
    [1, 1.3],
    [2, 1.5],
  ]);
  const landscape = pageLayout(2, 378, 90, ratios);
  assert.equal(landscape.windowAt(0, 740, 2).current, 2);
  assert.equal(landscape.windowAt(0, 740, 1).current, 1);
  assert.equal(landscape.windowAt(0, 320, 2).current, 1);
  assert.equal(landscape.windowAt(landscape.top(2) - 8, 320, 1).current, 2);
});

test("Go to page accepts only whole page numbers inside the current document", () => {
  assert.equal(pageNumber("02", 2), 2);
  for (const input of ["0", "-1", "2.1", "1e0", "", "3", "0x1"])
    assert.equal(pageNumber(input, 2), undefined);
});

test("reports group amounts without rounding or changing identifiers", () => {
  assert.equal(
    resultText({ kind: "number", name: "total" }, "-123456789012345678.900"),
    "-123,456,789,012,345,678.900",
  );
  assert.equal(
    resultText({ kind: "number", name: "account_id" }, "12345678"),
    "12345678",
  );
  assert.equal(
    resultText({ kind: "string", name: "region" }, "002101"),
    "002101",
  );
  assert.deepEqual(resultHeading("average_revenue"), ["average_", "revenue"]);
  const stamp = "2026-06-01T23:58:00Z";
  assert.equal(resultAge(stamp, Date.parse(stamp) + 120000), "2 min ago");
});

test("a removed file returns to the nearest surviving folder without matching its sibling", () => {
  const path = "docs/reviews/chapter/guide.md";
  assert.equal(
    nearestFolder(path, ["docs/reviews-old/item", "docs/reviews/notes.md"]),
    "docs/reviews",
  );
  assert.equal(nearestFolder(path, ["docs/reviews-old/item"]), "docs");
  assert.equal(nearestFolder(path, ["docs-old/sample.md"]), "");
});
