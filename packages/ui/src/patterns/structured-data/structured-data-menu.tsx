import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@work-system/ui/components/ui/command";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarItemsSkeleton,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  BoxIcon,
  ChartLineIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CodeXmlIcon,
  CopyIcon,
  DatabaseIcon,
  EllipsisIcon,
  EyeIcon,
  LayersIcon,
  LinkIcon,
  LockIcon,
  MessageCircleIcon,
  PencilIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  Table2Icon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  DataBranchSelector,
  type DataBranchSelectorProps,
} from "./data-branch-selector";
import {
  DataObjectBadge,
  DisabledHint,
  disabledEditHint,
  editBlockMessage,
  resolveEditBlock,
} from "./structured-data-parts";
import type {
  DatabaseSchema,
  DatabaseSummary,
  DataEditBlock,
  StructuredDataClient,
} from "./structured-data-types";

/** A place in Structured Data that opens as a tab (08 화면의 주소). */
export type StructuredDataLocation =
  | {
      kind: "database" | "sql-editor" | "entities" | "metrics";
      database: string;
    }
  | { kind: "schema"; database: string; schema: string }
  | { kind: "table"; database: string; schema: string; table: string };

/** Items after the opening items of a table's right-click menu. */
export type SidebarTableAction =
  | "open-in-sql-editor"
  | "comments"
  | "copy-name";

/** Actions on the chosen schema: its More menu and right-click menu. */
export type SidebarSchemaAction =
  | "new-table"
  | "rename"
  | "delete"
  | "comments";

export type StructuredDataMenuProps = {
  client: StructuredDataClient;
  branchSelector: Omit<DataBranchSelectorProps, "client">;
  /** The list of RDBs. */
  state: "ready" | "loading" | "error";
  /** RDBs the viewer can see, the built-in RDB first. */
  databases: DatabaseSummary[];
  /** Shows Connect database in the database selector. */
  canConnectDatabase: boolean;
  /**
   * Name of the RDB the menu shows. Without it the menu starts with the RDB of
   * `selected`, or the first RDB, and keeps the choice itself. The app keeps it on the device.
   */
  database?: string;
  onDatabaseChange?: (name: string) => void;
  /**
   * Schema of the chosen RDB whose tables the menu lists. Without it the menu
   * starts with the schema of `selected`, then `public`, then the first schema.
   */
  schema?: string;
  onSchemaChange?: (name: string) => void;
  /** The chosen RDB's schemas are loading. A failure is `schemasFailed` on the RDB. */
  schemasState?: "ready" | "loading";
  /** The chosen schema's tables. When ready they are the schema's `tables`. */
  tablesState?: "ready" | "loading" | "error";
  onRetryTables?: () => void;
  /** Search tables… Without it the menu keeps the text itself. */
  tableSearch?: string;
  onTableSearchChange?: (value: string) => void;
  /** The place of the active tab. */
  selected?: StructuredDataLocation;
  /** A click opens with "default". The right-click menu passes its target. */
  onOpen?: (location: StructuredDataLocation, target: OpenMenuTarget) => void;
  /** Double-click. With preview tabs (P-038) it keeps the tab open. */
  onKeep?: (location: StructuredDataLocation) => void;
  onCopyLink?: (location: StructuredDataLocation) => void;
  onTableAction?: (
    action: SidebarTableAction,
    location: Extract<StructuredDataLocation, { kind: "table" }>,
  ) => void;
  onSchemaAction?: (
    action: SidebarSchemaAction,
    location: Extract<StructuredDataLocation, { kind: "schema" }>,
  ) => void;
  /** New schema… in the schema selector. Opens the name Dialog for the RDB. */
  onNewSchema?: (database: string) => void;
  onConnectDatabase?: () => void;
  onRetry?: () => void;
  /** Try again when the chosen RDB's structure couldn't be read. */
  onRetrySchemas?: (database: string) => void;
  /** Join database for a public RDB the viewer hasn't joined (08 DE-13 5, DP-02). */
  onJoinDatabase?: (database: string) => void;
  /** Places the app doesn't offer for the chosen RDB. They are left out of the menu. */
  hiddenPlaces?: ("entities" | "metrics")[];
  /** Rename… and Delete schema… in the schema's More menu show only when turned on here. */
  schemaEdits?: { rename?: boolean; delete?: boolean };
  /** Comments in the schema's More menu. On unless the app turns it off. */
  schemaComments?: boolean;
};

