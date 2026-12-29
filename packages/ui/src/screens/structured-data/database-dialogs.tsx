import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@work-system/ui/components/ui/combobox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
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
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@work-system/ui/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import type { DataBranchOption } from "@work-system/ui/patterns/structured-data/data-branch-selector";
import {
  type DeletionToConfirm,
  deletionsConfirmed,
} from "@work-system/ui/patterns/structured-data/deletion-confirm";
import { formatCount } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { ThreadAvatar } from "@work-system/ui/patterns/thread/thread-parts";
import {
  CheckIcon,
  CircleCheckIcon,
  GitBranchIcon,
  TriangleAlertIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useId, useState } from "react";

/** One table of the changes to apply (08 화면의 Apply changes). */
export type ApplyChangesTable = {
  schema: string;
  table: string;
  /** Shown instead of `schema.table` for a definition such as a Metric View. */
  label?: string;
  added: number;
  changed: number;
  deleted: number;
  /** The table's structure changed. */
  schemaChanged: boolean;
};

export type ApplyChangesSummaryProps = {
  tables: ApplyChangesTable[];
  /**
   * Structure changes apart from the row counts, such as `Create schema billing` or
   * `Add column note to sales.orders` (08 DE-14, P-275). Changes that can't be undone go
   * in irreversible only.
   */
  structureChanges?: string[];
  /**
   * Changes that can't be undone, such as `Delete table public.customers`,
   * `Drop column segment from public.customers`, `Delete schema billing and its 3 tables`,
   * `Change column amount in sales.orders from text to integer` or `Delete 12 rows`
   * (08 DE-08, DE-09).
   */
  irreversible: string[];
};

/**
 * What an apply to the original changes: row counts by table, structure changes, and
 * the changes that can't be undone. The Apply changes Dialog and the Agent's approval
 * card of `data.apply` show it (08 DE-14, DA-03).
 */
