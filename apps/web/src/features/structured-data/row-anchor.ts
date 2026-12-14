import type { RowAnchor } from "@work-system/protocol/data-channels";
import type {
  OriginalRowsPage,
  OriginalTableDescription,
} from "@work-system/protocol/rdb-structure";
import type { DataFilter } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { isProductReferenceTable } from "./location.ts";

const preferredNames = new Set([
  "name",
  "title",
  "label",
  "display_name",
  "displayname",
  "full_name",
  "fullname",
  "email",
  "subject",
  "slug",
  "summary",
  "description",
]);

const maxSummaryLength = 60;

function isTextType(type: string) {
  return /^(text|character varying|varchar|character|char|citext|name)(\(|$)/i.test(
    type,
  );
}

function normalizeDisplayText(raw: string | null | undefined) {
  if (typeof raw !== "string") return undefined;
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return undefined;
  if (compact.length <= maxSummaryLength) return compact;
  return `${compact.slice(0, maxSummaryLength - 1)}…`;
}

function columnDisplayText(
  row: OriginalRowsPage["rows"][number],
  columnName: string,
) {
  const reference = row.references?.[columnName];
  if (reference) {
    return reference.state === "visible"
      ? normalizeDisplayText(reference.label)
      : undefined;
  }
  return normalizeDisplayText(row.values[columnName]);
}

/** Canonical comparison key matching the server's row_anchor identity (08 DC-08). */
export function rowAnchorKey(anchor: RowAnchor) {
  return JSON.stringify([
    anchor.columns.map((column) => [column.name, column.type]),
    anchor.values,
  ]);
}

export function sameRowAnchor(
  left?: RowAnchor | null,
  right?: RowAnchor | null,
) {
  return !!left && !!right && rowAnchorKey(left) === rowAnchorKey(right);
}

/** Display text of a row's primary key values in catalog order (08 DC-08). */
export function formatRowAnchorKey(anchor: RowAnchor) {
  return anchor.values.join(", ");
}

/**
 * Pick a human-readable representative value for Comment on row (08 DC-08)
 * without leaking restricted/deleted work_system references or repeating PK columns.
 */
export function representativeRowValue(
  row: OriginalRowsPage["rows"][number],
  detail: Pick<OriginalTableDescription, "columns">,
  columnOrder?: readonly string[],
): string | undefined {
  if (!row.row_anchor) return undefined;
  const primaryNames = new Set(row.row_anchor.columns.map((c) => c.name));
  const byName = new Map(detail.columns.map((c) => [c.name, c]));
  const ordered = [
    ...new Set([
      ...(columnOrder ?? []).filter((name) => byName.has(name)),
      ...detail.columns.map((column) => column.name),
    ]),
  ]
    .filter((name) => !primaryNames.has(name) && !byName.get(name)?.primary_key)
    .flatMap((name) => {
      const column = byName.get(name);
      return column ? [column] : [];
    });

  for (const column of ordered) {
    if (!preferredNames.has(column.name.toLowerCase())) continue;
    const text = columnDisplayText(row, column.name);
    if (text) return text;
  }
  for (const column of ordered) {
    if (!isTextType(column.type)) continue;
    const text = columnDisplayText(row, column.name);
    if (text) return text;
  }
  for (const column of ordered) {
    const text = columnDisplayText(row, column.name);
    if (text) return text;
  }
  return undefined;
}

/** Format the primary key and optional representative value for the composer anchor bar. */
export function formatComposerRowAnchor(anchor: RowAnchor, summary?: string) {
  const key = formatRowAnchorKey(anchor);
  return summary ? `${key} · ${summary}` : key;
}

/** Build exact equality filters for locating an anchored original row in table.rows. */
export function rowAnchorFilters(
  anchor: RowAnchor,
  columnNames?: ReadonlyMap<string, string>,
): DataFilter[] {
  return anchor.columns.map((column, index) => ({
    id: `row-anchor-${index}`,
    column: columnNames?.get(column.name) ?? column.name,
    operator: "=",
    value: anchor.values[index] ?? "",
  }));
}

/** Primary key column names in key definition order for physical tables (08 DB-12/DQ-09). */
export function primaryKeyColumns(
  detail: Pick<OriginalTableDescription, "kind" | "columns" | "constraints">,
): string[] | undefined {
  if (detail.kind !== "table") return undefined;
  const primary = detail.constraints.find(
    (constraint) => constraint.kind === "primary key",
  );
  if (!primary?.columns.length) return undefined;
  const known = new Set(detail.columns.map((column) => column.name));
  return primary.columns.every((name) => known.has(name))
    ? [...primary.columns]
    : undefined;
}

/** Key columns accepted by ?row= links: physical table PKs (DB-12) or work_system product id (DB-13). */
export function rowLinkLookupColumns(
  detail: Pick<
    OriginalTableDescription,
    "schema" | "name" | "kind" | "columns" | "constraints"
  >,
): string[] | undefined {
  const primary = primaryKeyColumns(detail);
  if (primary) return primary;
  if (
    isProductReferenceTable(detail.schema, detail.name) &&
    detail.columns.some((column) => column.name === "id")
  )
    return ["id"];
  return undefined;
}

/** Extract primary key values in PK column order for Copy link to row (08 DB-12/DQ-09). */
export function rowPrimaryKeyValues(
  row: Pick<OriginalRowsPage["rows"][number], "values">,
  pkColumns: readonly string[],
): string[] | undefined {
  if (!pkColumns.length) return undefined;
  const values: string[] = [];
  for (const column of pkColumns) {
    const value = row.values[column];
    if (typeof value !== "string") return undefined;
    values.push(value);
  }
  return values;
}

/** Build exact equality filters for ?row= lookup in table.rows. */
export function rowKeyFilters(
  columns: readonly string[],
  values: readonly string[],
): DataFilter[] {
  return columns.map((column, index) => ({
    id: `row-link-${index}`,
    column,
    operator: "=",
    value: values[index] ?? "",
  }));
}

/** Check whether a returned row matches the exact ?row= key tuple in column order. */
export function matchesRowKey(
  row: Pick<OriginalRowsPage["rows"][number], "values">,
  columns: readonly string[],
  values: readonly string[],
): boolean {
  return (
    columns.length > 0 &&
    columns.length === values.length &&
    columns.every((column, index) => row.values[column] === values[index])
  );
}
