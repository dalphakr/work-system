import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import { EvidenceValue } from "@work-system/ui/patterns/structured-data/evidence-components";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";

/** Display only the current named result, in the surrounding sentence. */
export function DocumentQueryInlineResult({
  result,
  column,
}: {
  result: QueryBlockResult | undefined;
  column: string;
}) {
  if (!result || result.state === "loading")
    return (
      <span data-document-query-value="loading">
        <span className="sr-only">Loading value</span>
        <EvidenceValue value="" loading />
      </span>
    );
  if (result.state !== "ready")
    return (
      <span
        data-document-query-value="unavailable"
        className="text-muted-foreground"
      >
        Unavailable
      </span>
    );
  if (result.rowCount === 0)
    return (
      <span data-document-query-value="empty" className="text-muted-foreground">
        No result
      </span>
    );
  if (
    result.rowCount !== 1 ||
    !result.columns.some(({ name }) => name === column)
  )
    return (
      <span
        data-document-query-value="invalid"
        className="text-muted-foreground"
      >
        Invalid value
      </span>
    );
  const value = result.rows[0]?.values[column] ?? null;
  return (
    <span data-document-query-value={value === null ? "null" : "ready"}>
      <EvidenceValue value={valueText(value)} />
    </span>
  );
}
