import assert from "node:assert/strict";
import test from "node:test";
import { filterSummary, linkedPreview } from "../src/data/read.ts";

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
