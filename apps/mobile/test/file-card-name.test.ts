import assert from "node:assert/strict";
import test from "node:test";
import { fileCardName } from "../src/file-card-name.ts";

const length = (name: string) => name.length;
test("fitting names stay whole, including short and hidden names", () => {
  for (const name of ["Campaign notes.md", ".env", "README"]) {
    assert.deepEqual(fileCardName(name, name.length, length), {
      at: 0,
      wrap: false,
    });
  }
});
test("the end distinguishes versions without losing the year or extension", () => {
  for (const version of ["검토요청", "검토완료"]) {
    const name = `JuneBudget2026Drop2FinalPresentation서울캠페인현장비용상세${version}.md`;
    const { at, wrap } = fileCardName(name, 22, length);
    assert.equal(wrap, false);
    assert.equal(name.slice(at), `${version}.md`);
    assert.equal(
      name.slice(0, 22 - 1 - name.slice(at).length),
      "JuneBudget2026",
    );
  }
});
test("a wider card can keep a whole word while a narrow one wraps the suffix", () => {
  const name = "Sales report for the summer campaign - Approved.csv";
  assert.equal(name.slice(fileCardName(name, 26, length).at), "Approved.csv");
  const narrow = fileCardName(name, 9, length);
  assert.equal(narrow.wrap, true);
  assert.equal(name.slice(narrow.at), "oved.csv");
});
test("no split inside a composed or joined grapheme", () => {
  const suffix = "á👩🏽‍💻예정.md";
  const name = `Team budget proposal ${suffix}`;
  assert.equal(name.slice(fileCardName(name, 14, length).at), suffix);
});
