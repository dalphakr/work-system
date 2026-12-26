import type {
  OriginalRowsInput,
  ProductCellReference,
} from "@work-system/protocol/rdb-structure";

export type Filter = NonNullable<OriginalRowsInput["filters"]>[number];
export type Sort = OriginalRowsInput["sort"];
export type Value = string | null;
export type RowValues = Record<string, Value>;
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
