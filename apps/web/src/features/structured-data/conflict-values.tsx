import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";

type Cell = { text: string | null };
export function ConflictValues({
  columns,
  proposedLabel,
  className,
}: {
  columns: readonly {
    name: string;
    current: Cell;
    recorded: Cell;
    proposed: Cell | null;
  }[];
  proposedLabel: string;
  className?: string;
}) {
  return (
    <Table aria-label="Conflict values" className={className}>
      <TableHeader>
        <TableRow>
          {["Column", "Original now", "Recorded before", proposedLabel].map(
            (label) => (
              <TableHead key={label}>{label}</TableHead>
            ),
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {columns.map((column) => (
          <TableRow key={column.name}>
            <TableCell>{column.name}</TableCell>
            <TableCell>{column.current.text ?? "NULL"}</TableCell>
            <TableCell>{column.recorded.text ?? "NULL"}</TableCell>
            <TableCell>
              {column.proposed === null
                ? "Deleted"
                : (column.proposed.text ?? "NULL")}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
