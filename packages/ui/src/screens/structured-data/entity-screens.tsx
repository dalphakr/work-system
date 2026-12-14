import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
} from "@work-system/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import { DataGrid } from "@work-system/ui/patterns/structured-data/data-grid";
import {
  DisabledHint,
  disabledEditHint,
  formatCount,
  pluralize,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataColumn,
  DataEditBlock,
  DataRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  BoxIcon,
  EllipsisVerticalIcon,
  LinkIcon,
  MessageCircleIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Table2Icon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import {
  ItemListSkeleton,
  LoadErrorEmpty,
  NoAccessState,
} from "./structured-data-states";

/** An Entity in the list (08 EN-02). */
export type EntitySummary = {
  name: string;
  displayName: string;
  keyTable: { schema: string; table: string };
  /** In order. More than one is a composite key (08 EN-03). */
  keyColumns: string[];
  linkCount: number;
  /** The key table or a key column was deleted (08 EN-11). */
  broken?: boolean;
};

/** A column linked to the Entity's key (08 EN-04). */
export type EntityLink = {
  schema: string;
  table: string;
  column: string;
  source: "foreign-key" | "manual";
};

export type EntityDefinition = EntitySummary & {
  /** Rendered Markdown. */
  description?: ReactNode;
  labelColumn?: string;
  synonyms: string[];
  links: EntityLink[];
};

/**
 * A header action that edits a definition. While editing is blocked it is
 * disabled with the reason (08 화면의 Require review).
 */
export function DefinitionEditButton({
  label,
  icon,
  block,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  block?: DataEditBlock;
  onClick?: () => void;
}) {
  if (block !== undefined) {
    return (
      <DisabledHint hint={disabledEditHint(block)}>
        <Button variant="ghost" size="lg" disabled>
          {icon}
          {label}
        </Button>
      </DisabledHint>
    );
  }
  return (
    <Button variant="ghost" size="lg" onClick={onClick}>
      {icon}
      {label}
    </Button>
  );
}

function BrokenBadge() {
  return <Badge variant="amber">Broken</Badge>;
}

function keyText(entity: EntitySummary) {
  return `${entity.keyTable.schema}.${entity.keyTable.table} · ${entity.keyColumns.join(", ")}`;
}

export type EntitiesScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "no-access" }
  | { state: "ready"; entities: EntitySummary[] };

export type EntitiesScreenProps = {
  /** Replaces TabHeader, for an app that adds its own header actions. */
  headerComponent?: typeof TabHeader;
  layout?: TabHeaderLayout;
  size?: ThreadSize;
  databaseName: string;
  content: EntitiesScreenContent;
  /** Why New entity can't run, if it can't. */
  editBlock?: DataEditBlock;
  /** Hides New entity, for an app that only reads definitions. */
  readOnly?: boolean;
  onNewEntity?: () => void;
  onOpenEntity?: (name: string) => void;
  className?: string;
};

