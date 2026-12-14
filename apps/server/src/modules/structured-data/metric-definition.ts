import { parseDocument } from "yaml";
import { z } from "zod";

const expression = z.string().trim().min(1);
const metricName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const metric = z.object({
  type: z.never().optional(),
  sql: expression,
  label: z.string().optional(),
  fmt: z.string().optional(),
  filter: expression.optional(),
  description: z.string().optional(),
  synonyms: z.array(z.string()).optional(),
  date: expression.optional(),
});
const definition = z.object({
  base: expression.optional(),
  base_sql: expression.optional(),
  date: expression.optional(),
  default_date_grain: expression.optional(),
  dimensions: z.record(z.string(), expression).optional(),
  metrics: z.record(metricName, metric),
});

const reference = /(?<!\{)\{([A-Za-z_][A-Za-z0-9_]*)\}(?!\})/g;
const identifier = /^(?:[A-Za-z_][\w$]*|"(?:[^"\0]|"")+")$/;
const relation =
  /^(?:[A-Za-z_][\w$]*|"(?:[^"\0]|"")+")\s*(?:\.\s*(?:[A-Za-z_][\w$]*|"(?:[^"\0]|"")+"))?$/;

export class MetricValidationError extends Error {
  constructor(readonly errors: string[]) {
    super(errors[0] ?? "Invalid Metric View.");
  }
}

// Matches the Evidence YAML shape. SQL is checked separately for the product RDB.
export function parseMetricDefinition(yaml: string) {
  const document = parseDocument(yaml);
  if (document.errors.length)
    throw new MetricValidationError(
      document.errors.map((error) => error.message),
    );
  let source: unknown;
  try {
    source = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw new MetricValidationError(["YAML aliases are not supported."]);
  }
  const parsed = definition.safeParse(source);
  if (!parsed.success)
    throw new MetricValidationError(
      parsed.error.issues.map((issue) =>
        [issue.path.join("."), issue.message].filter(Boolean).join(": "),
      ),
    );
  const { base, base_sql, default_date_grain, dimensions, metrics, date } =
    parsed.data;
  if (Boolean(base) === Boolean(base_sql))
    throw new MetricValidationError([
      "Choose exactly one of base and base_sql.",
    ]);
  if (base && !relation.test(base))
    throw new MetricValidationError(["base must identify one table or view."]);
  if (!Object.keys(metrics).length)
    throw new MetricValidationError(["Define at least one metric."]);
  return {
    base,
    baseSql: base_sql,
    defaultDateGrain: default_date_grain,
    date,
    dimensions: Object.entries(dimensions ?? {}).map(([name, source]) => ({
      name,
      source,
    })),
    metrics: Object.entries(metrics).map(([name, value]) => ({
      name,
      ...value,
    })),
  };
}

function metricExpressions(view: ReturnType<typeof parseMetricDefinition>) {
  const source = view.base ?? `(\n${view.baseSql}\n) AS metric_base`;
  const metrics = new Map(view.metrics.map((value) => [value.name, value]));
  const expressions = new Map<string, string>();
  const active = new Set<string>();
  function expand(name: string): string {
    const expanded = expressions.get(name);
    if (expanded !== undefined) return expanded;
    if (active.has(name))
      throw new MetricValidationError([
        `metrics.${name}.sql: Circular metric reference.`,
      ]);
    const value = metrics.get(name);
    if (!value)
      throw new MetricValidationError([
        `Unknown metric "${name}" in this view.`,
      ]);
    active.add(name);
    let length = value.sql.length;
    const derived = value.sql.match(reference) !== null;
    if (derived && value.filter)
      throw new MetricValidationError([
        `metrics.${name}.filter: Filter the referenced metrics instead.`,
      ]);
    const expandedSql = value.sql.replace(
      reference,
      (token, dependency: string) => {
        const nested = expand(dependency);
        length += nested.length + 2 - token.length;
        if (length > 65536)
          throw new MetricValidationError([
            `metrics.${name}.sql: Metric expression is too large.`,
          ]);
        return `(${nested})`;
      },
    );
    active.delete(name);
    const sql = value.filter
      ? `${expandedSql} FILTER (WHERE ${value.filter})`
      : expandedSql;
    expressions.set(name, sql);
    return sql;
  }
  return { source, expand };
}

