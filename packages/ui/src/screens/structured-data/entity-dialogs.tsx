import { Button } from "@work-system/ui/components/ui/button";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@work-system/ui/components/ui/combobox";
import {
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { type ReactNode, useId } from "react";

/** A table that can hold an Entity's key, with its columns (08 EN-02, EN-03). */
export type EntityKeyTable = {
  schema: string;
  table: string;
  columns: string[];
};

/** The tables and columns the key Comboboxes offer. */
export type EntityKeyTables =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "ready"; tables: EntityKeyTable[] };

/** The fields of New entity (08 화면의 Dialog, EN-02). */
export type NewEntityValues = {
  /** Lowercase letters, numbers, and `_`, unique in the RDB (08 EN-02). */
  name: string;
  displayName: string;
  description: string;
  /** `{schema}.{table}`, or null before a table is chosen. */
  keyTable: string | null;
  /** In the order picked. More than one is a composite key (08 EN-03). */
  keyColumns: string[];
  labelColumn: string | null;
  /** Other names as typed, separated by commas. */
  synonyms: string;
};

export type NewEntityDialogContentProps = {
  values: NewEntityValues;
  onValuesChange?: (values: NewEntityValues) => void;
  keyTables: EntityKeyTables;
  /**
   * Such as `Use lowercase letters, numbers, and underscores.` or
   * `An entity named customer already exists.`
   */
  nameError?: string;
  /** `Key columns must be a primary key or unique.` (08 EN-03) */
  keyColumnsError?: string;
  creating?: boolean;
  /** `Couldn't create the entity.` and the reason (P-257). The Dialog stays open. */
  createError?: string;
  onCreate?: () => void;
};

function tableName(table: { schema: string; table: string }) {
  return `${table.schema}.${table.table}`;
}

function OptionalMark() {
  return <span className="font-normal text-muted-foreground"> (optional)</span>;
}

/**
 * What the key Comboboxes show while their lists load or fail, the same as
 * the Share Dialog's list (01 D-42).
 */
