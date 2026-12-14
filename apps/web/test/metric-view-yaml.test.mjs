import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import {
  metricFormErrors,
  newMetricViewYaml,
  readMetricViewYaml,
  updateMetricViewYaml,
} from "../src/features/structured-data/metric-view-yaml.ts";

test("Metric Editor and YAML round trip labels without dropping Evidence fields", () => {
  const initial = `# Sales definition
base: public.deals
date: ordered_at
default_date_grain: month
dimensions:
  category: category
metrics:
  revenue:
    sql: sum(amount)
    label: 'Revenue' # Customer-facing label
    synonyms: [Turnover]
    date: paid_at
`;
  const { draft } = readMetricViewYaml(initial);
  assert.deepEqual(metricFormErrors(draft), {});
  const formEdit = structuredClone(draft);
  formEdit.metrics[0].label = "Revenue: net";
  const formYaml = updateMetricViewYaml(initial, draft, formEdit);
  assert.match(formYaml, /label: 'Revenue: net' # Customer-facing label/);
  assert.match(formYaml, /^# Sales definition/);
  assert.deepEqual(parse(formYaml).metrics.revenue, {
    sql: "sum(amount)",
    label: "Revenue: net",
    synonyms: ["Turnover"],
    date: "paid_at",
  });
  const yamlEdit = formYaml.replace("Revenue: net", "Monthly sales");
  assert.equal(
    readMetricViewYaml(yamlEdit).draft.metrics[0].label,
    "Monthly sales",
  );
});

test("an unsaved Metric View keeps form errors and the exact invalid YAML line", () => {
  const initial = readMetricViewYaml(newMetricViewYaml).draft;
  assert.deepEqual(Object.keys(metricFormErrors(initial)), ["base", "metrics"]);
  const duplicate = readMetricViewYaml(
    "base: orders\nmetrics:\n  revenue: {}\n  revenue: {}\n",
  );
  assert.equal(duplicate.line, 4);
  assert.match(duplicate.error, /must be unique/);
  const invalid = readMetricViewYaml(
    "base: orders\nmetrics:\n  revenue:\n    sql: [amount]\n",
  );
  assert.equal(invalid.line, 4);
  assert.match(invalid.error, /^metrics\.revenue\.sql:/);
});
