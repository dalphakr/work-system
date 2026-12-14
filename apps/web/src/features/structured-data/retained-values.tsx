import { Button } from "@work-system/ui/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import { useState } from "react";
import type { Change } from "./device-edits";

export function RetainedValues({ change }: { change: Change }) {
  const [limit, setLimit] = useState(100);
  if (change.op !== "structure" || !change.keptValues) return null;
  const kept = change.keptValues;
  if (kept.kind === "not_kept")
    return (
      <p className="px-3 py-2 text-sm">
        {kept.rowCount.toLocaleString("en-US")} rows not kept
      </p>
    );
  const first = kept.rows[0];
  if (!first) return null;
  const columns = Object.keys({
    ...first.primaryKey,
    ...first.values,
  });
  return (
    <section aria-label="Deleted values" className="space-y-2 p-3">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c}>{c}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {kept.rows.slice(0, limit).map((row, i) => {
            const cells = { ...row.primaryKey, ...row.values };
            return (
              <TableRow key={i}>
                {columns.map((c) => (
                  <TableCell key={c} className="text-destructive line-through">
                    {cells[c] === null ? "NULL" : String(cells[c])}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {limit < kept.rows.length && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setLimit((n) => n + 100)}
        >
          Load more
        </Button>
      )}
    </section>
  );
}