function locationKey(location: StructuredDataLocation | undefined) {
  if (location === undefined) return "";
  if (location.kind === "table") {
    return `table:${location.database}/${location.schema}/${location.table}`;
  }
  if (location.kind === "schema") {
    return `schema:${location.database}/${location.schema}`;
  }
  return `${location.kind}:${location.database}`;
}

/** The schema the menu starts with for an RDB: the selected place's, then public, then the first. */
function startingSchema(
  database: DatabaseSummary,
  selected: StructuredDataLocation | undefined,
) {
  if (
    selected?.database === database.name &&
    (selected.kind === "schema" || selected.kind === "table")
  ) {
    return selected.schema;
  }
  const publicSchema = database.schemas.find(
    (schema) => schema.name === "public",
  );
  return publicSchema?.name ?? database.schemas[0]?.name;
}

/**
 * The Structured Data menu in the sidebar Menu List (08 Structured Data 사이드바 메뉴, P-240):
 * the branch, one RDB, its places, and the tables of one schema.
 */
export function StructuredDataMenu(props: StructuredDataMenuProps) {
  const {
    client,
    branchSelector,
    state,
    databases,
    canConnectDatabase,
    selected,
    onConnectDatabase,
    onRetry,
  } = props;
  const [chosenDatabase, setChosenDatabase] = useState<string>();
  const [localBranchOpen, setLocalBranchOpen] = useState(false);
  const [reviewGuide, setReviewGuide] = useState<ReviewGuideAction>();
  const databaseName = props.database ?? chosenDatabase ?? selected?.database;
  const database =
    databases.find((candidate) => candidate.name === databaseName) ??
    databases[0];
  const branchOpen = branchSelector.open ?? localBranchOpen;

  const chooseDatabase = (name: string) => {
    setChosenDatabase(name);
    props.onDatabaseChange?.(name);
  };
  const changeBranchOpen = (open: boolean) => {
    setLocalBranchOpen(open);
    branchSelector.onOpenChange?.(open);
  };
  const joinBlock =
    database &&
    resolveEditBlock({ client, database, branch: branchSelector.branch }) ===
      "not-member";

  return (
    <nav
      aria-label="Structured Data"
      data-slot="structured-data-menu"
      className="flex h-full flex-col"
    >
      <div className="flex shrink-0 flex-col gap-2 px-2 pb-3">
        <DataBranchSelector
          client={client}
          {...branchSelector}
          open={branchOpen}
          onOpenChange={changeBranchOpen}
        />
        {state === "ready" && database && (
          <DatabaseSelector
            databases={databases}
            database={database}
            canConnectDatabase={canConnectDatabase}
            onDatabaseChange={chooseDatabase}
            onConnectDatabase={onConnectDatabase}
          />
        )}
        {state === "ready" && database && joinBlock && (
          <div data-slot="structured-data-join" className="flex flex-col gap-1">
            <span className="px-2 text-xs font-medium text-muted-foreground">
              Join this database to edit
            </span>
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => props.onJoinDatabase?.(database.name)}
            >
              Join database
            </Button>
          </div>
        )}
      </div>
      {state === "loading" && (
        <SidebarItems>
          <SidebarItemsSkeleton />
        </SidebarItems>
      )}
      {state === "error" && (
        <MenuLoadError message="Couldn't load databases" onRetry={onRetry} />
      )}
      {state === "ready" && !database && (
        <EmptyDatabases
          canConnect={canConnectDatabase}
          onConnect={onConnectDatabase}
        />
      )}
      {state === "ready" && database && (
        <DatabasePlaces
          key={database.name}
          {...props}
          database={database}
          onReviewRequired={setReviewGuide}
        />
      )}
      {database && (
        <ChooseIssueDialog
          open={reviewGuide !== undefined}
          onOpenChange={(open) => {
            if (!open) setReviewGuide(undefined);
          }}
          title={reviewGuide ?? "New table"}
          databaseName={database.displayName}
          onChooseIssue={() => {
            setReviewGuide(undefined);
            changeBranchOpen(true);
          }}
        />
      )}
    </nav>
  );
}

