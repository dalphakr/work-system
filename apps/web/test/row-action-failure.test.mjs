import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import {
  deleteRowsFailureTitle,
  RowChangedError,
  rowActionFailureDescription,
} from "../src/features/structured-data/row-action-failure.ts";

test("P-284/P-257 row delete failure titles use singular and actual plural count", () => {
  assert.equal(deleteRowsFailureTitle(1), "Couldn't delete the row.");
  assert.equal(deleteRowsFailureTitle(2), "Couldn't delete 2 rows.");
  assert.equal(deleteRowsFailureTitle(5), "Couldn't delete 5 rows.");
});

test("P-284/P-257 row delete and edit failure descriptions follow 08 DE-02", () => {
  const noAction = new CommandError(
    "conflict",
    "Rows in other tables refer to this row.",
    409,
  );
  const cascadeDelete = new CommandError(
    "conflict",
    "Deleting it would also change rows in other tables, which isn't supported yet.",
    409,
  );
  const cascadeUpdate = new CommandError(
    "conflict",
    "Changing it would also change rows in other tables, which isn't supported yet.",
    409,
  );

  assert.equal(
    rowActionFailureDescription(noAction, false),
    "Rows in other tables refer to this row.",
  );
  assert.equal(
    rowActionFailureDescription(noAction, true),
    "Rows in other tables refer to this row.",
  );
  assert.equal(
    rowActionFailureDescription(cascadeDelete, false),
    "Deleting it would also change rows in other tables, which isn't supported yet.",
  );
  assert.equal(
    rowActionFailureDescription(cascadeDelete, true),
    "Deleting them would also change rows in other tables, which isn't supported yet.",
  );
  assert.equal(
    rowActionFailureDescription(cascadeUpdate, false),
    "Changing it would also change rows in other tables, which isn't supported yet.",
  );
  assert.equal(
    rowActionFailureDescription(
      new RowChangedError("The row changed. Select it again."),
    ),
    "The row changed. Select it again.",
  );
  assert.equal(
    rowActionFailureDescription(new TypeError("raw internal bug")),
    undefined,
  );
});

test("08 DV-08 an edit that can't reach the server says it wasn't recorded", () => {
  assert.equal(
    rowActionFailureDescription(
      new CommandError("server_unreachable", "Can't reach the server.", 0),
    ),
    "Can't reach the server. Your edit wasn't recorded.",
  );
});
