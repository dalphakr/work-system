import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@work-system/ui/components/ui/code-block";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import {
  CheckIcon,
  EllipsisVerticalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { DisabledHint, EDIT_UNAVAILABLE_HINT } from "./structured-data-parts";
import type {
  DataColumn,
  DataColumnReference,
  TableConstraint,
  TableIndex,
} from "./structured-data-types";
import type { TableEditControls } from "./table-toolbar";

export type TableStructureProps = {
  kind: "table" | "view";
  columns: (Omit<DataColumn, "kind"> & {
    foreignKeys?: (DataColumnReference & { constraintName: string })[];
  })[];
  indexes: TableIndex[];
  constraints: (Omit<TableConstraint, "kind"> & {
    kind: TableConstraint["kind"] | "not null" | "exclude";
  })[];
  /** The view's SQL. Views show it below the columns (08 DQ-03). */
  definition?: string;
  controls: TableEditControls;
  onCreateIndex?: () => void;
  onDropIndex?: (index: TableIndex) => void;
  onAddColumn?: () => void;
  onEditColumn?: (name: string) => void;
  onDeleteColumn?: (name: string) => void;
};

/** The Structure view of a table or view (08 Table 탭의 Structure). */
export function TableStructure({
  kind,
  columns,
  indexes,
  constraints,
  definition,
  controls,
  onCreateIndex,
  onDropIndex,
  onAddColumn,
  onEditColumn,
  onDeleteColumn,
}: TableStructureProps) {
  const editable = kind === "table" && controls === "enabled";
  return (
    <div
      data-slot="table-structure"
      className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto px-4 pb-6"
    >
      <StructureSection
        title="Columns"
        action={
          kind === "table" && controls === "enabled" && onAddColumn ? (
            <Button size="sm" onClick={onAddColumn}>
              <PlusIcon />
              Add column
            </Button>
          ) : kind === "table" && controls === "disabled" ? (
            <DisabledHint hint={EDIT_UNAVAILABLE_HINT}>
              <Button size="sm" disabled>
                <PlusIcon />
                Add column
              </Button>
            </DisabledHint>
          ) : undefined
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Default</TableHead>
              <TableHead>Nullable</TableHead>
              <TableHead>Key</TableHead>
              <TableHead>References</TableHead>
              <TableHead>Description</TableHead>
              {editable && (
                <TableHead className="w-10">
                  <span className="sr-only">Actions</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {columns.map((column) => (
              <TableRow key={column.name}>
                <TableCell className="font-medium">{column.name}</TableCell>
                <TableCell className="text-muted-foreground">
                  {column.type}
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {column.defaultValue ?? ""}
                </TableCell>
                <TableCell>
                  {column.nullable && (
                    <CheckIcon aria-label="Nullable" className="size-4" />
                  )}
                </TableCell>
                <TableCell>
                  <span className="flex gap-1">
                    {column.primaryKey && (
                      <Badge variant="secondary">Primary key</Badge>
                    )}
                    {column.unique && <Badge variant="outline">Unique</Badge>}
                  </span>
                </TableCell>
                <TableCell>
                  {(
                    column.foreignKeys ??
                    (column.references
                      ? [
                          {
                            ...column.references,
                            constraintName: column.references.column,
                          },
                        ]
                      : [])
                  ).map((ref) => (
                    <span key={ref.constraintName} className="flex flex-col">
                      <span>
                        {ref.schema}.{ref.table}.{ref.column}
                      </span>
                      {ref.onDelete && (
                        <span className="text-xs text-muted-foreground">
                          On delete {ref.onDelete}
                        </span>
                      )}
                    </span>
                  ))}
                </TableCell>
                <TableCell
                  className="max-w-80 truncate text-muted-foreground"
                  title={column.description}
                >
                  {column.description ?? ""}
                </TableCell>
                {editable && (
                  <TableCell className="py-1">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${column.name} actions`}
                          />
                        }
                      >
                        <EllipsisVerticalIcon />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuItem
                          disabled={!onEditColumn}
                          onClick={() => onEditColumn?.(column.name)}
                        >
                          <PencilIcon aria-hidden />
                          Edit column…
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={!onDeleteColumn}
                          onClick={() => onDeleteColumn?.(column.name)}
                        >
                          <Trash2Icon aria-hidden />
                          Delete column…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </StructureSection>
      {kind === "view" && definition !== undefined && (
        <StructureSection title="Definition">
          <CodeBlock>
            <CodeBlockHeader>
              <CodeBlockTitle>SQL</CodeBlockTitle>
              <CodeBlockCopyButton value={definition} className="ms-auto" />
            </CodeBlockHeader>
            <CodeBlockContent>{definition}</CodeBlockContent>
          </CodeBlock>
        </StructureSection>
      )}
      {(kind === "table" || indexes.length > 0) && (
        <StructureSection
          title="Indexes"
          action={
            editable && onCreateIndex ? (
              <Button size="sm" onClick={onCreateIndex}>
                <PlusIcon />
                Create index
              </Button>
            ) : undefined
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Columns</TableHead>
                <TableHead>Method</TableHead>
                <TableHead>Unique</TableHead>
                {editable && onDropIndex && (
                  <TableHead className="w-10">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {indexes.map((index) => (
                <TableRow key={index.name}>
                  <TableCell className="font-medium">{index.name}</TableCell>
                  <TableCell>{index.columns.join(", ")}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {index.method}
                  </TableCell>
                  <TableCell>
                    {index.unique && (
                      <CheckIcon aria-label="Unique" className="size-4" />
                    )}
                  </TableCell>
                  {editable && onDropIndex && (
                    <TableCell>
                      {!index.unique && index.method === "btree" && (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`${index.name} actions`}
                              />
                            }
                          >
                            <EllipsisVerticalIcon />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => onDropIndex(index)}
                            >
                              <Trash2Icon aria-hidden />
                              Delete index…
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </StructureSection>
      )}
      {(kind === "table" || constraints.length > 0) && (
        <StructureSection title="Constraints">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Definition</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {constraints.map((constraint) => (
                <TableRow key={constraint.name}>
                  <TableCell className="font-medium">
                    {constraint.name}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {constraint.kind}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {constraint.definition}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </StructureSection>
      )}
    </div>
  );
}

function StructureSection({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex h-9 items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
