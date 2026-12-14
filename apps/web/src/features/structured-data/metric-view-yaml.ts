import type { MetricViewDraft } from "@work-system/ui/screens/structured-data/metric-screens";
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import { z } from "zod";

const optionalText = z.string().optional();
const yamlShape = z.object({
  base: optionalText,
  base_sql: optionalText,
  date: optionalText,
  default_date_grain: optionalText,
  dimensions: z.record(z.string(), z.string()).optional(),
  metrics: z
    .record(
      z.string(),
      z.object({
        sql: optionalText,
        label: optionalText,
        fmt: optionalText,
        filter: optionalText,
        description: optionalText,
      }),
    )
    .optional(),
});

export const newMetricViewYaml = "base: ''\nmetrics: {}\n";

export function readMetricViewYaml(yaml: string) {
  const lines = new LineCounter();
  const doc = parseDocument(yaml, { lineCounter: lines });
  if (doc.errors[0]) {
    const error = doc.errors[0];
    return { error: error.message, line: lines.linePos(error.pos[0]).line };
  }
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return { error: "YAML aliases are not supported." };
  }
  const parsed = yamlShape.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) return { error: "Invalid Metric View YAML." };
    const path = issue.path.map(String);
    return {
      error: [path.join("."), issue.message].filter(Boolean).join(": "),
      line: metricYamlLine(yaml, path),
    };
  }
  const source = parsed.data;
  if (source.base !== undefined && source.base_sql !== undefined) {
    return {
      error: "Choose exactly one of base and base_sql.",
      line: metricYamlLine(yaml, ["base_sql"]),
    };
  }
  const draft: MetricViewDraft = {
    base:
      source.base_sql !== undefined
        ? { kind: "sql", sql: source.base_sql }
        : { kind: "table", table: source.base ?? "" },
    date: source.date ?? "",
    defaultGrain: source.default_date_grain,
    dimensions: Object.entries(source.dimensions ?? {}).map(
      ([name, sql], index) => ({
        id: `dimension-source-${index}`,
        name,
        sql,
      }),
    ),
    metrics: Object.entries(source.metrics ?? {}).map(
      ([name, metric], index) => ({
        id: `metric-source-${index}`,
        name,
        sql: metric.sql ?? "",
        label: metric.label ?? "",
        fmt: metric.fmt ?? "",
        filter: metric.filter ?? "",
        description: metric.description ?? "",
      }),
    ),
  };
  return { draft };
}

export function metricYamlLine(yaml: string, path: string[]) {
  const lines = new LineCounter();
  const document = parseDocument(yaml, { lineCounter: lines });
  const value = document.getIn(path, true);
  return value &&
    typeof value === "object" &&
    "range" in value &&
    Array.isArray(value.range) &&
    typeof value.range[0] === "number"
    ? lines.linePos(value.range[0]).line
    : undefined;
}

export function metricFormErrors(draft: MetricViewDraft) {
  const errors: Record<string, string> = {};
  if (!(draft.base.kind === "table" ? draft.base.table : draft.base.sql).trim())
    errors.base = "Choose the base data.";
  for (const dimension of draft.dimensions) {
    const path = `dimensions.${dimension.id}`;
    if (!dimension.name.trim()) errors[path] = "Enter a name.";
    else if (
      draft.dimensions.some(
        (entry) => entry.id !== dimension.id && entry.name === dimension.name,
      )
    )
      errors[path] = "Choose a distinct name.";
    else if (!dimension.sql.trim()) errors[path] = "Enter a SQL expression.";
  }
  if (!draft.metrics.length) errors.metrics = "Add a metric.";
  for (const metric of draft.metrics) {
    const path = `metrics.${metric.id}`;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(metric.name))
      errors[`${path}.name`] =
        "Use letters, numbers and underscores, starting with a letter or underscore.";
    else if (
      draft.metrics.some(
        (entry) => entry.id !== metric.id && entry.name === metric.name,
      )
    )
      errors[`${path}.name`] = "Choose a distinct name.";
    if (!metric.sql.trim()) errors[`${path}.sql`] = "Enter a SQL expression.";
  }
  if (
    draft.defaultGrain &&
    !["day", "week", "month", "quarter", "year"].includes(draft.defaultGrain)
  )
    errors.default_date_grain = "Choose a date grain.";
  return errors;
}

export function updateMetricViewYaml(
  yaml: string,
  previous: MetricViewDraft,
  draft: MetricViewDraft,
) {
  const doc = parseDocument(yaml);
  function text(
    path: string[],
    before: string,
    value: string,
    keepEmpty = false,
  ) {
    if (before === value && doc.hasIn(path)) return;
    if (value === "" && !keepEmpty) doc.deleteIn(path);
    else {
      const existing = doc.getIn(path, true);
      if (isScalar(existing)) existing.value = value;
      else doc.setIn(path, value);
    }
  }
  const base = draft.base;
  if (base.kind === "table") {
    doc.delete("base_sql");
    text(
      ["base"],
      previous.base.kind === "table" ? previous.base.table : "",
      base.table,
      true,
    );
  } else {
    doc.delete("base");
    text(
      ["base_sql"],
      previous.base.kind === "sql" ? previous.base.sql : "",
      base.sql,
      true,
    );
  }
  text(["date"], previous.date, draft.date);
  text(
    ["default_date_grain"],
    previous.defaultGrain ?? "",
    draft.defaultGrain ?? "",
  );
  function entries(
    key: "dimensions" | "metrics",
    before: MetricViewDraft["dimensions"],
    after: MetricViewDraft["dimensions"],
  ) {
    if (!doc.has(key)) {
      if (!after.length) return;
      doc.set(key, doc.createNode({}));
    }
    const map = doc.get(key, true);
    if (!isMap(map)) return;
    if (!map.items.length && after.some(({ name }) => name)) map.flow = false;
    const old = new Map(
      before.map((item) => [
        item.id,
        map.items.find(
          (pair) => isScalar(pair.key) && pair.key.value === item.name,
        ),
      ]),
    );
    map.items = [];
    const used = new Set<string>();
    for (const item of after) {
      if (!item.name || used.has(item.name)) continue;
      used.add(item.name);
      const existing = old.get(item.id);
      if (existing && isScalar(existing.key)) {
        existing.key.value = item.name;
        map.items.push(existing);
      } else
        doc.setIn(
          [key, item.name],
          key === "metrics" ? doc.createNode({}) : "",
        );
      const previousItem = before.find(({ id }) => id === item.id);
      const path =
        key === "metrics" ? [key, item.name, "sql"] : [key, item.name];
      text(path, previousItem?.sql ?? "", item.sql, true);
    }
  }
  entries("dimensions", previous.dimensions, draft.dimensions);
  entries("metrics", previous.metrics, draft.metrics);
  for (const metric of draft.metrics) {
    if (
      !metric.name ||
      draft.metrics.find(({ name }) => name === metric.name) !== metric
    )
      continue;
    const old = previous.metrics.find(({ id }) => id === metric.id);
    for (const field of ["label", "fmt", "filter", "description"] as const)
      text(["metrics", metric.name, field], old?.[field] ?? "", metric[field]);
  }
  return doc.toString();
}
