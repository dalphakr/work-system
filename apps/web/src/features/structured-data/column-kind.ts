import type { DataColumn } from "@work-system/ui/patterns/structured-data/structured-data-types";

export function columnKind(type: string): DataColumn["kind"] {
  if (
    /^(smallint|integer|bigint|numeric|decimal|real|double precision)(\(|$)/.test(
      type,
    )
  )
    return "number";
  if (type === "boolean") return "boolean";
  if (type === "json" || type === "jsonb") return "json";
  if (type === "date") return "date";
  if (/^(timestamptz|timestamp)(\(\d+\))?( with(out)? time zone)?$/.test(type))
    return "timestamp";
  return "text";
}