export function ApplyChangesSummary({
  tables,
  structureChanges = [],
  irreversible,
  confirmationFields,
}: ApplyChangesSummaryProps & {
  confirmationFields?: ReadonlyMap<number, ReactNode>;
}) {
  return (
    <>
      {tables.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {tables.map((table) => (
            <li
              key={table.label ?? `${table.schema}.${table.table}`}
              className="flex items-center gap-3 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 font-medium whitespace-pre-wrap wrap-anywhere">
                {table.label ?? `${table.schema}.${table.table}`}
              </span>
              {table.schemaChanged && <Badge variant="secondary">Schema</Badge>}
              <span className="flex shrink-0 gap-2 font-mono text-xs tabular-nums">
                {table.added > 0 && (
                  <span className="text-success-foreground">
                    +{formatCount(table.added)}
                  </span>
                )}
                {table.changed > 0 && (
                  <span className="text-badge-amber-foreground">
                    ~{formatCount(table.changed)}
                  </span>
                )}
                {table.deleted > 0 && (
                  <span className="text-destructive">
                    -{formatCount(table.deleted)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {structureChanges.length > 0 && (
        <div className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium">Structure changes</span>
          <ul className="list-disc pl-4">
            {structureChanges.map((change) => (
              <li key={change} className="whitespace-pre-wrap wrap-anywhere">
                {change}
              </li>
            ))}
          </ul>
        </div>
      )}
      {irreversible.length > 0 && (
        <Alert data-slot="apply-irreversible" variant="destructive">
          <TriangleAlertIcon aria-hidden className="text-destructive" />
          <AlertTitle className="text-destructive">
            These changes can't be undone:
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4 text-foreground">
              {irreversible.map((change, index) => (
                <li
                  key={`${change}:${index}`}
                  className="whitespace-pre-wrap wrap-anywhere"
                >
                  {confirmationFields?.get(index) ?? irreversibleLabel(change)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

/** Highlight the name when the generated summary identifies it unambiguously. */
function irreversibleLabel(change: string) {
  const kind = /^(Delete view|Drop column|Change column) /u.exec(change)?.[1];
  if (!kind) return change;
  const start = kind.length + 1;
  const separator = kind === "Change column" ? " in " : " from ";
  const end =
    kind === "Delete view" ? change.length : change.indexOf(separator, start);
  if (
    end < start ||
    (end < change.length && end !== change.lastIndexOf(separator))
  )
    return change;
  return (
    <>
      {change.slice(0, start)}
      <strong className="font-medium">{change.slice(start, end)}</strong>
      {change.slice(end)}
    </>
  );
}

export type ApplyChangesDialogContentProps = ApplyChangesSummaryProps & {
  databaseName: string;
  changeCount: number;
  /**
   * Each table and schema deletion, typed by name before Apply turns on (08 DE-08).
   * List them in irreversible as well.
   */
  deletions?: readonly DeletionToConfirm[];
  applying?: boolean;
  onApply?: () => void;
};

/** Apply changes on an RDB whose Require review is off (08 DE-14). */
export function ApplyChangesDialogContent({
  databaseName,
  changeCount,
  tables,
  structureChanges,
  irreversible,
  deletions = [],
  applying = false,
  onApply,
}: ApplyChangesDialogContentProps) {
  const [confirmValues, setConfirmValues] = useState<string[]>([]);
  const confirmId = useId();
  const confirmed = deletionsConfirmed(deletions, confirmValues);
  const irreversibleItems = [...irreversible];
  const confirmationFields = new Map<number, ReactNode>();
  let previous = -1;
  for (const [index, deletion] of deletions.entries()) {
    const target = deletion.target ?? deletion.name;
    const prefix = `Delete ${deletion.kind} `;
    const title = prefix + target;
    let item = irreversibleItems.findIndex(
      (change, position) =>
        position > previous &&
        (change === title ||
          (deletion.kind === "schema" &&
            change.startsWith(title) &&
            /^ and its (?:table|[0-9]+ tables)$/u.test(
              change.slice(title.length),
            ))),
    );
    if (item < 0) {
      item = irreversibleItems.push(title) - 1;
    } else {
      previous = item;
    }
    const fieldId = `${confirmId}-${index}`;
    const targetId = `${fieldId}-target`;
    const value = confirmValues[index] ?? "";
    const matched = value === deletion.name;
    confirmationFields.set(
      item,
      <>
        <span id={targetId}>
          {prefix}
          <strong className="font-medium">{target}</strong>
          {irreversibleItems[item]?.slice(title.length)}
        </span>
        <Field data-slot="apply-deletion-confirm" className="mt-1 mb-2 gap-1.5">
          <FieldLabel htmlFor={fieldId} className="block wrap-anywhere">
            Type {deletion.name} to confirm.
          </FieldLabel>
          <div className="relative">
            <Input
              id={fieldId}
              aria-describedby={targetId}
              value={value}
              autoComplete="off"
              spellCheck={false}
              disabled={applying}
              className={matched ? "pr-8" : undefined}
              onChange={(event) => {
                const next = deletions.map((_, i) => confirmValues[i] ?? "");
                next[index] = event.target.value;
                setConfirmValues(next);
              }}
            />
            {matched && (
              <CheckIcon
                role="img"
                aria-label="Name matches"
                className="pointer-events-none absolute inset-y-0 end-2 my-auto size-4 text-success-foreground"
              />
            )}
          </div>
        </Field>
      </>,
    );
  }
  const destructive = irreversibleItems.length > 0;
  return (
    <DialogContent
      data-slot="apply-changes-dialog"
      className="sm:max-w-lg"
      style={{ maxHeight: "calc(100dvh - 8 * var(--spacing))" }}
    >
      <DialogHeader className="shrink-0">
        <DialogTitle className="pr-8 wrap-anywhere">
          Apply {formatCount(changeCount)}{" "}
          {changeCount === 1 ? "change" : "changes"} to {databaseName}?
        </DialogTitle>
      </DialogHeader>
      <DialogBody className="min-h-0 overflow-y-auto [&>*]:shrink-0">
        <ApplyChangesSummary
          tables={tables}
          structureChanges={structureChanges}
          irreversible={irreversibleItems}
          confirmationFields={confirmationFields}
        />
      </DialogBody>
      <DialogFooter className="shrink-0">
        <DialogClose render={<Button variant="outline" />} disabled={applying}>
          Cancel
        </DialogClose>
        <Button
          variant={destructive ? "destructive" : "default"}
          disabled={applying || !confirmed}
          onClick={onApply}
        >
          {applying && <Spinner />}
          Apply
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** The fields of Connect database (08 DX-01). */
export type ConnectDatabaseValues = {
  name: string;
  displayName: string;
  connectionString: string;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  sslMode: "disable" | "require" | "verify-ca" | "verify-full";
  visibility: "public" | "private";
};

export type ConnectionTest =
  | { state: "idle" }
  | { state: "testing" }
  | {
      state: "connected";
      /** Such as `16.4`. */
      version: string;
      canWrite: boolean;
      schemas: { name: string; selected: boolean }[];
    }
  | { state: "failed"; message: string };

export type ConnectDatabaseDialogContentProps = {
  values: ConnectDatabaseValues;
  onValuesChange?: (values: ConnectDatabaseValues) => void;
  test: ConnectionTest;
  onTest?: () => void;
  canTest?: boolean;
  canConnect?: boolean;
  allowedSslModes?: readonly ConnectDatabaseValues["sslMode"][];
  hostError?: string;
  connectError?: string;
  onSchemaToggle?: (schema: string, selected: boolean) => void;
  connecting?: boolean;
  onConnect?: () => void;
};

const sslModes: ConnectDatabaseValues["sslMode"][] = [
  "disable",
  "require",
  "verify-ca",
  "verify-full",
];

/** The connection fields of 08 DX-01, shared by Connect database and Database settings. */
export type ConnectionValues = Pick<
  ConnectDatabaseValues,
  | "connectionString"
  | "host"
  | "port"
  | "database"
  | "user"
  | "password"
  | "sslMode"
>;

export function ConnectionFields({
  values,
  onChange,
  allowedSslModes = sslModes,
  hostError,
  disabled = false,
}: {
  values: ConnectionValues;
  onChange?: (values: ConnectionValues) => void;
  allowedSslModes?: readonly ConnectionValues["sslMode"][];
  hostError?: string;
  disabled?: boolean;
}) {
  const fieldId = useId();
  const text = (
    key: Exclude<keyof ConnectionValues, "sslMode">,
    label: string,
    options: { optional?: boolean; type?: string; mono?: boolean } = {},
  ) => (
    <Field data-invalid={(key === "host" && !!hostError) || undefined}>
      <FieldLabel htmlFor={`${fieldId}-${key}`}>
        {label}
        {options.optional && (
          <span className="font-normal text-muted-foreground"> (optional)</span>
        )}
      </FieldLabel>
      <Input
        id={`${fieldId}-${key}`}
        type={options.type}
        disabled={disabled}
        aria-invalid={(key === "host" && !!hostError) || undefined}
        aria-describedby={
          key === "host" && hostError ? `${fieldId}-host-error` : undefined
        }
        value={values[key]}
        autoComplete="off"
        className={options.mono ? "font-mono text-xs md:text-xs" : undefined}
        onChange={(event) =>
          onChange?.({ ...values, [key]: event.target.value })
        }
      />
      {key === "host" && hostError && (
        <FieldError id={`${fieldId}-host-error`}>{hostError}</FieldError>
      )}
    </Field>
  );
  const sslItems = allowedSslModes.map((mode) => ({
    value: mode,
    label: mode,
  }));
  return (
    <>
      {text("connectionString", "Connection string", {
        optional: true,
        type: "password",
        mono: true,
      })}
      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2">{text("host", "Host")}</div>
        {text("port", "Port")}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {text("user", "User")}
        {text("password", "Password", { type: "password" })}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {text("database", "Database")}
        <Field>
          <FieldLabel htmlFor={`${fieldId}-ssl-mode`}>SSL mode</FieldLabel>
          <Select
            items={sslItems}
            value={values.sslMode}
            disabled={disabled}
            onValueChange={(value) => {
              const sslMode = allowedSslModes.find(
                (candidate) => candidate === value,
              );
              if (sslMode !== undefined) onChange?.({ ...values, sslMode });
            }}
          >
            <SelectTrigger id={`${fieldId}-ssl-mode`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {sslItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </div>
    </>
  );
}

/** The result of Test connection (08 화면의 Connect database). */
export function ConnectionTestAlert({ test }: { test: ConnectionTest }) {
  if (test.state === "connected") {
    return (
      <Alert>
        <CircleCheckIcon />
        <AlertTitle className="font-normal">
          Connected to PostgreSQL {test.version}. This user can{" "}
          {test.canWrite ? "read and write" : "only read"}.
        </AlertTitle>
      </Alert>
    );
  }
  if (test.state === "failed") {
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle className="font-mono text-xs">{test.message}</AlertTitle>
      </Alert>
    );
  }
  return null;
}

/** A Checkbox per schema of an external RDB (08 DX-03). */
export function SchemaCheckboxes({
  schemas,
  onToggle,
  disabled = false,
}: {
  schemas: { name: string; selected: boolean }[];
  onToggle?: (schema: string, selected: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {schemas.map((schema) => (
        <Field key={schema.name} orientation="horizontal">
          <Checkbox
            id={`schema-${schema.name}`}
            checked={schema.selected}
            disabled={disabled}
            onCheckedChange={(checked) => onToggle?.(schema.name, checked)}
          />
          <FieldLabel htmlFor={`schema-${schema.name}`} className="font-normal">
            {schema.name}
          </FieldLabel>
        </Field>
      ))}
    </div>
  );
}

/** Connect a database (08 화면의 Dialog, DX-01). Connect turns on after a successful test. */
export function ConnectDatabaseDialogContent({
  values,
  onValuesChange,
  test,
  onTest,
  canTest = true,
  canConnect = true,
  allowedSslModes,
  hostError,
  connectError,
  onSchemaToggle,
  connecting = false,
  onConnect,
}: ConnectDatabaseDialogContentProps) {
  const fieldId = useId();
  const name = (key: "name" | "displayName", label: string) => (
    <Field>
      <FieldLabel htmlFor={`${fieldId}-${key}`}>{label}</FieldLabel>
      <Input
        id={`${fieldId}-${key}`}
        disabled={connecting}
        value={values[key]}
        autoComplete="off"
        onChange={(event) =>
          onValuesChange?.({ ...values, [key]: event.target.value })
        }
      />
    </Field>
  );

  return (
    <DialogContent
      data-slot="connect-database-dialog"
      className="max-h-dvh sm:max-w-lg"
      showCloseButton={!connecting}
    >
      <DialogHeader>
        <DialogTitle>Connect a database</DialogTitle>
      </DialogHeader>
      <DialogBody className="min-h-0 max-h-180 overflow-y-auto">
        <FieldGroup className="gap-4">
          <div className="grid grid-cols-2 gap-3">
            {name("name", "Name")}
            {name("displayName", "Display name")}
          </div>
          <ConnectionFields
            values={values}
            disabled={connecting}
            allowedSslModes={allowedSslModes}
            hostError={hostError}
            onChange={(next) => onValuesChange?.({ ...values, ...next })}
          />
          <VisibilityField
            value={values.visibility}
            disabled={connecting}
            onChange={(visibility) =>
              onValuesChange?.({ ...values, visibility })
            }
          />
          <Button
            variant="outline"
            className="self-start"
            disabled={connecting || !canTest || test.state === "testing"}
            onClick={onTest}
          >
            {test.state === "testing" && <Spinner />}
            Test connection
          </Button>
          <ConnectionTestAlert test={test} />
          {test.state === "connected" && (
            <Field>
              <FieldTitle>Schemas</FieldTitle>
              <SchemaCheckboxes
                schemas={test.schemas}
                disabled={connecting}
                onToggle={onSchemaToggle}
              />
            </Field>
          )}
          {connectError && (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle>{connectError}</AlertTitle>
            </Alert>
          )}
        </FieldGroup>
      </DialogBody>
      <DialogFooter>
        <DialogClose
          render={<Button variant="outline" />}
          disabled={connecting}
        >
          Cancel
        </DialogClose>
        <Button
          disabled={connecting || !canConnect || test.state !== "connected"}
          onClick={onConnect}
        >
          {connecting && <Spinner />}
          Connect
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** Visibility Radio of Connect database and Database settings (08 Database settings). */
export function VisibilityField({
  value,
  onChange,
  disabled = false,
}: {
  value: "public" | "private";
  onChange?: (value: "public" | "private") => void;
  disabled?: boolean;
}) {
  const options = [
    {
      value: "public" as const,
      label: "Public",
      description: "Everyone in the workspace can read and join.",
    },
    {
      value: "private" as const,
      label: "Private",
      description: "Only invited members can see this database.",
    },
  ];
  return (
    <Field>
      <FieldTitle>Visibility</FieldTitle>
      <RadioGroup
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          const option = options.find((candidate) => candidate.value === next);
          if (option !== undefined) onChange?.(option.value);
        }}
      >
        {options.map((option) => (
          <Field key={option.value} orientation="horizontal">
            <RadioGroupItem
              id={`visibility-${option.value}`}
              value={option.value}
            />
            <FieldContent>
              <FieldLabel htmlFor={`visibility-${option.value}`}>
                {option.label}
              </FieldLabel>
              <FieldDescription>{option.description}</FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </Field>
  );
}

export type DatabaseRole = "owner" | "admin" | "member";

const roleLabels: Record<DatabaseRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export type DatabaseMember = {
  id: string;
  name: string;
  email?: string;
  avatarSrc?: string;
  role: DatabaseRole;
};

export type DatabaseMembersDialogContentProps = {
  databaseName: string;
  members: DatabaseMember[];
  /**
   * RDB Admins and Owners add, change, and remove members (08 DP-05). Others
   * see the list only.
   */
  canManage: boolean;
  /** Only the Owner names Admins. */
  canAssignAdmin: boolean;
  /** Workspace members who aren't RDB members yet. */
  candidates: Omit<DatabaseMember, "role">[];
  onAddPerson?: (memberId: string) => void;
  onRoleChange?: (memberId: string, role: DatabaseRole) => void;
  onRemove?: (memberId: string) => void;
  leave?: { memberId: string; pending: boolean; onClick: () => void };
  status?: ReactNode;
};

/** {RDB} members (08 화면의 Dialog). */
export function DatabaseMembersDialogContent({
  databaseName,
  members,
  canManage,
  canAssignAdmin,
  candidates,
  onAddPerson,
  onRoleChange,
  onRemove,
  leave,
  status,
}: DatabaseMembersDialogContentProps) {
  const addPeopleLabelId = useId();
  const roleItems = (["admin", "member"] as const).map((role) => ({
    value: role,
    label: roleLabels[role],
  }));
  return (
    <DialogContent data-slot="database-members-dialog" className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{databaseName} members</DialogTitle>
      </DialogHeader>
      <DialogBody>
        {status}
        {canManage && (
          <Combobox
            items={candidates}
            itemToStringLabel={(person: Omit<DatabaseMember, "role">) =>
              person.name
            }
            value={null}
            onValueChange={(person: Omit<DatabaseMember, "role"> | null) => {
              if (person !== null) onAddPerson?.(person.id);
            }}
          >
            <ComboboxTrigger
              aria-labelledby={addPeopleLabelId}
              render={<Button variant="outline" className="self-start" />}
            >
              <UserPlusIcon />
              <span id={addPeopleLabelId}>Add people</span>
            </ComboboxTrigger>
            <ComboboxContent align="start" className="w-72">
              <ComboboxInput showTrigger={false} placeholder="Search people" />
              <ComboboxEmpty>No people found</ComboboxEmpty>
              <ComboboxList>
                {(person: Omit<DatabaseMember, "role">) => (
                  <ComboboxItem key={person.id} value={person}>
                    <ThreadAvatar
                      person={{
                        name: person.name,
                        avatarSrc: person.avatarSrc,
                      }}
                      size="floating"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{person.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {person.email}
                      </span>
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
        )}
        <div className="flex max-h-80 flex-col overflow-y-auto">
          {members.map((member) => (
            <Item key={member.id} size="sm" className="flex-nowrap px-0">
              <ItemMedia>
                <ThreadAvatar
                  person={{ name: member.name, avatarSrc: member.avatarSrc }}
                  size="floating"
                />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="block w-full truncate">
                  {member.name}
                </ItemTitle>
                {member.email && (
                  <ItemDescription className="truncate">
                    {member.email}
                  </ItemDescription>
                )}
              </ItemContent>
              <ItemActions className="gap-1">
                {leave?.memberId === member.id && member.role !== "owner" ? (
                  <>
                    <span className="text-sm text-muted-foreground">
                      {roleLabels[member.role]}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={leave.pending}
                      aria-busy={leave.pending}
                      onClick={leave.onClick}
                    >
                      {leave.pending && <Spinner />}
                      Leave database
                    </Button>
                  </>
                ) : canManage && member.role !== "owner" ? (
                  <>
                    <Select
                      items={roleItems}
                      value={member.role}
                      disabled={!canAssignAdmin}
                      onValueChange={(value) => {
                        const role = roleItems.find(
                          (item) => item.value === value,
                        );
                        if (role !== undefined) {
                          onRoleChange?.(member.id, role.value);
                        }
                      }}
                    >
                      <SelectTrigger
                        aria-label={`Role of ${member.name}`}
                        size="sm"
                        className="w-24"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {roleItems.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove ${member.name}`}
                      onClick={() => onRemove?.(member.id)}
                    >
                      <XIcon />
                    </Button>
                  </>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {roleLabels[member.role]}
                  </span>
                )}
              </ItemActions>
            </Item>
          ))}
        </div>
      </DialogBody>
    </DialogContent>
  );
}

export type MoveDataChangesDialogContentProps = {
  /** The branch the changes are on. */
  from: DataBranch | { kind: "retained" };
  allowOriginal?: boolean;
  /** Issues the viewer can see. The search narrows them. */
  issues: DataBranchOption[];
  search?: string;
  onSearchChange?: (search: string) => void;
  onMove?: (to: DataBranch) => void;
};

/** Move data changes to… Original or another issue (08 DV-14). */
export function MoveDataChangesDialogContent({
  from,
  allowOriginal = true,
  issues,
  search,
  onSearchChange,
  onMove,
}: MoveDataChangesDialogContentProps) {
  const fromKey = from.kind === "issue" ? from.issueKey : undefined;
  return (
    <DialogContent
      data-slot="move-data-changes-dialog"
      className="gap-0 p-0 sm:max-w-md"
    >
      <DialogHeader className="p-4 pb-2">
        <DialogTitle>Move data changes to…</DialogTitle>
      </DialogHeader>
      <Command className="rounded-none!">
        <CommandInput
          placeholder="Search issues"
          value={search}
          onValueChange={onSearchChange}
        />
        <CommandList className="max-h-80">
          <CommandEmpty>No issues found</CommandEmpty>
          {allowOriginal && from.kind !== "original" && (
            <CommandGroup>
              <CommandItem
                value="Original"
                onSelect={() => onMove?.({ kind: "original" })}
              >
                <GitBranchIcon className="text-muted-foreground" />
                Original
              </CommandItem>
            </CommandGroup>
          )}
          <CommandGroup heading="Issues">
            {issues
              .filter((issue) => issue.issueKey !== fromKey)
              .map((issue) => (
                <CommandItem
                  key={issue.issueKey}
                  value={`${issue.issueKey} ${issue.title}`}
                  onSelect={() =>
                    onMove?.({
                      kind: "issue",
                      issueKey: issue.issueKey,
                      title: issue.title,
                    })
                  }
                >
                  <span className="w-16 shrink-0 text-muted-foreground">
                    {issue.issueKey}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                </CommandItem>
              ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  );
}

/** A confirmation of 08 화면의 Alert Dialog. */
function ConfirmContent({
  title,
  discard,
  description,
  action,
  destructive = true,
  pending = false,
  onConfirm,
}: {
  title: string;
  discard?: boolean;
  description: string;
  action: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm?: () => void;
}) {
  return (
    <AlertDialogContent data-discard={discard || undefined}>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        <Button
          variant={destructive ? "destructive" : "default"}
          disabled={pending}
          onClick={onConfirm}
        >
          {pending && <Spinner />}
          {action}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

type ConfirmProps = { pending?: boolean; onConfirm?: () => void };

/** Discard changes? (08 DV-07). */
export function DiscardChangesAlertContent({
  count,
  scope,
  ...props
}: ConfirmProps & {
  count: number;
  scope?: { title: string; description: string; action: string };
}) {
  return (
    <ConfirmContent
      {...props}
      title="Discard changes?"
      description={`${formatCount(count)} local ${count === 1 ? "change" : "changes"} will be removed from this device.`}
      action="Discard"
      discard={!!scope}
      {...scope}
    />
  );
}

/** Disconnect {RDB}? (08 DX-08). */
export function DisconnectDatabaseAlertContent({
  databaseName,
  ...props
}: ConfirmProps & { databaseName: string }) {
  return (
    <ConfirmContent
      {...props}
      title={`Disconnect ${databaseName}?`}
      description="Queries and the table editor will stop working. Threads, entities, metrics, and history are kept."
      action="Disconnect"
    />
  );
}

/** Turn off review for {RDB}? (08 화면의 Require review). */
export function TurnOffReviewAlertContent({
  databaseName,
  ...props
}: ConfirmProps & { databaseName: string }) {
  return (
    <ConfirmContent
      {...props}
      title={`Turn off review for ${databaseName}?`}
      description="Members will be able to apply changes to this database without a pull request or anyone else's approval. We recommend keeping review on."
      action="Turn off review"
    />
  );
}

/** Discard remaining data changes? (08 DR-22). */
export function DiscardRemainingDataChangesAlertContent({
  databaseCount,
  ...props
}: ConfirmProps & { databaseCount: number }) {
  return (
    <ConfirmContent
      {...props}
      title="Discard remaining data changes?"
      description={`Changes to ${formatCount(databaseCount)} ${databaseCount === 1 ? "database" : "databases"} that haven't been applied will be removed from this pull request, and it will be marked as merged.`}
      action="Discard"
    />
  );
}

/** Remove this change? (08 DR-14). */
export function RemoveDependentChangeAlertContent({
  dependentCount,
  ...props
}: ConfirmProps & { dependentCount: number }) {
  return (
    <ConfirmContent
      {...props}
      title="Remove this change?"
      description={`${formatCount(dependentCount)} other ${dependentCount === 1 ? "change depends" : "changes depend"} on it and will be removed too.`}
      action="Remove"
      destructive={false}
    />
  );
}
