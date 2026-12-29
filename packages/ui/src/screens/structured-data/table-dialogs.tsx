import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { Button } from "@work-system/ui/components/ui/button";
import { Calendar } from "@work-system/ui/components/ui/calendar";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@work-system/ui/components/ui/combobox";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { Toggle } from "@work-system/ui/components/ui/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  columnMaxLength,
  hasTimeZone,
  INVALID_JSON_MESSAGE,
  isJson,
  ReferenceCommand,
  type ReferenceOption,
  ReferenceOptionText,
  type ReferenceSearch,
  TIME_ZONE_HINT,
} from "@work-system/ui/patterns/structured-data/cell-editor";
import type { DataColumn } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { invalidInteger } from "@work-system/ui/patterns/structured-data/touch-cells";
import { format, parseISO } from "date-fns";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  LinkIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

export type OnDeleteAction =
  | "NO ACTION"
  | "RESTRICT"
  | "CASCADE"
  | "SET NULL"
  | "SET DEFAULT";

const onDeleteLabels: Record<OnDeleteAction, string> = {
  "NO ACTION": "No action",
  RESTRICT: "Restrict",
  CASCADE: "Cascade",
  "SET NULL": "Set null",
  "SET DEFAULT": "Set default",
};

export type ReferenceLoadState = "idle" | "loading" | "ready" | "error";

/** A column as the New table and Column Dialogs edit it (08 DE-06, DE-07). */
export type ColumnDraft = {
  id: string;
  name: string;
  type: string;
  defaultValue: string;
  primaryKey: boolean;
  nullable: boolean;
  unique: boolean;
  references?: {
    /** Unique target identifier (such as serialized `(schema, table)` or `{schema}.{table}`). */
    table: string;
    /** Real schema name when separated from the display label. */
    schema?: string;
    /** Real table name when separated from the display label. */
    tableName?: string;
    /** Display label preserved even if the target disappears on refetch. */
    label?: string;
    column: string;
    onDelete: OnDeleteAction;
  };
  description?: string;
  /** The server's invalid_input message for this column, such as the work_system rules of 08 DB-06. */
  error?: string;
};

/** A table a foreign key can point at, with its columns and optional load state. */
export type ReferenceTarget = {
  /** Unique target identifier matching `ColumnDraft["references"]["table"]`. */
  table: string;
  /** Real schema name when separated from the display label. */
  schema?: string;
  /** Real table name when separated from the display label. */
  tableName?: string;
  /** Display label shown in the picker and summary. Defaults to `table`. */
  label?: string;
  columns: string[];
  /** Column lookup status for on-demand describe. Defaults to `"ready"`. */
  columnsState?: ReferenceLoadState;
  /** Explanation when columns fail to load or no unique column is available. */
  columnsError?: string;
  /** Retry callback when `columnsState === "error"`. */
  onRetryColumns?: () => void;
};

/** Postgres types offered first in the type Combobox. Enum types of the RDB follow. */
export const commonColumnTypes = [
  "bigint",
  "integer",
  "numeric",
  "text",
  "varchar",
  "boolean",
  "date",
  "timestamptz",
  "uuid",
  "jsonb",
];

type ReferencePickerProps = {
  referenceTargets: ReferenceTarget[];
  referenceTargetsState?: ReferenceLoadState;
  referenceTargetsError?: string;
  onRetryReferenceTargets?: () => void;
  onReferencePopoverOpenChange?: (open: boolean) => void;
};

type ColumnDraftFieldsProps = ReferencePickerProps & {
  column: ColumnDraft;
  onChange?: (column: ColumnDraft) => void;
  /** Types of the type Combobox: commonColumnTypes and the RDB's enum types. */
  types: string[];
};

/** Largest length Postgres accepts for varchar(n). */
const maxVarcharLength = 10485760;

/**
 * The typed varchar(n) or character varying(n), written the way Postgres reads it,
 * or undefined when the text isn't one (DE-07: shortening a varchar column).
 */
function varcharWithLength(text: string): string | undefined {
  const match = /^\s*(varchar|character\s+varying)\s*\(\s*(\d+)\s*\)\s*$/i.exec(
    text,
  );
  const name = match?.[1];
  const length = Number(match?.[2]);
  if (name === undefined || length < 1 || length > maxVarcharLength) {
    return undefined;
  }
  return `${name.toLowerCase().replace(/\s+/, " ")}(${length})`;
}

