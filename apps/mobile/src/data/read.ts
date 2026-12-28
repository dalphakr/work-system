import type {
  OriginalRowsInput,
  OriginalRowsPage,
  ProductCellReference,
} from "@work-system/protocol/rdb-structure";

import { groupDigits } from "./values";

export type Filter = NonNullable<OriginalRowsInput["filters"]>[number];
export type Sort = OriginalRowsInput["sort"];
export type Value = string | null;
export type RowValues = Record<string, Value>;
export function filterLabel(f: Filter, compact = false) {
  return [
    f.column,
    compact && f.operator === "contains" ? "~" : f.operator,
    ...("value" in f ? [f.value] : []),
  ].join(" ");
}
export function filterSummary(filters: Filter[]) {
  return {
    full: filters.map((f) => filterLabel(f)).join(", "),
    first: filters[0] ? filterLabel(filters[0], true) : "",
    extra: filters.length > 1 ? `+${filters.length - 1}` : "",
  };
}

export function cycleSort(current: Sort, column: string): Sort {
  if (current?.column !== column) return { column, direction: "asc" };
  return current.direction === "asc"
    ? { column, direction: "desc" }
    : undefined;
}
export function describeCount(
  count: number,
  kind: "exact" | "estimated" | "lower_bound",
) {
  const prefix =
    kind === "estimated" ? "About " : kind === "lower_bound" ? "At least " : "";
  return (
    prefix + count.toLocaleString("en-US") + (count === 1 ? " row" : " rows")
  );
}
export function displayCell(
  text: Value | undefined,
  reference?: ProductCellReference,
) {
  if (reference?.state === "restricted") return "Restricted";
  if (reference?.state === "deleted") return "Deleted";
  if (reference?.state === "visible") return reference.label;
  if (text === null) return "NULL";
  return text === "" ? "Empty" : (text ?? "");
}
// Native JSON dictionaries are unordered. Preserve the declared order of
// a compound key, then use the schema order for the fields we actually read.
export function recordFields(
  values: RowValues,
  keys: readonly string[],
  columns?: readonly { name: string }[],
) {
  const names = new Set<string>();
  for (const name of keys) if (Object.hasOwn(values, name)) names.add(name);
  for (const { name } of columns ?? [])
    if (Object.hasOwn(values, name)) names.add(name);
  for (const name of Object.keys(values).sort()) names.add(name);
  return Array.from(names);
}

export function entityKey(
  columns: string[],
  values: RowValues,
  references?: Record<string, ProductCellReference>,
) {
  const keys: string[] = [];
  for (const name of columns) {
    const value = values[name];
    if (!value || (references?.[name] && references[name]?.state !== "visible"))
      return;
    keys.push(value);
  }
  return keys;
}

// Only navigate with actual primary keys. A product reference can become
// restricted on the next read, so keep its raw value out of the back stack.
export function rowAddress(
  row: Pick<
    OriginalRowsPage["rows"][number],
    "values" | "references" | "row_anchor"
  >,
  keys = row.row_anchor?.columns.map((column) => column.name),
) {
  if (!keys?.length || keys.some((name) => row.references?.[name])) return;
  return entityKey(keys, row.values);
}

// Linked rows have no type catalog. Keep keys literal, and only group
// decimal amounts when the serialized value carries an explicit scale.
export function linkedPreview(
  row: Pick<
    OriginalRowsPage["rows"][number],
    "values" | "references" | "row_anchor"
  >,
  groups: string[][] = [],
  large = false,
) {
  const names = Object.keys(row.values);
  const keys = row.row_anchor?.columns.map((c) => c.name) ?? names.slice(0, 1);
  const omit = new Set([...keys, ...groups.flat()]);
  function cell(name: string) {
    return displayCell(row.values[name], row.references?.[name]);
  }
  const title = keys.map(cell).join(", ");
  const fields = names.filter((name) => !omit.has(name)).slice(0, 3);
  const parts = fields.map((name) => {
    const text = cell(name);
    return !row.references?.[name] &&
      !/(^|_)id$/i.test(name) &&
      text.includes(".")
      ? groupDigits(text)
      : text;
  });
  // Native dictionaries may deliver the date before either of the other
  // values. Keep the original ISO day literal and never parse a masked cell.
  if (large && fields.length === 3) {
    const dateIndex = fields.findIndex(
      (name) =>
        !row.references?.[name] && /^\d{4}-\d{2}-\d{2}$/.test(cell(name)),
    );
    const amountIndex = fields.findIndex(
      (name) =>
        !row.references?.[name] &&
        !/(^|_)id$/i.test(name) &&
        /^-?\d+(?:\.\d+)?$/.test(cell(name)),
    );
    if (dateIndex >= 0 && amountIndex >= 0) {
      const status = parts.find((_, i) => i !== dateIndex && i !== amountIndex);
      return {
        title,
        summary: [parts[amountIndex], status].join(" · "),
        date: parts[dateIndex],
      };
    }
  }
  return { title, summary: parts.join(" · ") };
}
