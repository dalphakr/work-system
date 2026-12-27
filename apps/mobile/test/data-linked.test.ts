import assert from "node:assert/strict";
import test from "node:test";
import {
  filterSummary,
  linkedPreview,
  recordFields,
  rowAddress,
} from "../src/data/read.ts";

test("row navigation uses a complete unmasked key in constraint order", () => {
  const values = { a: "00003", b: "2,4", c: null };
  const keys = ["b", "a"];
  assert.deepEqual(rowAddress({ values }, keys), ["2,4", "00003"]);
  assert.equal(rowAddress({ values }, []), undefined);
  assert.equal(rowAddress({ values }, ["a", "c"]), undefined);
  assert.equal(rowAddress({ values }, ["a", "missing"]), undefined);
  assert.equal(
    rowAddress({ values, references: { b: { state: "restricted" } } }, keys),
    undefined,
  );
  assert.equal(
    rowAddress(
      {
        values,
        references: {
          a: { state: "visible", kind: "member", id: "00003", label: "Rae" },
        },
      },
      keys,
    ),
    undefined,
  );
  assert.deepEqual(
    rowAddress({
      values,
      row_anchor: {
        columns: keys.map((name) => ({ name, type: "text" })),
        values: ["2,4", "00003"],
      },
    }),
    ["2,4", "00003"],
  );
});

test("record fields keep the same order across native JSON serializers", () => {
  const left = { total: "32", line: "5", owner: "Kim", order: "3", note: null };
  const right = {
    note: null,
    owner: "Kim",
    order: "3",
    total: "32",
    line: "5",
  };
  const columns = ["owner", "order", "hidden", "total", "line"].map((name) => ({
    name,
  }));
  for (const values of [left, right]) {
    assert.deepEqual(recordFields(values, ["order", "line"], columns), [
      "order",
      "line",
      "owner",
      "total",
      "note",
    ]);
    assert.deepEqual(recordFields(values, ["order", "line"]), [
      "order",
      "line",
      "note",
      "owner",
      "total",
    ]);
  }
});

test("a sorted table keeps the complete conditions available when the visible label shortens", () => {
  assert.deepEqual(
    filterSummary([
      { column: "customer", operator: "contains", value: "Park" },
      { column: "shipped_at", operator: "is null" },
      { column: "total", operator: ">", value: "10" },
    ]),
    {
      first: "customer ~ Park",
      extra: "+2",
      full: "customer contains Park, shipped_at is null, total > 10",
    },
  );
});

test("a linked preview follows the anchor order and masks both keys and details", () => {
  const preview = linkedPreview(
    {
      values: {
        customer_id: "9",
        branch: "confidential",
        invoice: "001234",
        region: "Seoul",
        total: "1034.50",
        assigned_to: "Former owner",
      },
      references: {
        branch: { state: "restricted" },
        assigned_to: { state: "deleted" },
      },
      row_anchor: {
        columns: [
          { name: "invoice", type: "text" },
          { name: "branch", type: "text" },
        ],
        values: ["001234", "confidential"],
      },
    },
    [["customer_id"]],
  );
  assert.deepEqual(preview, {
    title: "001234, Restricted",
    summary: "Seoul · 1,034.50 · Deleted",
  });
});

test("a linked view without a key preserves the first value and literal identifiers", () => {
  assert.deepEqual(
    linkedPreview({
      values: { reference: "000012", receipt_id: "1000.10", notes: null },
    }),
    { title: "000012", summary: "1000.10 · NULL" },
  );
});