/** The Entities tab (08 Entity와 Metric 화면). */
export function EntitiesScreen({
  headerComponent: Header = TabHeader,
  layout = "wide",
  size = "standard",
  databaseName,
  content,
  editBlock,
  readOnly = false,
  onNewEntity,
  onOpenEntity,
  className,
}: EntitiesScreenProps) {
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }
  const empty = content.state === "ready" && content.entities.length === 0;
  return (
    <div
      data-slot="entities-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      <Header
        layout={layout}
        path={[databaseName]}
        current={{ label: "Entities", icon: <BoxIcon /> }}
        actions={
          !readOnly && (
            <DefinitionEditButton
              label="New entity"
              icon={<PlusIcon />}
              block={editBlock}
              onClick={onNewEntity}
            />
          )
        }
      />
      {content.state === "error" && (
        <LoadErrorEmpty
          message="Couldn't load entities."
          onRetry={content.onRetry}
        />
      )}
      {empty && (
        <Empty className="min-h-0 flex-1">
          <EmptyHeader>
            <EmptyTitle>No entities yet</EmptyTitle>
            <EmptyDescription>
              Name the keys your team talks about, like a customer or an order.
            </EmptyDescription>
          </EmptyHeader>
          {!readOnly && editBlock === undefined && (
            <EmptyContent>
              <Button size="sm" onClick={onNewEntity}>
                <PlusIcon data-icon="inline-start" />
                New entity
              </Button>
            </EmptyContent>
          )}
        </Empty>
      )}
      {!empty && content.state !== "error" && (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto py-6",
            threadPaddingX[size],
          )}
        >
          {content.state === "loading" && <ItemListSkeleton />}
          {content.state === "ready" && (
            <ItemGroup className="gap-2">
              {content.entities.map((entity) => (
                <Item
                  key={entity.name}
                  variant="outline"
                  size="sm"
                  render={<button type="button" />}
                  className="flex-nowrap text-left hover:bg-muted"
                  onClick={() => onOpenEntity?.(entity.name)}
                >
                  <ItemMedia variant="icon">
                    <BoxIcon className="text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {entity.displayName}
                      {entity.broken && <BrokenBadge />}
                    </ItemTitle>
                    <ItemDescription className="line-clamp-1">
                      {keyText(entity)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions className="text-sm text-muted-foreground">
                    {pluralize(entity.linkCount, "link", "links")}
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
        </div>
      )}
    </div>
  );
}

export type EntityDefinitionScreenProps = {
  /** Replaces TabHeader, for an app that adds its own header actions. */
  headerComponent?: typeof TabHeader;
  layout?: TabHeaderLayout;
  size?: ThreadSize;
  databaseName: string;
  entity: EntityDefinition;
  editBlock?: DataEditBlock;
  /** Hides Edit, Delete entity…, Link a column…, and manual link removal. */
  readOnly?: boolean;
  /** Edit, shown only with this handler. */
  onEdit?: () => void;
  onDelete?: () => void;
  onLinkColumn?: () => void;
  onRemoveLink?: (link: EntityLink) => void;
  onOpenTable?: (schema: string, table: string) => void;
  /** Open by key…, shown only with onOpenByKey. */
  keySearch?: string;
  keySearchError?: string;
  onKeySearchChange?: (value: string) => void;
  onOpenByKey?: () => void;
  className?: string;
};

/** The Entity definition tab (08 Entity와 Metric 화면, EN-02~EN-04). */
export function EntityDefinitionScreen({
  headerComponent: Header = TabHeader,
  layout = "wide",
  size = "standard",
  databaseName,
  entity,
  editBlock,
  readOnly = false,
  onEdit,
  onDelete,
  onLinkColumn,
  onRemoveLink,
  onOpenTable,
  keySearch = "",
  keySearchError,
  onKeySearchChange,
  onOpenByKey,
  className,
}: EntityDefinitionScreenProps) {
  const editable = !readOnly && editBlock === undefined;
  const keySearchDescriptionId = useId();
  const compositeKey = entity.keyColumns.length > 1;
  return (
    <div
      data-slot="entity-definition-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      <Header
        layout={layout}
        path={[databaseName, "Entities"]}
        current={{ label: entity.displayName, icon: <BoxIcon /> }}
        actions={
          !readOnly && (
            <>
              {onEdit && (
                <DefinitionEditButton
                  label="Edit"
                  icon={<PencilIcon />}
                  block={editBlock}
                  onClick={onEdit}
                />
              )}
              {onDelete && (
                <DefinitionEditButton
                  label="Delete entity…"
                  icon={<Trash2Icon />}
                  block={editBlock}
                  onClick={onDelete}
                />
              )}
            </>
          )
        }
      />
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto py-6",
          threadPaddingX[size],
        )}
      >
        <div className="@container/entity-definition flex max-w-3xl flex-col gap-6">
          {entity.broken && (
            <Alert>
              <TriangleAlertIcon />
              <AlertTitle>The key of this entity no longer exists.</AlertTitle>
            </Alert>
          )}
          {onOpenByKey && (
            <Field className="max-w-sm">
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label="Open by key"
                  aria-describedby={
                    compositeKey || keySearchError
                      ? keySearchDescriptionId
                      : undefined
                  }
                  aria-invalid={keySearchError ? true : undefined}
                  placeholder="Open by key…"
                  value={keySearch}
                  onChange={(event) => onKeySearchChange?.(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      onOpenByKey();
                    }
                  }}
                />
              </InputGroup>
              {keySearchError ? (
                <FieldError id={keySearchDescriptionId}>
                  {keySearchError}
                </FieldError>
              ) : compositeKey ? (
                <FieldDescription id={keySearchDescriptionId}>
                  Enter values in key column order, separated by commas. Use %2C
                  for a comma in a value and %25 for a percent sign.
                </FieldDescription>
              ) : null}
            </Field>
          )}
          {entity.description && (
            <div className="text-sm [&>*+*]:mt-3">{entity.description}</div>
          )}
          <dl className="grid grid-cols-4 gap-x-6 gap-y-3 text-sm [&>dd]:col-span-3 @max-xs/entity-definition:grid-cols-1 @max-xs/entity-definition:gap-y-1 @max-xs/entity-definition:[&>dd]:col-span-1 @max-xs/entity-definition:[&>dt:not(:first-child)]:mt-2">
            <dt className="text-muted-foreground">Key</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-2">
              <button
                type="button"
                className="flex min-w-0 max-w-full items-center gap-1.5 text-left font-medium underline-offset-4 outline-hidden hover:underline focus-visible:underline"
                onClick={() =>
                  onOpenTable?.(entity.keyTable.schema, entity.keyTable.table)
                }
              >
                <Table2Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 wrap-anywhere">
                  {entity.keyTable.schema}.{entity.keyTable.table}
                </span>
              </button>
              <span className="min-w-0 font-mono text-xs wrap-anywhere">
                ({entity.keyColumns.join(", ")})
              </span>
              {entity.broken && <BrokenBadge />}
            </dd>
            <dt className="text-muted-foreground">Label column</dt>
            <dd className="min-w-0 font-mono text-xs wrap-anywhere">
              {entity.labelColumn ?? (
                <span className="font-sans text-sm text-muted-foreground">
                  None
                </span>
              )}
            </dd>
            <dt className="text-muted-foreground">Synonyms</dt>
            <dd className="flex flex-wrap gap-1">
              {entity.synonyms.length === 0 && (
                <span className="text-muted-foreground">None</span>
              )}
              {entity.synonyms.map((synonym) => (
                <Badge key={synonym} variant="secondary">
                  {synonym}
                </Badge>
              ))}
            </dd>
          </dl>
          <Separator />
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium">
                Links{" "}
                <span className="font-normal text-muted-foreground">
                  {formatCount(entity.links.length)}
                </span>
              </h2>
              {editable && (
                <Button variant="outline" size="sm" onClick={onLinkColumn}>
                  <LinkIcon />
                  Link a column…
                </Button>
              )}
              {!readOnly && editBlock !== undefined && (
                <DisabledHint hint={disabledEditHint(editBlock)}>
                  <Button variant="outline" size="sm" disabled>
                    <LinkIcon />
                    Link a column…
                  </Button>
                </DisabledHint>
              )}
            </div>
            {entity.links.length > 0 && (
              <ul className="@container/entity-links flex flex-col divide-y rounded-lg border">
                {entity.links.map((link) => (
                  <li
                    key={`${link.schema}.${link.table}.${link.column}`}
                    className="flex min-h-10 items-center gap-x-2 gap-y-1 px-3 py-2 text-sm @max-xs/entity-links:flex-wrap"
                  >
                    <Table2Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">
                      {link.schema}.{link.table}.{link.column}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 @max-xs/entity-links:basis-full">
                      <Badge
                        variant={
                          link.source === "manual" ? "outline" : "secondary"
                        }
                      >
                        {link.source === "manual" ? "Manual" : "Foreign key"}
                      </Badge>
                      {link.source === "manual" && editable && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove link to ${link.table}.${link.column}`}
                          onClick={() => onRemoveLink?.(link)}
                        >
                          <XIcon />
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Rows of one linked table in the Entity detail (08 EN-05). */
export type EntityLinkedRows = {
  schema: string;
  table: string;
  rowCount: number;
  columns: DataColumn[];
  /** Up to 20 rows. */
  rows: DataRow[];
};

export type EntityDetailContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "no-access" }
  /** The original has no key row with this value. */
  | { state: "not-found" }
  /** The key table or column was deleted (08 EN-11). */
  | { state: "broken" }
  | {
      state: "ready";
      /** Columns and values of the key row. */
      fields: { column: string; value: ReactNode }[];
      linked: EntityLinkedRows[];
      /** ThreadRow items pinned to the key row (08 DC-09). */
      threads?: ReactNode;
    };

export type EntityDetailScreenProps = {
  headerComponent?: typeof TabHeader;
  layout?: TabHeaderLayout;
  size?: ThreadSize;
  databaseName: string;
  entityName: string;
  /** The label value, or the key value without a label column. */
  label: string;
  /** Top-level threads on the key row. */
  commentCount: number;
  content: EntityDetailContent;
  onOpenComments?: () => void;
  onMenuAction?: (action: "open-row" | "copy-link") => void;
  onShowAll?: (schema: string, table: string) => void;
  onComment?: () => void;
  onOpenEntities?: () => void;
  className?: string;
};

/** The Entity detail tab for one key value (08 EN-05). */
export function EntityDetailScreen({
  headerComponent: Header = TabHeader,
  layout = "wide",
  size = "standard",
  databaseName,
  entityName,
  label,
  commentCount,
  content,
  onOpenComments,
  onMenuAction,
  onShowAll,
  onComment,
  onOpenEntities,
  className,
}: EntityDetailScreenProps) {
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }
  return (
    <div
      data-slot="entity-detail-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      <Header
        layout={layout}
        path={[databaseName, entityName]}
        current={{ label, icon: <BoxIcon /> }}
        actions={
          <>
            <Button
              variant="ghost"
              size="lg"
              aria-label="Comments"
              disabled={!onOpenComments}
              onClick={onOpenComments}
            >
              <MessageCircleIcon />
              {commentCount}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon-lg" aria-label="More" />
                }
              >
                <EllipsisVerticalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem
                  disabled={content.state !== "ready"}
                  onClick={() => onMenuAction?.("open-row")}
                >
                  <Table2Icon aria-hidden />
                  Open row in table
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={content.state !== "ready"}
                  onClick={() => onMenuAction?.("copy-link")}
                >
                  <LinkIcon aria-hidden />
                  Copy link
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {content.state === "error" && (
        <LoadErrorEmpty
          message="Couldn't load entities."
          onRetry={content.onRetry}
        />
      )}
      {content.state === "not-found" && (
        <Empty className="min-h-0 flex-1">
          <EmptyHeader>
            <EmptyTitle>No {entityName} with this key</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onOpenEntities}>
              <BoxIcon data-icon="inline-start" />
              Open entities
            </Button>
          </EmptyContent>
        </Empty>
      )}
      {content.state === "broken" && (
        <Empty className="min-h-0 flex-1">
          <EmptyHeader>
            <EmptyTitle>The key of this entity no longer exists.</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onOpenEntities}>
              <BoxIcon data-icon="inline-start" />
              Open entities
            </Button>
          </EmptyContent>
        </Empty>
      )}
      {content.state === "loading" && (
        <div className={cn("py-6", threadPaddingX[size])}>
          <ItemListSkeleton />
        </div>
      )}
      {content.state === "ready" && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div
            className={cn(
              "@container/entity-row flex flex-col gap-8 py-6",
              threadPaddingX[size],
            )}
          >
            <dl className="flex max-w-3xl flex-col gap-2 text-sm">
              {content.fields.map((field) => (
                <div
                  key={field.column}
                  className="flex items-baseline gap-6 @max-xs/entity-row:flex-col @max-xs/entity-row:gap-1"
                >
                  <dt className="w-40 max-w-full shrink-0 wrap-anywhere font-mono text-xs/5 text-muted-foreground">
                    {field.column}
                  </dt>
                  <dd className="min-w-0 max-w-full flex-1 wrap-anywhere">
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
            {content.linked.map((linked) => (
              <section
                key={`${linked.schema}.${linked.table}`}
                className="flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
                    <Table2Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 wrap-anywhere">
                      {linked.schema}.{linked.table}
                    </span>
                    <span className="shrink-0 font-normal text-muted-foreground">
                      {formatCount(linked.rowCount)}
                    </span>
                  </h2>
                  {onShowAll && linked.rowCount > linked.rows.length && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onShowAll?.(linked.schema, linked.table)}
                    >
                      Show all
                    </Button>
                  )}
                </div>
                <div className="flex max-h-80 min-h-0 flex-col overflow-hidden rounded-lg border">
                  <DataGrid
                    columns={linked.columns}
                    rows={linked.rows}
                    selection="hidden"
                    editState="blocked"
                    showRowThreads={false}
                  />
                </div>
              </section>
            ))}
          </div>
          <section className="flex flex-col border-t">
            <div
              className={cn(
                "flex items-center justify-between gap-2 pt-4",
                threadPaddingX[size],
              )}
            >
              <h2 className="text-sm font-medium">
                Threads{" "}
                <span className="font-normal text-muted-foreground">
                  {formatCount(commentCount)}
                </span>
              </h2>
              <Button
                variant="outline"
                size="sm"
                disabled={!onComment}
                onClick={onComment}
              >
                <MessageCircleIcon />
                Comment on this {entityName}
              </Button>
            </div>
            {content.threads && <ThreadList>{content.threads}</ThreadList>}
          </section>
        </div>
      )}
    </div>
  );
}
