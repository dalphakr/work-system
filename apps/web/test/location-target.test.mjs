import assert from "node:assert/strict";
import test from "node:test";
import { screenLocationForTarget } from "../src/features/conversations/location-target.ts";

test("SR-07, 8.14, 8.17: screenLocationForTarget maps file and data comment targets to comments routes", () => {
  assert.deepEqual(
    screenLocationForTarget("fc-1", "Docs > guides/spec.md", {
      kind: "file",
      projectId: "proj-1",
      path: "guides/spec.md",
    }),
    {
      kind: "fileComments",
      id: JSON.stringify({ projectId: "proj-1", path: "guides/spec.md" }),
      title: "Comments",
    },
  );
  assert.deepEqual(
    screenLocationForTarget("dr-1", "Workspace", {
      kind: "rdb",
      rdb: "ws-1",
      databaseSlug: "workspace",
    }),
    { kind: "database-comments", id: "workspace" },
  );
  assert.deepEqual(
    screenLocationForTarget("ds-1", "Workspace > public", {
      kind: "schema",
      rdb: "ws-1",
      databaseSlug: "workspace",
      schema: "public",
    }),
    {
      kind: "database-schema-comments",
      id: JSON.stringify(["workspace", "public"]),
    },
  );
  assert.deepEqual(
    screenLocationForTarget("dt-1", "Workspace > public > orders", {
      kind: "table",
      rdb: "ws-1",
      databaseSlug: "workspace",
      schema: "public",
      table: "orders",
      exists: true,
    }),
    {
      kind: "database-table-comments",
      id: JSON.stringify(["workspace", "public", "orders"]),
    },
  );
  assert.deepEqual(
    screenLocationForTarget("dm-1", "Workspace > Metrics > Revenue", {
      kind: "metric_view",
      rdb: "ws-1",
      databaseSlug: "workspace",
      metricView: "Revenue",
    }),
    {
      kind: "database-metric-view-comments",
      id: JSON.stringify(["workspace", "Revenue"]),
    },
  );
  assert.deepEqual(screenLocationForTarget("ch-1", "# general", null), {
    kind: "channel",
    id: "ch-1",
    title: "# general",
  });
});