function TypeCombobox({
  value,
  types,
  onChange,
  id,
  invalid,
}: {
  value: string;
  types: string[];
  onChange: (type: string) => void;
  id?: string;
  invalid?: boolean;
}) {
  const [query, setQuery] = useState("");
  const { contains } = ComboboxPrimitive.useFilter();
  // A length can't be listed ahead, so the typed varchar(n) and the current one become options.
  const lengthTypes = [varcharWithLength(query), varcharWithLength(value)]
    .filter((type) => type !== undefined)
    .filter((type) => !types.includes(type));
  const items = [...new Set([...lengthTypes, ...types])];
  return (
    <Combobox
      items={items}
      value={value}
      onInputValueChange={setQuery}
      // The typed length type stays listed even when written with other spacing or case.
      filter={(type: string, text) =>
        type === varcharWithLength(text) || contains(type, text)
      }
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <ComboboxInput
        id={id}
        aria-label="Type"
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className="w-full"
      />
      <ComboboxContent>
        <ComboboxEmpty>No types found</ComboboxEmpty>
        <ComboboxList>
          {(type: string) => (
            <ComboboxItem key={type} value={type}>
              {type}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** `Primary`, `Nullable`, and `Unique` toggles. */
function ColumnToggles({
  column,
  onChange,
}: Pick<ColumnDraftFieldsProps, "column" | "onChange">) {
  const toggles = [
    { key: "primaryKey", label: "Primary" },
    { key: "nullable", label: "Nullable" },
    { key: "unique", label: "Unique" },
  ] as const;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {toggles.map((toggle) => (
        <Toggle
          key={toggle.key}
          variant="outline"
          size="sm"
          className="gap-0.5 px-1.5"
          pressed={column[toggle.key]}
          onPressedChange={(pressed) =>
            onChange?.({ ...column, [toggle.key]: pressed })
          }
        >
          <CheckIcon
            aria-hidden="true"
            className={column[toggle.key] ? "size-3" : "invisible size-3"}
          />
          {toggle.label}
        </Toggle>
      ))}
    </div>
  );
}

function formatReferenceIdentifier(ident: string): string {
  if (/[."\s]/.test(ident)) {
    return `"${ident.replaceAll('"', '""')}"`;
  }
  return ident;
}

function referenceTableLabel(
  reference: NonNullable<ColumnDraft["references"]>,
  target?: ReferenceTarget,
) {
  if (target?.label !== undefined) return target.label;
  if (reference.label !== undefined) return reference.label;
  if (target?.schema !== undefined && target?.tableName !== undefined) {
    return `${formatReferenceIdentifier(target.schema)}.${formatReferenceIdentifier(target.tableName)}`;
  }
  if (reference.schema !== undefined && reference.tableName !== undefined) {
    return `${formatReferenceIdentifier(reference.schema)}.${formatReferenceIdentifier(reference.tableName)}`;
  }
  return reference.table;
}

function formatReferenceSummary(
  reference: NonNullable<ColumnDraft["references"]>,
  target?: ReferenceTarget,
) {
  const tableLabel = referenceTableLabel(reference, target);
  return reference.column !== ""
    ? `${tableLabel}.${formatReferenceIdentifier(reference.column)}`
    : tableLabel;
}

function resolveReferenceIssue(
  reference: ColumnDraft["references"] | undefined,
  referenceTargets: ReferenceTarget[],
  referenceTargetsState: ReferenceLoadState,
  referenceTargetsError?: string,
): string | undefined {
  if (!reference || reference.table === "") return undefined;
  const target = referenceTargets.find(
    (candidate) => candidate.table === reference.table,
  );
  const label = referenceTableLabel(reference, target);
  if (!target) {
    if (
      referenceTargetsState === "loading" ||
      referenceTargetsState === "idle"
    ) {
      return undefined;
    }
    if (referenceTargetsState === "error") {
      return (
        referenceTargetsError ??
        `Couldn't verify referenced table ${label}. Try again or remove the reference.`
      );
    }
    return `Referenced table ${label} is no longer available. Choose another table or remove the reference.`;
  }
  const columnsState = target.columnsState ?? "ready";
  if (columnsState === "error") {
    return target.columnsError ?? `Couldn't load columns for ${label}.`;
  }
  if (columnsState === "ready") {
    if (target.columns.length === 0) {
      return (
        target.columnsError ??
        "This table has no unique or primary key column to reference."
      );
    }
    if (reference.column !== "" && !target.columns.includes(reference.column)) {
      return `Referenced column ${label}.${formatReferenceIdentifier(reference.column)} is no longer available. Choose another column or remove the reference.`;
    }
  }
  return undefined;
}

/** The `link` button and its Popover: Table, Column, and On delete. */
function ReferencePopover({
  column,
  onChange,
  referenceTargets,
  referenceTargetsState = "ready",
  referenceTargetsError,
  onRetryReferenceTargets,
  onReferencePopoverOpenChange,
}: Pick<
  ColumnDraftFieldsProps,
  | "column"
  | "onChange"
  | "referenceTargets"
  | "referenceTargetsState"
  | "referenceTargetsError"
  | "onRetryReferenceTargets"
  | "onReferencePopoverOpenChange"
>) {
  const reference = column.references;
  const target = referenceTargets.find(
    (candidate) => candidate.table === reference?.table,
  );
  const tableItems = referenceTargets.map((candidate) => ({
    value: candidate.table,
    label:
      candidate.label ??
      (candidate.schema !== undefined && candidate.tableName !== undefined
        ? `${formatReferenceIdentifier(candidate.schema)}.${formatReferenceIdentifier(candidate.tableName)}`
        : candidate.table),
  }));
  const tableLabel = reference
    ? referenceTableLabel(reference, target)
    : undefined;
  const tableSelectItems =
    reference &&
    reference.table !== "" &&
    target === undefined &&
    tableLabel !== undefined
      ? [{ value: reference.table, label: tableLabel }, ...tableItems]
      : tableItems;
  const tableMissing =
    reference !== undefined &&
    reference.table !== "" &&
    target === undefined &&
    referenceTargetsState === "ready";

  const columnsState = target?.columnsState ?? "ready";
  const columnItems =
    columnsState === "ready"
      ? (target?.columns ?? []).map((name) => ({
          value: name,
          label: formatReferenceIdentifier(name),
        }))
      : [];
  const columnSelectItems =
    reference &&
    reference.column !== "" &&
    !columnItems.some((item) => item.value === reference.column)
      ? [
          {
            value: reference.column,
            label: formatReferenceIdentifier(reference.column),
          },
          ...columnItems,
        ]
      : columnItems;
  const noUniqueColumns =
    target !== undefined &&
    columnsState === "ready" &&
    columnItems.length === 0;
  const columnMissing =
    target !== undefined &&
    columnsState === "ready" &&
    reference !== undefined &&
    reference.column !== "" &&
    !target.columns.includes(reference.column);

  const onDeleteItems = Object.entries(onDeleteLabels).map(
    ([value, label]) => ({ value, label }),
  );
  const update = (change: Partial<NonNullable<ColumnDraft["references"]>>) =>
    onChange?.({
      ...column,
      references: {
        table: reference?.table ?? "",
        schema: reference?.schema,
        tableName: reference?.tableName,
        label: reference?.label,
        column: reference?.column ?? "",
        onDelete: reference?.onDelete ?? "NO ACTION",
        ...change,
      },
    });

  return (
    <Popover onOpenChange={onReferencePopoverOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant={reference ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={
                    reference
                      ? `References ${formatReferenceSummary(reference, target)}`
                      : "Add reference"
                  }
                />
              }
            />
          }
        >
          <LinkIcon aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>
          {reference ? "Edit reference" : "Add reference"}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72 gap-3 p-3">
        <Field>
          <FieldLabel>Table</FieldLabel>
          <Select
            items={tableSelectItems}
            value={reference && reference.table !== "" ? reference.table : null}
            onValueChange={(tableKey) => {
              if (typeof tableKey !== "string") return;
              const picked = referenceTargets.find(
                (candidate) => candidate.table === tableKey,
              );
              const pickedLabel =
                picked?.label ??
                (picked?.schema !== undefined && picked?.tableName !== undefined
                  ? `${formatReferenceIdentifier(picked.schema)}.${formatReferenceIdentifier(picked.tableName)}`
                  : tableKey);
              update({
                table: tableKey,
                schema: picked?.schema,
                tableName: picked?.tableName,
                label: pickedLabel,
                column: "",
              });
            }}
          >
            <SelectTrigger
              className="w-full"
              disabled={
                tableItems.length === 0 && referenceTargetsState !== "ready"
              }
              aria-invalid={
                tableMissing ||
                (referenceTargetsState === "error" &&
                  reference !== undefined &&
                  target === undefined) ||
                undefined
              }
            >
              <SelectValue
                className="whitespace-pre"
                placeholder={
                  referenceTargetsState === "loading" && tableItems.length === 0
                    ? "Loading tables…"
                    : "Choose a table"
                }
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {tableItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span className="whitespace-pre">{item.label}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {referenceTargetsState === "loading" && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Spinner />
              <span>Loading tables…</span>
            </div>
          )}
          {referenceTargetsState === "error" && (
            <div className="flex items-center justify-between gap-2">
              <FieldError>
                {referenceTargetsError ?? "Couldn't load tables."}
              </FieldError>
              {onRetryReferenceTargets && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onRetryReferenceTargets}
                >
                  Try again
                </Button>
              )}
            </div>
          )}
          {tableMissing && reference && (
            <FieldError className="whitespace-pre-wrap">
              Referenced table {tableLabel} is no longer available. Choose
              another table or remove the reference.
            </FieldError>
          )}
          {referenceTargetsState === "ready" &&
            tableItems.length === 0 &&
            !tableMissing && (
              <FieldDescription>
                No tables available to reference.
              </FieldDescription>
            )}
        </Field>
        <Field>
          <FieldLabel>Column</FieldLabel>
          <Select
            items={columnSelectItems}
            value={
              reference && reference.column !== "" ? reference.column : null
            }
            onValueChange={(name) => {
              if (typeof name === "string") update({ column: name });
            }}
          >
            <SelectTrigger
              className="w-full"
              disabled={
                target === undefined ||
                columnsState !== "ready" ||
                columnItems.length === 0
              }
              aria-invalid={
                columnsState === "error" ||
                noUniqueColumns ||
                columnMissing ||
                undefined
              }
            >
              <SelectValue
                className="whitespace-pre"
                placeholder={
                  columnsState === "loading"
                    ? "Loading columns…"
                    : "Choose a column"
                }
              />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {columnItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <span className="whitespace-pre">{item.label}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {target !== undefined && columnsState === "loading" && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Spinner />
              <span>Loading columns…</span>
            </div>
          )}
          {target !== undefined && columnsState === "error" && (
            <div className="flex items-center justify-between gap-2">
              <FieldError>
                {target.columnsError ?? "Couldn't load columns."}
              </FieldError>
              {target.onRetryColumns && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={target.onRetryColumns}
                >
                  Try again
                </Button>
              )}
            </div>
          )}
          {noUniqueColumns && (
            <FieldError>
              {target.columnsError ??
                "This table has no unique or primary key column to reference."}
            </FieldError>
          )}
          {columnMissing && reference && (
            <FieldError className="whitespace-pre-wrap">
              Referenced column {tableLabel}.
              {formatReferenceIdentifier(reference.column)} is no longer
              available. Choose another column or remove the reference.
            </FieldError>
          )}
        </Field>
        <Field>
          <FieldLabel>On delete</FieldLabel>
          <Select
            items={onDeleteItems}
            value={reference?.onDelete ?? "NO ACTION"}
            onValueChange={(value) => {
              const onDelete = Object.keys(onDeleteLabels).find(
                (candidate): candidate is OnDeleteAction => candidate === value,
              );
              if (onDelete !== undefined) update({ onDelete });
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {onDeleteItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {reference && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() => onChange?.({ ...column, references: undefined })}
          >
            Remove reference
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export type NewTableDialogContentProps = ReferencePickerProps & {
  schema: string;
  name: string;
  onNameChange?: (name: string) => void;
  description: string;
  onDescriptionChange?: (description: string) => void;
  /** Starts with id and created_at (08 DE-06). */
  columns: ColumnDraft[];
  onColumnsChange?: (columns: ColumnDraft[]) => void;
  types: string[];
  creating?: boolean;
  /** Table-level or server error shown inside the dialog while it stays open. */
  createError?: string;
  onCreate?: () => void;
};

/** The New table Dialog (08 화면의 Dialog). Creating adds the table to the local changes. */
export function NewTableDialogContent({
  schema,
  name,
  onNameChange,
  description,
  onDescriptionChange,
  columns,
  onColumnsChange,
  types,
  referenceTargets,
  referenceTargetsState = "ready",
  referenceTargetsError,
  onRetryReferenceTargets,
  onReferencePopoverOpenChange,
  creating = false,
  createError,
  onCreate,
}: NewTableDialogContentProps) {
  const replace = (next: ColumnDraft) =>
    onColumnsChange?.(
      columns.map((column) => (column.id === next.id ? next : column)),
    );
  const targetFor = (column: ColumnDraft) =>
    column.references
      ? referenceTargets.find(
          (candidate) => candidate.table === column.references?.table,
        )
      : undefined;
  const errorFor = (column: ColumnDraft) =>
    column.error ??
    resolveReferenceIssue(
      column.references,
      referenceTargets,
      referenceTargetsState,
      referenceTargetsError,
    );
  return (
    <DialogContent
      data-slot="new-table-dialog"
      className="sm:w-11/12 sm:max-w-4xl"
    >
      <DialogHeader>
        <DialogTitle>New table in {schema}</DialogTitle>
      </DialogHeader>
      <DialogBody className="max-h-120 overflow-y-auto">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="new-table-name">Name</FieldLabel>
            <Input
              id="new-table-name"
              value={name}
              onChange={(event) => onNameChange?.(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="new-table-description">
              Description{" "}
              <span className="font-normal text-muted-foreground">
                (optional)
              </span>
            </FieldLabel>
            <Input
              id="new-table-description"
              value={description}
              onChange={(event) => onDescriptionChange?.(event.target.value)}
            />
          </Field>
          <div className="flex flex-col gap-2">
            {/* The row lays out by the body width, which the window width doesn't tell. */}
            <div className="hidden gap-2 text-xs font-medium text-muted-foreground @3xl/field-group:flex">
              <span className="min-w-0 flex-1">Column</span>
              <span className="w-40 shrink-0">Type</span>
              <span className="w-36 shrink-0">Default</span>
              <span className="w-76 shrink-0" />
            </div>
            {columns.map((column) => (
              <div key={column.id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2 @3xl/field-group:flex-nowrap">
                  <Input
                    aria-label="Column name"
                    value={column.name}
                    className="min-w-32 flex-1"
                    aria-invalid={errorFor(column) !== undefined}
                    onChange={(event) =>
                      replace({ ...column, name: event.target.value })
                    }
                  />
                  <div className="w-full shrink-0 @3xl/field-group:w-40">
                    <TypeCombobox
                      value={column.type}
                      types={types}
                      onChange={(type) => replace({ ...column, type })}
                    />
                  </div>
                  <Input
                    aria-label="Default"
                    value={column.defaultValue}
                    placeholder="NULL"
                    className="min-w-32 flex-1 font-mono text-xs md:text-xs @3xl/field-group:w-36 @3xl/field-group:flex-none"
                    onChange={(event) =>
                      replace({ ...column, defaultValue: event.target.value })
                    }
                  />
                  <div className="flex w-full shrink-0 items-center justify-end gap-1 @3xl/field-group:w-76">
                    <ColumnToggles column={column} onChange={replace} />
                    <ReferencePopover
                      column={column}
                      onChange={replace}
                      referenceTargets={referenceTargets}
                      referenceTargetsState={referenceTargetsState}
                      referenceTargetsError={referenceTargetsError}
                      onRetryReferenceTargets={onRetryReferenceTargets}
                      onReferencePopoverOpenChange={
                        onReferencePopoverOpenChange
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={creating}
                      aria-label={`Remove ${column.name ? formatReferenceIdentifier(column.name) : "column"}`}
                      onClick={() =>
                        onColumnsChange?.(
                          columns.filter(
                            (candidate) => candidate.id !== column.id,
                          ),
                        )
                      }
                    >
                      <XIcon />
                    </Button>
                  </div>
                </div>
                {column.references && (
                  <p className="text-xs text-muted-foreground">
                    References{" "}
                    <span className="whitespace-pre">
                      {formatReferenceSummary(
                        column.references,
                        targetFor(column),
                      )}
                    </span>{" "}
                    · On delete {onDeleteLabels[column.references.onDelete]}
                  </p>
                )}
                {errorFor(column) && (
                  <FieldError className="whitespace-pre-wrap">
                    {errorFor(column)}
                  </FieldError>
                )}
              </div>
            ))}
            <Button
              variant="ghost"
              size="sm"
              className="self-start"
              disabled={creating}
              onClick={() => {
                let next = columns.length + 1;
                while (columns.some((c) => c.id === `column-${next}`))
                  next += 1;
                onColumnsChange?.([
                  ...columns,
                  {
                    id: `column-${next}`,
                    name: "",
                    type: "text",
                    defaultValue: "",
                    primaryKey: false,
                    nullable: true,
                    unique: false,
                  },
                ]);
              }}
            >
              <PlusIcon />
              Add column
            </Button>
          </div>
          <FieldDescription>
            The table is added to your local changes. Apply them or add them to
            a pull request to create it.
          </FieldDescription>
        </FieldGroup>
      </DialogBody>
      {/* Outside the scrolling body so the failure stays in view after Create. */}
      {createError && (
        <DialogBody>
          <p role="alert" className="text-paragraph-small text-destructive">
            {createError}
          </p>
        </DialogBody>
      )}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={creating} />}>
          Cancel
        </DialogClose>
        <Button
          disabled={creating || name.trim() === "" || columns.length === 0}
          onClick={onCreate}
        >
          {creating && <Spinner />}
          {creating ? "Creating…" : "Create"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export type ColumnDialogContentProps = ReferencePickerProps & {
  /** Undefined adds a column. A name edits that column. */
  editing?: string;
  hideDescription?: boolean;
  column: ColumnDraft;
  onChange?: (column: ColumnDraft) => void;
  /** The type when the dialog opened. Changing it shows the conversion help. */
  originalType?: string;
  typeError?: string;
  types: string[];
  saving?: boolean;
  onSave?: () => void;
};

/** Add column and Edit column (08 화면의 Dialog, DE-07). */
export function ColumnDialogContent({
  editing,
  column,
  onChange,
  hideDescription = false,
  originalType,
  typeError,
  types,
  referenceTargets,
  referenceTargetsState = "ready",
  referenceTargetsError,
  onRetryReferenceTargets,
  onReferencePopoverOpenChange,
  saving = false,
  onSave,
}: ColumnDialogContentProps) {
  const typeChanged =
    editing !== undefined &&
    originalType !== undefined &&
    originalType !== column.type;
  const target = column.references
    ? referenceTargets.find(
        (candidate) => candidate.table === column.references?.table,
      )
    : undefined;
  const columnError =
    column.error ??
    resolveReferenceIssue(
      column.references,
      referenceTargets,
      referenceTargetsState,
      referenceTargetsError,
    );
  return (
    <DialogContent data-slot="column-dialog" className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>
          {editing === undefined ? "Add column" : `Edit column ${editing}`}
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="column-name">Name</FieldLabel>
            <Input
              id="column-name"
              value={column.name}
              onChange={(event) =>
                onChange?.({ ...column, name: event.target.value })
              }
            />
          </Field>
          <Field data-invalid={!!typeError}>
            <FieldLabel htmlFor="column-type">Type</FieldLabel>
            <TypeCombobox
              id="column-type"
              invalid={!!typeError}
              value={column.type}
              types={types}
              onChange={(type) => onChange?.({ ...column, type })}
            />
            {typeError && (
              <FieldError id="column-type-error">{typeError}</FieldError>
            )}
            {typeChanged && (
              <FieldDescription>
                Existing values will be converted. Values that can't be
                converted will cause an error.
              </FieldDescription>
            )}
          </Field>
          <Field>
            <FieldLabel htmlFor="column-default">
              Default{" "}
              <span className="font-normal text-muted-foreground">
                (optional)
              </span>
            </FieldLabel>
            <Input
              id="column-default"
              value={column.defaultValue}
              placeholder="NULL"
              className="font-mono text-xs md:text-xs"
              onChange={(event) =>
                onChange?.({ ...column, defaultValue: event.target.value })
              }
            />
          </Field>
          <div className="flex items-center justify-between gap-2">
            <ColumnToggles column={column} onChange={onChange} />
            <ReferencePopover
              column={column}
              onChange={onChange}
              referenceTargets={referenceTargets}
              referenceTargetsState={referenceTargetsState}
              referenceTargetsError={referenceTargetsError}
              onRetryReferenceTargets={onRetryReferenceTargets}
              onReferencePopoverOpenChange={onReferencePopoverOpenChange}
            />
          </div>
          {column.references && (
            <p className="text-sm text-muted-foreground">
              References{" "}
              <span className="whitespace-pre">
                {formatReferenceSummary(column.references, target)}
              </span>{" "}
              · On delete {onDeleteLabels[column.references.onDelete]}
            </p>
          )}
          {!hideDescription && (
            <Field>
              <FieldLabel htmlFor="column-description">
                Description{" "}
                <span className="font-normal text-muted-foreground">
                  (optional)
                </span>
              </FieldLabel>
              <Textarea
                id="column-description"
                value={column.description ?? ""}
                onChange={(event) =>
                  onChange?.({ ...column, description: event.target.value })
                }
              />
            </Field>
          )}
          {columnError && (
            <FieldError className="whitespace-pre-wrap">
              {columnError}
            </FieldError>
          )}
        </FieldGroup>
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={saving || column.name.trim() === ""} onClick={onSave}>
          {saving && <Spinner />}
          {saving
            ? editing === undefined
              ? "Adding…"
              : "Saving…"
            : editing === undefined
              ? "Add"
              : "Save"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export type InsertRowDialogContentProps = {
  touch?: boolean;
  table: string;
  columns: DataColumn[];
  /** Typed values by column name. An empty value inserts the default (08 DE-04). */
  values: Record<string, string>;
  onValuesChange?: (values: Record<string, string>) => void;
  /** Rows a foreign key column can pick, by column name. */
  referenceOptions?: Record<string, ReferenceOption[]>;
  /** Look up a foreign key column's rows by the typed search, by column name (08 DE-02). */
  referenceSearch?: Record<string, ReferenceSearch>;
  inserting?: boolean;
  /**
   * Why the insert failed, such as a value too long for its column or a CHECK the row
   * breaks: `Couldn't insert the row.` and the reason (P-257).
   */
  error?: string;
  onInsert?: () => void;
};

type InsertFieldState = {
  "aria-required"?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
};

function placeholderOf(column: DataColumn) {
  if (column.defaultValue !== undefined) {
    return `Default: ${column.defaultValue}`;
  }
  return column.nullable ? "NULL" : undefined;
}

/**
 * A foreign key field: a trigger shaped like the other Selects that opens the
 * Combobox of the referenced table's rows (08 DE-02).
 */
function ReferenceInput({
  id,
  fieldState,
  column,
  value,
  placeholder,
  options,
  search,
  onChange,
}: {
  id: string;
  fieldState?: InsertFieldState;
  column: DataColumn;
  value: string;
  placeholder?: string;
  options: readonly ReferenceOption[];
  search?: ReferenceSearch;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Keep the picked row after a later search replaces the options.
  const [picked, setPicked] = useState<ReferenceOption>();
  const selected =
    options.find((option) => option.value === value) ??
    (picked?.value === value ? picked : undefined);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            id={id}
            {...fieldState}
            data-placeholder={value === "" ? "" : undefined}
            className="flex h-8 w-full items-center justify-between gap-1.5 rounded-lg border border-border bg-transparent py-2 pr-2 pl-2.5 text-left text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring data-placeholder:text-muted-foreground dark:bg-input-surface dark:hover:bg-input/50"
          />
        }
      >
        {value === "" ? (
          <span className="min-w-0 truncate">{placeholder}</span>
        ) : selected ? (
          <span className="flex min-w-0 flex-1">
            <ReferenceOptionText option={selected} />
          </span>
        ) : (
          <span className="min-w-0 truncate tabular-nums">{value}</span>
        )}
        <ChevronDownIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) p-0">
        <ReferenceCommand
          column={column}
          options={options}
          search={search}
          onSelect={(next) => {
            setPicked(options.find((option) => option.value === next));
            onChange(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * A date or timestamp typed in the form Postgres reads, with a Date Picker that fills
 * the date and keeps the time and offset already typed (08 DE-02).
 */
function DateInput({
  id,
  fieldState,
  column,
  value,
  placeholder,
  onChange,
}: {
  id: string;
  fieldState?: InsertFieldState;
  column: DataColumn;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const picked = value === "" ? undefined : parseISO(value.replace(" ", "T"));
  const selected =
    picked !== undefined && !Number.isNaN(picked.getTime())
      ? picked
      : undefined;
  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        {...fieldState}
        value={value}
        placeholder={placeholder}
        className="font-mono text-xs md:text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
      <InputGroupAddon align="inline-end">
        <Popover>
          <PopoverTrigger
            render={
              <InputGroupButton size="icon-xs" aria-label="Pick a date" />
            }
          >
            <CalendarIcon />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto p-3">
            <Calendar
              mode="single"
              selected={selected}
              defaultMonth={selected}
              onSelect={(date) => {
                if (date === undefined) return;
                const day = format(date, "yyyy-MM-dd");
                const time =
                  column.kind === "timestamp"
                    ? value.slice(10) || " 00:00:00"
                    : "";
                onChange(`${day}${time}`);
              }}
              className="p-0"
            />
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** The Insert row Dialog: a Vertical Field per column (08 화면의 Dialog). */
export function InsertRowDialogContent({
  touch,
  table,
  columns,
  values,
  onValuesChange,
  referenceOptions = {},
  referenceSearch = {},
  inserting = false,
  error,
  onInsert,
}: InsertRowDialogContentProps) {
  const set = (name: string, value: string) =>
    onValuesChange?.({ ...values, [name]: value });
  // An empty JSON field inserts the default or NULL, so only typed text has to parse.
  const invalidJson = (column: DataColumn) =>
    column.kind === "json" &&
    (values[column.name] ?? "") !== "" &&
    !isJson(values[column.name] ?? "");
  const hasInvalidJson = columns.some(invalidJson);
  const dialog = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const [attempt, setAttempt] = useState(0);
  const required = (column: DataColumn) =>
    touch && !column.nullable && column.defaultValue === undefined;
  const missing = touch
    ? columns.filter(
        (column) => required(column) && !(values[column.name] ?? "").trim(),
      )
    : [];
  const invalid = touch
    ? columns.filter((column) => {
        const text = values[column.name] ?? "";
        return text !== "" && invalidInteger(column, text);
      })
    : [];
  const first = missing[0] ?? invalid[0];
  const message =
    attempt && first
      ? missing.length
        ? "Complete " + missing.map((c) => c.name).join(", ") + "."
        : "Enter a whole number for " + first.name + "."
      : error;
  function submit() {
    if (!first) return onInsert?.();
    setAttempt((n) => n + 1);
    const field = dialog.current?.querySelector<HTMLElement>(
      "#" + CSS.escape("insert-row-" + first.name),
    );
    field?.focus({ preventScroll: true });
    requestAnimationFrame(() =>
      field
        ?.closest('[data-slot="field"]')
        ?.scrollIntoView({ block: "nearest" }),
    );
  }
  return (
    <DialogContent
      ref={dialog}
      data-slot="insert-row-dialog"
      className="sm:max-w-md"
    >
      <DialogHeader>
        <DialogTitle>Insert row into {table}</DialogTitle>
      </DialogHeader>
      <DialogBody className="max-h-120 overflow-y-auto">
        <FieldGroup className="gap-4">
          {columns.map((column) => {
            const id = `insert-row-${column.name}`;
            const value = values[column.name] ?? "";
            const placeholder = placeholderOf(column);
            const bad =
              !!attempt &&
              (missing.includes(column) || invalid.includes(column));
            const fieldState = touch
              ? {
                  "aria-required": required(column) || undefined,
                  "aria-invalid": bad || undefined,
                  "aria-describedby": bad ? errorId : undefined,
                }
              : undefined;
            const choices =
              column.kind === "enum"
                ? (column.enumValues ?? []).map((label) => ({
                    value: label,
                    label,
                  }))
                : column.kind === "boolean"
                  ? [
                      { value: "true", label: "true" },
                      { value: "false", label: "false" },
                    ]
                  : undefined;
            return (
              <Field key={column.name}>
                <FieldLabel
                  htmlFor={id}
                  data-required={required(column) || undefined}
                  data-invalid={bad || undefined}
                >
                  {column.name}{" "}
                  <span className="font-normal text-muted-foreground">
                    {column.type}
                  </span>
                </FieldLabel>
                {choices !== undefined ? (
                  <Select
                    items={choices}
                    value={value === "" ? null : value}
                    onValueChange={(next) => {
                      if (typeof next === "string") set(column.name, next);
                    }}
                  >
                    <SelectTrigger id={id} {...fieldState} className="w-full">
                      <SelectValue placeholder={placeholder} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {choices.map((choice) => (
                          <SelectItem key={choice.value} value={choice.value}>
                            {choice.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : column.kind === "reference" ? (
                  <ReferenceInput
                    id={id}
                    fieldState={fieldState}
                    column={column}
                    value={value}
                    placeholder={placeholder}
                    options={referenceOptions[column.name] ?? []}
                    search={referenceSearch[column.name]}
                    onChange={(next) => set(column.name, next)}
                  />
                ) : column.kind === "json" ? (
                  <>
                    <Textarea
                      id={id}
                      {...fieldState}
                      value={value}
                      placeholder={placeholder}
                      aria-invalid={bad || invalidJson(column) || undefined}
                      className="font-mono text-xs md:text-xs"
                      onChange={(event) => set(column.name, event.target.value)}
                    />
                    {invalidJson(column) && (
                      <FieldError>{INVALID_JSON_MESSAGE}</FieldError>
                    )}
                  </>
                ) : column.kind === "date" || column.kind === "timestamp" ? (
                  <>
                    <DateInput
                      id={id}
                      fieldState={fieldState}
                      column={column}
                      value={value}
                      placeholder={placeholder}
                      onChange={(next) => set(column.name, next)}
                    />
                    {hasTimeZone(column.type) && (
                      <FieldDescription>{TIME_ZONE_HINT}</FieldDescription>
                    )}
                  </>
                ) : (
                  <Input
                    id={id}
                    {...fieldState}
                    value={value}
                    placeholder={placeholder}
                    inputMode={column.kind === "number" ? "decimal" : undefined}
                    maxLength={columnMaxLength(column.type)}
                    onChange={(event) => set(column.name, event.target.value)}
                  />
                )}
              </Field>
            );
          })}
        </FieldGroup>
      </DialogBody>
      {/* Outside the scrolling body so the failure stays in view after Insert. */}
      {message && (
        <DialogBody>
          <FieldError id={errorId} className="whitespace-pre-wrap">
            {message}
          </FieldError>
        </DialogBody>
      )}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={inserting || hasInvalidJson} onClick={submit}>
          {inserting && <Spinner />}
          Insert
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