/** What the viewer tried while edits go through pull requests. */
type ReviewGuideAction = "New table" | "New schema";

/** 08 RDB 탭과 Schema 탭: public can't be renamed or deleted. */
const PUBLIC_SCHEMA_HINT = "The public schema can't be renamed or deleted.";

/** New table, Rename…, and Delete schema… of a schema the branch deleted (P-282). */
const DELETED_SCHEMA_HINT = "This schema is deleted on this branch.";

/**
 * Why a structure edit (New table, New schema…, Rename…, Delete schema…) can't
 * run at all: DE-13 1 to 5, then the app's own reason such as DB-15. DE-13 6
 * isn't one of them because an issue branch makes the edit possible.
 */
function blockingHint(
  block: DataEditBlock | undefined,
  database: DatabaseSummary,
) {
  if (block !== undefined && block !== "review-required") {
    return disabledEditHint(block);
  }
  return database.structureEditHint;
}

/**
 * New table or New schema on the Original branch of an RDB with Require review on
 * (08 DE-13 6, P-240). The button stays enabled and opens this Dialog instead
 * of the create Dialog. Choose issue opens the branch selector.
 */
export function ChooseIssueDialog({
  open,
  onOpenChange,
  title,
  databaseName,
  onChooseIssue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  databaseName: string;
  onChooseIssue: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {editBlockMessage("review-required", databaseName)}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button onClick={onChooseIssue}>Choose issue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The RDB's state after its name: lock, Read only, Review off, and circle-alert (08 사이드바 메뉴). */
function DatabaseIndicators({ database }: { database: DatabaseSummary }) {
  return (
    <>
      {database.visibility === "private" && (
        <LockIcon
          aria-label="Private"
          className="size-3 shrink-0 text-muted-foreground"
        />
      )}
      {/* An unreachable RDB shows circle-alert in place of its Badges (DX-06). */}
      {database.readOnly && !database.unavailable && (
        <Badge variant="secondary">Read only</Badge>
      )}
      {!database.reviewRequired && !database.unavailable && (
        <Badge variant="amber">Review off</Badge>
      )}
      {database.unavailable && (
        <Tooltip>
          <TooltipTrigger render={<span className="flex shrink-0" />}>
            <CircleAlertIcon
              role="img"
              aria-label={`Can't reach ${database.displayName}`}
              className="size-3.5 text-badge-amber-foreground"
            />
          </TooltipTrigger>
          <TooltipContent>Can't reach {database.displayName}</TooltipContent>
        </Tooltip>
      )}
    </>
  );
}

/**
 * A full-width Outline Small button with the chosen RDB. It opens a Command
 * with the RDBs and Connect database.
 */
export function DatabaseSelector({
  databases,
  database,
  canConnectDatabase,
  onDatabaseChange,
  onConnectDatabase,
}: {
  databases: DatabaseSummary[];
  database: DatabaseSummary;
  canConnectDatabase: boolean;
  onDatabaseChange: (name: string) => void;
  onConnectDatabase?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Database: ${database.displayName}`}
            className="h-auto min-h-7 w-full min-w-0 justify-start py-0.5"
          />
        }
      >
        <DatabaseIcon />
        <span
          className="min-w-0 whitespace-normal wrap-anywhere text-left"
          title={database.displayName}
        >
          {database.displayName}
        </span>
        <DatabaseIndicators database={database} />
        <ChevronDownIcon className="ml-auto text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder="Search databases" />
          <CommandList>
            <CommandEmpty>No databases found</CommandEmpty>
            <CommandGroup heading="Databases">
              {databases.map((candidate) => (
                <CommandItem
                  key={candidate.name}
                  value={`${candidate.displayName} ${candidate.name}`}
                  data-checked={candidate.name === database.name}
                  onSelect={() => {
                    onDatabaseChange(candidate.name);
                    setOpen(false);
                  }}
                >
                  <DatabaseIcon className="text-muted-foreground" />
                  <span
                    className="min-w-0 whitespace-normal wrap-anywhere"
                    title={candidate.displayName}
                  >
                    {candidate.displayName}
                  </span>
                  <DatabaseIndicators database={candidate} />
                </CommandItem>
              ))}
            </CommandGroup>
            {canConnectDatabase && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    value="Connect database"
                    onSelect={() => {
                      setOpen(false);
                      onConnectDatabase?.();
                    }}
                  >
                    <PlusIcon />
                    Connect database
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

type ChosenDatabaseProps = Omit<StructuredDataMenuProps, "database"> & {
  database: DatabaseSummary;
  onReviewRequired: (action: ReviewGuideAction) => void;
};

/** The chosen RDB: Overview, SQL editor, Entities, Metrics, then one schema's tables. */
function DatabasePlaces({ database, ...props }: ChosenDatabaseProps) {
  const selectedKey = locationKey(props.selected);
  const places = [
    { kind: "database", label: "Overview", icon: <DatabaseIcon /> },
    { kind: "sql-editor", label: "SQL editor", icon: <CodeXmlIcon /> },
    { kind: "entities", label: "Entities", icon: <BoxIcon /> },
    { kind: "metrics", label: "Metrics", icon: <ChartLineIcon /> },
  ] as const;
  return (
    <>
      <SidebarItems>
        {places
          .filter(
            (place) =>
              !(props.hiddenPlaces ?? []).some(
                (hidden) => hidden === place.kind,
              ),
          )
          .map((place) => {
            const location: StructuredDataLocation = {
              kind: place.kind,
              database: database.name,
            };
            return (
              <OpeningContextMenu
                key={place.kind}
                {...props}
                location={location}
              >
                <SidebarMenuItem
                  label={place.label}
                  icon={place.icon}
                  active={selectedKey === locationKey(location)}
                  onSelect={() => props.onOpen?.(location, "default")}
                  onKeep={() => props.onKeep?.(location)}
                />
              </OpeningContextMenu>
            );
          })}
      </SidebarItems>
      <SchemaTables {...props} database={database} />
    </>
  );
}

/**
 * The Tables group: the schema selector with its More menu, New table,
 * Search tables…, and the chosen schema's tables. Only the tables scroll.
 */
function SchemaTables({ database, ...props }: ChosenDatabaseProps) {
  const {
    client,
    branchSelector,
    schemasState = "ready",
    tablesState = "ready",
    selected,
  } = props;
  const [chosenSchema, setChosenSchema] = useState<string>();
  const [localSearch, setLocalSearch] = useState("");
  const search = props.tableSearch ?? localSearch;
  const schemaName =
    props.schema ?? chosenSchema ?? startingSchema(database, selected);
  const schemas = [...database.schemas].sort(
    (left, right) =>
      Number(left.locked ?? false) - Number(right.locked ?? false),
  );
  const schema = schemas.find((candidate) => candidate.name === schemaName);
  const databaseBlock = resolveEditBlock({
    client,
    database,
    branch: branchSelector.branch,
  });

  const chooseSchema = (name: string) => {
    setChosenSchema(name);
    props.onSchemaChange?.(name);
  };
  const changeSearch = (value: string) => {
    setLocalSearch(value);
    props.onTableSearchChange?.(value);
  };

  if (database.unavailable) {
    return (
      <MenuEmpty>
        Can't reach {database.displayName}. Retrying every minute.
      </MenuEmpty>
    );
  }
  if (database.schemasFailed) {
    return (
      <MenuLoadError
        message="Couldn't load schemas"
        onRetry={() => props.onRetrySchemas?.(database.name)}
      />
    );
  }
  if (schemasState === "loading") {
    return (
      <SidebarItems>
        <SidebarItemsSkeleton />
      </SidebarItems>
    );
  }

  const schemaLocation =
    schema &&
    ({
      kind: "schema",
      database: database.name,
      schema: schema.name,
    } as const);
  const schemaBlock =
    schema &&
    resolveEditBlock({
      client,
      database,
      branch: branchSelector.branch,
      productData: schema.locked,
    });
  const newSchemaHint = blockingHint(databaseBlock, database);
  const newTableHint =
    blockingHint(schemaBlock, database) ??
    (schema?.branchStatus === "deleted" ? DELETED_SCHEMA_HINT : undefined);
  const schemaEditHint =
    newTableHint ??
    (schemaBlock === "review-required"
      ? disabledEditHint(schemaBlock)
      : schema?.name === "public"
        ? PUBLIC_SCHEMA_HINT
        : undefined);
  const query = search.trim().toLowerCase();
  const tables = (schema?.tables ?? []).filter((table) =>
    table.name.toLowerCase().includes(query),
  );
  const noTables = tablesState === "ready" && schema?.tables.length === 0;
  return (
    <div
      data-slot="structured-data-tables"
      className="flex min-h-0 flex-1 flex-col pt-1"
    >
      {/* The label sits one row gap above the schema selector, like a label above its first row. */}
      <SidebarItems className="pb-0.5">
        <SidebarGroupLabel type="base" label="Tables" />
      </SidebarItems>
      <div className="flex shrink-0 flex-col gap-2 px-2 pb-2">
        <SchemaSelector
          schemas={schemas}
          schema={schema}
          newSchemaHint={newSchemaHint}
          onSchemaChange={chooseSchema}
          onNewSchema={() =>
            databaseBlock === "review-required"
              ? props.onReviewRequired("New schema")
              : props.onNewSchema?.(database.name)
          }
        />
        {schemaLocation && (
          <div className="flex gap-1">
            <div className="min-w-0 flex-1">
              <NewTableButton
                hint={newTableHint}
                onClick={() =>
                  schemaBlock === "review-required"
                    ? props.onReviewRequired("New table")
                    : props.onSchemaAction?.("new-table", schemaLocation)
                }
              />
            </div>
            <SchemaMoreMenu
              {...props}
              location={schemaLocation}
              editHint={schemaEditHint}
            />
          </div>
        )}
        {schema && tablesState === "ready" && !noTables && (
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search tables"
              placeholder="Search tables…"
              value={search}
              onChange={(event) => changeSearch(event.target.value)}
            />
          </InputGroup>
        )}
      </div>
      {schema && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {tablesState === "error" && (
            <MenuLoadError
              message="Couldn't load tables"
              onRetry={props.onRetryTables}
            />
          )}
          {noTables && <MenuEmpty>No tables yet</MenuEmpty>}
          {tablesState === "ready" && !noTables && tables.length === 0 && (
            <MenuEmpty>No tables found</MenuEmpty>
          )}
          <SidebarItems>
            {tablesState === "loading" && <SidebarItemsSkeleton />}
            {tablesState === "ready" &&
              tables.map((table) => {
                const location = {
                  kind: "table",
                  database: database.name,
                  schema: schema.name,
                  table: table.name,
                } as const;
                return (
                  <TableItem
                    key={table.name}
                    {...props}
                    location={location}
                    view={table.kind === "view"}
                    branchStatus={table.branchStatus}
                    previousName={table.previousName}
                    active={locationKey(selected) === locationKey(location)}
                  />
                );
              })}
          </SidebarItems>
        </div>
      )}
    </div>
  );
}

/**
 * A full-width Outline Small button with the chosen schema. It opens a Command
 * with the RDB's schemas and New schema….
 */
function SchemaSelector({
  schemas,
  schema,
  newSchemaHint,
  onSchemaChange,
  onNewSchema,
}: {
  schemas: DatabaseSchema[];
  schema: DatabaseSchema | undefined;
  newSchemaHint: string | undefined;
  onSchemaChange: (name: string) => void;
  onNewSchema: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Schema: ${schema?.name ?? "none"}`}
            className="w-full min-w-0 justify-start"
          />
        }
      >
        <LayersIcon />
        <span className="shrink-0 font-normal text-muted-foreground">
          Schema
        </span>
        {schema ? (
          <span className="min-w-0 truncate text-left" title={schema.name}>
            {schema.name}
          </span>
        ) : (
          <span className="min-w-0 truncate text-left font-normal text-muted-foreground">
            None
          </span>
        )}
        {schema?.locked && (
          <LockIcon
            aria-label="Read only"
            className="size-3 shrink-0 text-muted-foreground"
          />
        )}
        {schema?.branchStatus && (
          <DataObjectBadge
            status={schema.branchStatus}
            previousName={schema.previousName}
          />
        )}
        <ChevronDownIcon className="ml-auto text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command>
          <CommandInput placeholder="Search schemas" />
          <CommandList>
            <CommandEmpty>No schemas found</CommandEmpty>
            {schemas.length > 0 && (
              <CommandGroup heading="Schemas">
                {schemas.map((candidate) => (
                  <CommandItem
                    key={candidate.name}
                    value={candidate.name}
                    data-checked={candidate.name === schema?.name}
                    onSelect={() => {
                      onSchemaChange(candidate.name);
                      setOpen(false);
                    }}
                  >
                    <LayersIcon className="text-muted-foreground" />
                    <span className="min-w-0 truncate" title={candidate.name}>
                      {candidate.name}
                    </span>
                    {candidate.locked && (
                      <LockIcon
                        aria-label="Read only"
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                    )}
                    {candidate.branchStatus && (
                      <DataObjectBadge
                        status={candidate.branchStatus}
                        previousName={candidate.previousName}
                      />
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            <CommandSeparator />
            <CommandGroup>
              {newSchemaHint === undefined ? (
                <CommandItem
                  value="New schema"
                  onSelect={() => {
                    setOpen(false);
                    onNewSchema();
                  }}
                >
                  <PlusIcon />
                  New schema…
                </CommandItem>
              ) : (
                <DisabledHint hint={newSchemaHint} side="right">
                  <CommandItem value="New schema" disabled>
                    <PlusIcon />
                    New schema…
                  </CommandItem>
                </DisabledHint>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** The chosen schema's More menu: open it, its channel, its link, and its edits. */
function SchemaMoreMenu({
  location,
  editHint,
  onOpen,
  onCopyLink,
  onSchemaAction,
  schemaEdits = {},
  schemaComments = true,
}: Pick<
  StructuredDataMenuProps,
  "onOpen" | "onCopyLink" | "onSchemaAction" | "schemaEdits" | "schemaComments"
> & {
  location: Extract<StructuredDataLocation, { kind: "schema" }>;
  /** Why Rename… and Delete schema… are disabled, if they are. */
  editHint: string | undefined;
}) {
  const edit = (action: "rename" | "delete", label: string) => {
    const Icon = action === "delete" ? Trash2Icon : PencilIcon;
    const variant = action === "delete" ? "destructive" : "default";
    if (editHint !== undefined) {
      return (
        <DisabledHint hint={editHint} side="right">
          <DropdownMenuItem variant={variant} disabled>
            <Icon aria-hidden />
            {label}
          </DropdownMenuItem>
        </DisabledHint>
      );
    }
    return (
      <DropdownMenuItem
        variant={variant}
        onClick={() => onSchemaAction?.(action, location)}
      >
        <Icon aria-hidden />
        {label}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={`More for ${location.schema}`}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={() => onOpen?.(location, "default")}>
          <LayersIcon aria-hidden />
          Open schema
        </DropdownMenuItem>
        {schemaComments && (
          <DropdownMenuItem
            onClick={() => onSchemaAction?.("comments", location)}
          >
            <MessageCircleIcon aria-hidden />
            Comments
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => onCopyLink?.(location)}>
          <LinkIcon aria-hidden />
          Copy link
        </DropdownMenuItem>
        {(schemaEdits.rename || schemaEdits.delete) && (
          <DropdownMenuSeparator />
        )}
        {schemaEdits.rename && edit("rename", "Rename…")}
        {schemaEdits.delete && edit("delete", "Delete schema…")}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** New table for the chosen schema. While it can't run it is disabled with the reason. */
function NewTableButton({
  hint,
  onClick,
}: {
  hint: string | undefined;
  onClick: () => void;
}) {
  if (hint !== undefined) {
    return (
      // Below the button, so the hint doesn't cover the schema's More button on its right.
      <DisabledHint hint={hint} side="bottom">
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start"
          disabled
        >
          <PlusIcon />
          New table
        </Button>
      </DisabledHint>
    );
  }
  return (
    <Button
      variant="outline"
      size="sm"
      className="w-full justify-start"
      onClick={onClick}
    >
      <PlusIcon />
      New table
    </Button>
  );
}

/** A table or view of the chosen schema, with Added, Deleted, or Renamed on a data branch. */
function TableItem({
  location,
  view,
  branchStatus,
  previousName,
  active,
  ...props
}: StructuredDataMenuProps & {
  location: Extract<StructuredDataLocation, { kind: "table" }>;
  view: boolean;
  branchStatus: DatabaseSchema["tables"][number]["branchStatus"];
  previousName: string | undefined;
  active: boolean;
}) {
  return (
    <OpeningContextMenu
      {...props}
      location={location}
      actions={
        <>
          <ContextMenuItem
            onClick={() =>
              props.onTableAction?.("open-in-sql-editor", location)
            }
          >
            <CodeXmlIcon aria-hidden />
            Open in SQL editor
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => props.onTableAction?.("comments", location)}
          >
            <MessageCircleIcon aria-hidden />
            Comments
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => props.onTableAction?.("copy-name", location)}
          >
            <CopyIcon aria-hidden />
            Copy name
          </ContextMenuItem>
        </>
      }
    >
      <SidebarMenuItem
        label={location.table}
        labelPlaceholder={
          <span className="min-w-0 flex-1 truncate" title={location.table}>
            {location.table}
          </span>
        }
        icon={view ? <EyeIcon /> : <Table2Icon />}
        active={active}
        badge={
          branchStatus ? (
            <DataObjectBadge
              status={branchStatus}
              previousName={previousName}
            />
          ) : undefined
        }
        onSelect={() => props.onOpen?.(location, "default")}
        onKeep={() => props.onKeep?.(location)}
      />
    </OpeningContextMenu>
  );
}

/** Fills the rest of the menu in place of a list, such as No tables yet (P-243). */
function MenuEmpty({ children }: { children: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{children}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

/** A list that didn't load, centered in its place with Try again (P-243). */
function MenuLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <Empty role="alert" data-slot="sidebar-items-error">
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function EmptyDatabases({
  canConnect,
  onConnect,
}: {
  canConnect: boolean;
  onConnect?: () => void;
}) {
  if (canConnect) {
    return (
      <SidebarItems>
        <SidebarGroupLabel type="base" label="Databases" />
        <SidebarMenuItem
          label="Connect database"
          icon={<PlusIcon />}
          onSelect={onConnect}
        />
      </SidebarItems>
    );
  }
  return <MenuEmpty>No databases</MenuEmpty>;
}

/** Right-click menu of an opening element: the items of 02 S-91, then its own actions. */
function OpeningContextMenu({
  location,
  actions,
  children,
  onOpen,
  onCopyLink,
}: Pick<StructuredDataMenuProps, "onOpen" | "onCopyLink"> & {
  location: StructuredDataLocation;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="w-full">{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <OpenMenuItems
          frame="sidebar"
          onOpen={(target) => onOpen?.(location, target)}
          onCopyLink={() => onCopyLink?.(location)}
        />
        {actions && (
          <>
            <ContextMenuSeparator />
            {actions}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