function KeyTablesStatus({
  keyTables,
}: {
  keyTables: EntityKeyTables | LinkColumnTables;
}) {
  if (keyTables.state === "loading") {
    return (
      <div className="flex justify-center py-6">
        <Spinner />
      </div>
    );
  }
  if (keyTables.state === "error") {
    return (
      <div className="flex flex-col items-center gap-2 py-6 text-paragraph-small text-muted-foreground">
        Couldn't load tables.
        <Button variant="outline" size="xs" onClick={keyTables.onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  return null;
}

function KeyTableCombobox({
  value,
  keyTables,
  onChange,
}: {
  value: string | null;
  keyTables: EntityKeyTables;
  onChange: (table: string) => void;
}) {
  const tables =
    keyTables.state === "ready" ? keyTables.tables.map(tableName) : [];
  return (
    <Combobox
      items={tables}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <ComboboxInput
        id="new-entity-key-table"
        placeholder="Choose a table"
        className="w-full"
      />
      <ComboboxContent>
        <KeyTablesStatus keyTables={keyTables} />
        {keyTables.state === "ready" && (
          <>
            <ComboboxEmpty>No tables found</ComboboxEmpty>
            <ComboboxList>
              {(table: string) => (
                <ComboboxItem key={table} value={table}>
                  {table}
                </ComboboxItem>
              )}
            </ComboboxList>
          </>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

/** Chips keep the order the columns were picked in, which is the key's order (08 EN-03). */
function KeyColumnsCombobox({
  value,
  columns,
  keyTables,
  invalid,
  disabled,
  onChange,
}: {
  value: string[];
  columns: string[];
  keyTables: EntityKeyTables;
  invalid: boolean;
  disabled: boolean;
  onChange: (columns: string[]) => void;
}) {
  const anchor = useComboboxAnchor();
  return (
    <Combobox
      multiple
      items={columns}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
    >
      <ComboboxChips ref={anchor}>
        {value.map((column) => (
          <ComboboxChip key={column}>{column}</ComboboxChip>
        ))}
        <ComboboxChipsInput
          id="new-entity-key-columns"
          placeholder={value.length === 0 ? "Choose columns" : undefined}
          aria-invalid={invalid || undefined}
          disabled={disabled}
        />
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <KeyTablesStatus keyTables={keyTables} />
        {keyTables.state === "ready" && (
          <>
            <ComboboxEmpty>No columns found</ComboboxEmpty>
            <ComboboxList>
              {(column: string) => (
                <ComboboxItem key={column} value={column}>
                  {column}
                </ComboboxItem>
              )}
            </ComboboxList>
          </>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

function NewEntityField({
  id,
  label,
  optional = false,
  children,
}: {
  id: string;
  label: string;
  optional?: boolean;
  children: ReactNode;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        {label}
        {optional && <OptionalMark />}
      </FieldLabel>
      {children}
    </Field>
  );
}

/** New entity (08 화면의 Dialog, EN-01~EN-03). */
export function NewEntityDialogContent({
  values,
  onValuesChange,
  keyTables,
  nameError,
  keyColumnsError,
  creating = false,
  createError,
  onCreate,
}: NewEntityDialogContentProps) {
  const update = (change: Partial<NewEntityValues>) =>
    onValuesChange?.({ ...values, ...change });
  const keyTable =
    keyTables.state === "ready"
      ? keyTables.tables.find((table) => tableName(table) === values.keyTable)
      : undefined;
  const columns = keyTable?.columns ?? [];
  const labelItems = [
    { value: null, label: "None" },
    ...columns.map((column) => ({ value: column, label: column })),
  ];
  const incomplete =
    values.name.trim() === "" ||
    values.displayName.trim() === "" ||
    values.keyTable === null ||
    values.keyColumns.length === 0;
  const invalid = nameError !== undefined || keyColumnsError !== undefined;

  return (
    <DialogContent data-slot="new-entity-dialog" className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>New entity</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <FieldGroup className="gap-4">
          <NewEntityField id="new-entity-name" label="Name">
            <Input
              id="new-entity-name"
              value={values.name}
              autoComplete="off"
              aria-invalid={nameError !== undefined || undefined}
              onChange={(event) => update({ name: event.target.value })}
            />
            {nameError && <FieldError>{nameError}</FieldError>}
          </NewEntityField>
          <NewEntityField id="new-entity-display-name" label="Display name">
            <Input
              id="new-entity-display-name"
              value={values.displayName}
              onChange={(event) => update({ displayName: event.target.value })}
            />
          </NewEntityField>
          <NewEntityField
            id="new-entity-description"
            label="Description"
            optional
          >
            <Textarea
              id="new-entity-description"
              value={values.description}
              className="max-h-40"
              onChange={(event) => update({ description: event.target.value })}
            />
          </NewEntityField>
          <NewEntityField id="new-entity-key-table" label="Key table">
            <KeyTableCombobox
              value={values.keyTable}
              keyTables={keyTables}
              onChange={(table) =>
                update({ keyTable: table, keyColumns: [], labelColumn: null })
              }
            />
          </NewEntityField>
          <NewEntityField id="new-entity-key-columns" label="Key columns">
            <KeyColumnsCombobox
              value={values.keyColumns}
              columns={columns}
              keyTables={keyTables}
              invalid={keyColumnsError !== undefined}
              disabled={values.keyTable === null}
              onChange={(keyColumns) => update({ keyColumns })}
            />
            {keyColumnsError ? (
              <FieldError>{keyColumnsError}</FieldError>
            ) : (
              <FieldDescription>
                The key uses the columns in this order.
              </FieldDescription>
            )}
          </NewEntityField>
          <NewEntityField
            id="new-entity-label-column"
            label="Label column"
            optional
          >
            <Select
              items={labelItems}
              value={values.labelColumn}
              onValueChange={(labelColumn) =>
                update({
                  labelColumn:
                    typeof labelColumn === "string" ? labelColumn : null,
                })
              }
            >
              <SelectTrigger
                id="new-entity-label-column"
                className="w-full"
                disabled={values.keyTable === null}
              >
                <SelectValue placeholder="None" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {labelItems.map((item) => (
                    <SelectItem key={item.label} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </NewEntityField>
          <NewEntityField id="new-entity-synonyms" label="Synonyms" optional>
            <Input
              id="new-entity-synonyms"
              value={values.synonyms}
              onChange={(event) => update({ synonyms: event.target.value })}
            />
            <FieldDescription>Separate names with commas.</FieldDescription>
          </NewEntityField>
          <FieldDescription>
            The entity is added to your local changes. Apply them or add them to
            a pull request to create it.
          </FieldDescription>
          {createError && (
            <p role="alert" className="text-paragraph-small text-destructive">
              {createError}
            </p>
          )}
        </FieldGroup>
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={creating || incomplete || invalid} onClick={onCreate}>
          {creating && <Spinner />}
          Create
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** A table Link a column… can point at (08 EN-04). */
export type LinkColumnTable = { schema: string; table: string };

/** The tables the Table Combobox of Link a column offers. */
export type LinkColumnTables =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "ready"; tables: LinkColumnTable[] };

/** A column with its type as the RDB names it, such as `uuid` or `text`. */
export type LinkColumnOption = { name: string; type: string };

/**
 * The columns of the chosen table. idle before a table is chosen. Stay loading
 * or error until the key columns' types are known as well.
 */
export type LinkColumnColumns =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "ready"; columns: LinkColumnOption[] };

export type LinkColumnDialogContentProps = {
  entityDisplayName: string;
  /** The key columns in the key's order (08 EN-03). type is unknown while it loads. */
  keyColumns: { name: string; type?: string }[];
  tables: LinkColumnTables;
  /** `{schema}.{table}`, or null before a table is chosen. */
  table: string | null;
  /** Clear the chosen columns along with it. */
  onTableChange?: (table: string) => void;
  columns: LinkColumnColumns;
  /** The column chosen for each key column, in the key's order. */
  values: (string | null)[];
  onValuesChange?: (values: (string | null)[]) => void;
  linking?: boolean;
  /**
   * Such as `These columns are already linked to Customer.` or
   * `Couldn't link the column.` and the reason (P-257). The Dialog stays open.
   */
  linkError?: string;
  onLink?: () => void;
};

/**
 * Link a column… of the Entity definition (08 EN-04, EN-10). Each key column
 * offers only the chosen table's columns of the same type.
 */
export function LinkColumnDialogContent({
  entityDisplayName,
  keyColumns,
  tables,
  table,
  onTableChange,
  columns,
  values,
  onValuesChange,
  linking = false,
  linkError,
  onLink,
}: LinkColumnDialogContentProps) {
  const id = useId();
  const tableId = `${id}-table`;
  const tableNames =
    tables.state === "ready" ? tables.tables.map(tableName) : [];
  const composite = keyColumns.length > 1;
  const complete =
    table !== null &&
    keyColumns.every((_, index) => (values[index] ?? null) !== null);

  return (
    <DialogContent
      data-slot="link-entity-column-dialog"
      className="sm:max-w-md"
    >
      <DialogHeader>
        <DialogTitle>Link a column</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {composite
            ? `Link ${entityDisplayName} to another table through columns that hold its key. Each column type must match its key column.`
            : `Link ${entityDisplayName} to another table through a column that holds its key. The column type must match the key.`}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor={tableId}>Table</FieldLabel>
            <Combobox
              items={tableNames}
              value={table}
              onValueChange={(next) => {
                if (next !== null) onTableChange?.(next);
              }}
            >
              <ComboboxInput
                id={tableId}
                placeholder="Choose a table"
                className="w-full"
                disabled={linking}
              />
              <ComboboxContent>
                <KeyTablesStatus keyTables={tables} />
                {tables.state === "ready" && (
                  <>
                    <ComboboxEmpty>No tables found</ComboboxEmpty>
                    <ComboboxList>
                      {(name: string) => (
                        <ComboboxItem
                          key={name}
                          value={name}
                          className="wrap-anywhere"
                        >
                          {name}
                        </ComboboxItem>
                      )}
                    </ComboboxList>
                  </>
                )}
              </ComboboxContent>
            </Combobox>
          </Field>
          {keyColumns.map((key, index) => {
            const columnId = `${id}-column-${index}`;
            const options =
              columns.state === "ready"
                ? columns.columns.filter((column) => column.type === key.type)
                : [];
            return (
              <Field key={key.name}>
                <FieldLabel htmlFor={columnId} className="wrap-anywhere">
                  {composite ? `Column for ${key.name}` : "Column"}
                </FieldLabel>
                <Select
                  items={options.map(({ name }) => ({
                    value: name,
                    label: name,
                  }))}
                  value={values[index] ?? null}
                  onValueChange={(value) =>
                    onValuesChange?.(
                      keyColumns.map((_, at) =>
                        at === index
                          ? typeof value === "string"
                            ? value
                            : null
                          : (values[at] ?? null),
                      ),
                    )
                  }
                >
                  <SelectTrigger
                    id={columnId}
                    className="w-full"
                    disabled={
                      linking || key.type === undefined || options.length === 0
                    }
                  >
                    <SelectValue
                      placeholder={
                        columns.state === "loading"
                          ? "Loading columns…"
                          : "Choose a column"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {options.map(({ name }) => (
                        <SelectItem key={name} value={name}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {key.type !== undefined && (
                  <FieldDescription className="wrap-anywhere">
                    {columns.state === "ready" && options.length === 0
                      ? `This table has no ${key.type} columns.`
                      : `Columns of type ${key.type}, like ${key.name}.`}
                  </FieldDescription>
                )}
              </Field>
            );
          })}
          {columns.state === "error" && (
            <div className="flex items-center gap-2 text-paragraph-small text-muted-foreground">
              Couldn't load columns.
              <Button variant="outline" size="xs" onClick={columns.onRetry}>
                Try again
              </Button>
            </div>
          )}
          <FieldDescription>
            The link is added to your local changes. Apply them or add them to a
            pull request to save it.
          </FieldDescription>
          {linkError && (
            <p
              role="alert"
              className="text-paragraph-small wrap-anywhere text-destructive"
            >
              {linkError}
            </p>
          )}
        </FieldGroup>
      </DialogBody>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={linking} />}>
          Cancel
        </DialogClose>
        <Button disabled={linking || !complete} onClick={onLink}>
          {linking && <Spinner />}
          Link
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