export function metricValidationSql(
  view: ReturnType<typeof parseMetricDefinition>,
) {
  const { source, expand } = metricExpressions(view);
  const dates = new Set([
    view.date,
    ...view.metrics.map((value) => value.date),
  ]);
  const checks = view.dimensions.map(({ name, source: value }) => ({
    path: `dimensions.${name}`,
    sql: `SELECT ${value}\nFROM ${source}`,
  }));
  for (const date of dates) {
    if (date === undefined) continue;
    if (!identifier.test(date))
      throw new MetricValidationError(["date must identify a column."]);
    checks.push({ path: "date", sql: `SELECT ${date}\nFROM ${source}` });
  }
  for (const { name } of view.metrics)
    checks.push({
      path: `metrics.${name}.sql`,
      sql: `SELECT ${expand(name)}\nFROM ${source}`,
    });
  if (checks.reduce((size, check) => size + check.sql.length, 0) > 1048576)
    throw new MetricValidationError(["Metric View validation is too large."]);
  return checks;
}

type Options = z.infer<
  typeof import("@work-system/protocol/metrics").metricQueryOptions
>;
const grains = new Set(["day", "week", "month", "quarter", "year"]);

// Explicit escape-string syntax keeps the literal independent of session string settings.
function literal(value: string) {
  if (value.includes("\0"))
    throw new MetricValidationError(["Invalid filter value."]);
  return "E'" + value.replaceAll("\\", "\\\\").replaceAll("'", "''") + "'";
}

export function compileMetrics(
  view: ReturnType<typeof parseMetricDefinition>,
  metrics: string[],
  dimensions: string[],
  options: Options,
) {
  const { source, expand } = metricExpressions(view);
  const alias = (s: string) => '"' + s.replaceAll('"', '""') + '"';
  const selectedDates = new Set(
    view.metrics
      .filter((m) => metrics.includes(m.name))
      .map((m) => m.date ?? view.date),
  );
  const [date] = selectedDates;
  const dimension = (name: string) => {
    const dim = view.dimensions.find((d) => d.name === name);
    if (!dim) throw new MetricValidationError(["Unknown dimension: " + name]);
    return dim.source;
  };
  const groups = dimensions.map((name) => ({ name, expr: dimension(name) }));
  const axis = groups.find((g) => g.expr === date);
  const grain =
    options.date_grain ?? (axis ? view.defaultDateGrain : undefined);
  if (grain || options.period) {
    if (!date || !identifier.test(date) || selectedDates.size !== 1)
      throw new MetricValidationError(["Choose Metrics with one date column."]);
    if (grain) {
      if (!grains.has(grain))
        throw new MetricValidationError(["Unknown date grain."]);
      const expr =
        "pg_catalog.date_trunc(" +
        literal(grain) +
        "::pg_catalog.text, (" +
        date +
        ")::pg_catalog.timestamp)";
      if (axis) axis.expr = expr;
      else groups.unshift({ name: "date", expr });
    }
  }
  const fields = [
    ...groups,
    ...metrics.map((name) => ({ name, expr: expand(name) })),
  ];
  if (new Set(fields.map((f) => f.name)).size !== fields.length)
    throw new MetricValidationError(["Choose distinct result column names."]);
  const predicates: string[] = [];
  if (options.period && date)
    predicates.push(
      "(" + date + ") >= DATE " + literal(options.period.from),
      "(" + date + ") < DATE " + literal(options.period.to),
    );
  const operators = {
    eq: "=",
    ne: "<>",
    lt: "<",
    lte: "<=",
    gt: ">",
    gte: ">=",
  };
  for (const f of options.filters ?? []) {
    const left = "(" + dimension(f.dimension) + ")";
    if (f.value === null) {
      if (f.op !== "eq" && f.op !== "ne")
        throw new MetricValidationError([
          "NULL requires an equality condition.",
        ]);
      predicates.push(left + (f.op === "eq" ? " IS NULL" : " IS NOT NULL"));
    } else
      predicates.push(left + " " + operators[f.op] + " " + literal(f.value));
  }
  return (
    "SELECT " +
    fields.map((f) => f.expr + " AS " + alias(f.name)).join(", ") +
    "\nFROM " +
    source +
    (predicates.length ? "\nWHERE " + predicates.join(" AND ") : "") +
    (groups.length
      ? "\nGROUP BY " + groups.map((g) => g.expr).join(", ")
      : "") +
    (grain ? "\nORDER BY " + groups.map((_, i) => i + 1).join(", ") : "")
  );
}
