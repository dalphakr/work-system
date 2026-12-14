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
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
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
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { cn } from "@work-system/ui/lib/utils";
import { DataGrid } from "@work-system/ui/patterns/structured-data/data-grid";
import { EvidenceChart } from "@work-system/ui/patterns/structured-data/evidence-components";
import {
  SqlCodeInput,
  type SqlCodeInputProps,
} from "@work-system/ui/patterns/structured-data/sql-code-input";
import {
  DisabledHint,
  disabledEditHint,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataColumn,
  DataEditBlock,
  DataRow,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  ChartLineIcon,
  EllipsisVerticalIcon,
  LinkIcon,
  MessageCircleIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import { DefinitionEditButton } from "./entity-screens";
import {
  ItemListSkeleton,
  LoadErrorEmpty,
  NoAccessState,
} from "./structured-data-states";

export type MetricSummary = {
  name: string;
  label: string;
  description?: string;
};

export type MetricViewSummary = {
  name: string;
  /** A table or column of `base` was deleted (08 MT-08). */
  broken?: boolean;
  metrics: MetricSummary[];
};

export type MetricsScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | { state: "no-access" }
  | { state: "ready"; views: MetricViewSummary[] };

export type MetricsScreenProps = {
  headerComponent?: typeof TabHeader;
  layout?: TabHeaderLayout;
  size?: ThreadSize;
  databaseName: string;
  content: MetricsScreenContent;
  editBlock?: DataEditBlock;
  readOnly?: boolean;
  onNewMetricView?: () => void;
  onOpenMetricView?: (name: string) => void;
  className?: string;
};

/** The Metrics tab: Metric Views and their metrics (08 Entity와 Metric 화면). */
export function MetricsScreen({
  headerComponent: Header = TabHeader,
  layout = "wide",
  size = "standard",
  databaseName,
  content,
  editBlock,
  readOnly = false,
  onNewMetricView,
  onOpenMetricView,
  className,
}: MetricsScreenProps) {
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }
  const empty = content.state === "ready" && content.views.length === 0;
  return (
    <div
      data-slot="metrics-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      <Header
        layout={layout}
        path={[databaseName]}
        current={{ label: "Metrics", icon: <ChartLineIcon /> }}
        actions={
          !readOnly && (
            <DefinitionEditButton
              label="New metric view"
              icon={<PlusIcon />}
              block={editBlock}
              onClick={onNewMetricView}
            />
          )
        }
      />
      {content.state === "error" && (
        <LoadErrorEmpty
          message="Couldn't load metrics."
          onRetry={content.onRetry}
        />
      )}
      {empty && (
        <Empty className="min-h-0 flex-1">
          <EmptyHeader>
            <EmptyTitle>No metrics yet</EmptyTitle>
            <EmptyDescription>
              Define a metric once and use it in documents and agents.
            </EmptyDescription>
          </EmptyHeader>
          {!readOnly && editBlock === undefined && (
            <EmptyContent>
              <Button size="sm" onClick={onNewMetricView}>
                <PlusIcon data-icon="inline-start" />
                New metric view
              </Button>
            </EmptyContent>
          )}
        </Empty>
      )}
      {!empty && content.state !== "error" && (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto py-6",
            threadPaddingX[size],
          )}
        >
          {content.state === "loading" && <ItemListSkeleton />}
          {content.state === "ready" &&
            content.views.map((view) => (
              <section key={view.name} className="flex flex-col gap-2">
                <button
                  type="button"
                  className="flex items-center gap-2 self-start text-sm font-medium underline-offset-4 outline-hidden hover:underline focus-visible:underline"
                  onClick={() => onOpenMetricView?.(view.name)}
                >
                  <ChartLineIcon className="size-4 text-muted-foreground" />
                  {view.name}
                  {view.broken && <Badge variant="amber">Broken</Badge>}
                </button>
                <ul className="flex flex-col divide-y rounded-lg border">
                  {view.metrics.map((metric) => (
                    <li
                      key={metric.name}
                      className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm @max-md:gap-x-2"
                    >
                      <span
                        className="w-40 shrink-0 truncate font-mono text-xs @max-md:max-w-1/2 @max-md:w-auto"
                        title={metric.name}
                      >
                        {metric.name}
                      </span>
                      <span
                        className="w-48 shrink-0 truncate font-medium @max-md:w-0 @max-md:flex-1"
                        title={metric.label}
                      >
                        {metric.label}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate text-muted-foreground @max-md:basis-full"
                        title={metric.description}
                      >
                        {metric.description}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </div>
      )}
    </div>
  );
}

export type DateGrain = "day" | "week" | "month" | "quarter" | "year";

/** The form of a Metric View (08 MT-01, MT-03). */
export type MetricViewDraft = {
  base: { kind: "table"; table: string } | { kind: "sql"; sql: string };
  date: string;
  defaultGrain?: string;
  dimensions: { id: string; name: string; sql: string }[];
  metrics: {
    id: string;
    name: string;
    label: string;
    sql: string;
    fmt: string;
    filter: string;
    description: string;
  }[];
};

export type MetricViewEditorProps = {
  draft: MetricViewDraft;
  onChange?: (draft: MetricViewDraft) => void;
  /** Tables of the RDB, as `{schema}.{table}`. */
  tables: string[];
  /** Columns of the base, for the date column. */
  columns: string[];
  /**
   * Validation errors under their fields, by path such as `metrics.revenue.sql`
   * or `date`. Save is off while any exist (08 MT-03).
   */
  errors?: Record<string, string>;
  disabled?: boolean;
};

const grains: DateGrain[] = ["day", "week", "month", "quarter", "year"];

/** The Editor of a Metric View: base, date, dimensions, and metrics. */
export function MetricViewEditor({
  draft,
  onChange,
  tables,
  columns,
  errors = {},
  disabled = false,
}: MetricViewEditorProps) {
  const formId = useId();
  const set = (change: Partial<MetricViewDraft>) =>
    onChange?.({ ...draft, ...change });
  const tableItems = tables.map((table) => ({ value: table, label: table }));
  const columnItems = columns.map((column) => ({
    value: column,
    label: column,
  }));
  const grainItems = grains.map((grain) => ({ value: grain, label: grain }));
  const baseKinds = [
    { value: "table", label: "Table" },
    { value: "sql", label: "SQL" },
  ];
  const error = (path: string) =>
    errors[path] !== undefined && <FieldError>{errors[path]}</FieldError>;

  return (
    <fieldset disabled={disabled} className="flex flex-col gap-8">
      <FieldSet>
        <FieldLegend variant="label">Base data</FieldLegend>
        <FieldGroup className="gap-3">
          <Tabs
            value={draft.base.kind}
            onValueChange={(kind) => {
              if (kind === "table")
                set({ base: { kind, table: tables[0] ?? "" } });
              if (kind === "sql") set({ base: { kind, sql: "" } });
            }}
          >
            <TabsList size="sm">
              {baseKinds.map((kind) => (
                <TabsTrigger key={kind.value} value={kind.value}>
                  {kind.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          {draft.base.kind === "table" ? (
            <Select
              items={tableItems}
              value={draft.base.table}
              onValueChange={(table) => {
                if (typeof table === "string")
                  set({ base: { kind: "table", table } });
              }}
            >
              <SelectTrigger aria-label="Base table" className="w-72">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {tableItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : (
            <Textarea
              aria-label="Base SQL"
              value={draft.base.sql}
              className="font-mono text-xs md:text-xs"
              onChange={(event) =>
                set({ base: { kind: "sql", sql: event.target.value } })
              }
            />
          )}
          {error("base")}
        </FieldGroup>
      </FieldSet>
      <div className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor={`${formId}-date`}>Date column</FieldLabel>
          <Select
            items={columnItems}
            value={draft.date}
            onValueChange={(date) => {
              if (typeof date === "string") set({ date });
            }}
          >
            <SelectTrigger id={`${formId}-date`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {columnItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {error("date")}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${formId}-default-grain`}>
            Default date grain
          </FieldLabel>
          {disabled ? (
            <Input
              id={`${formId}-default-grain`}
              value={draft.defaultGrain ?? ""}
              readOnly
            />
          ) : (
            <Select
              items={grainItems}
              value={draft.defaultGrain}
              onValueChange={(value) => {
                const grain = grains.find((candidate) => candidate === value);
                if (grain !== undefined) set({ defaultGrain: grain });
              }}
            >
              <SelectTrigger id={`${formId}-default-grain`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {grainItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
          {error("default_date_grain")}
        </Field>
      </div>
      <FieldSet>
        <FieldLegend variant="label">Dimensions</FieldLegend>
        <div className="flex flex-col gap-2">
          {draft.dimensions.map((dimension) => (
            <div key={dimension.id} className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <Input
                  aria-label="Dimension name"
                  value={dimension.name}
                  className="w-48"
                  onChange={(event) =>
                    set({
                      dimensions: draft.dimensions.map((candidate) =>
                        candidate.id === dimension.id
                          ? { ...candidate, name: event.target.value }
                          : candidate,
                      ),
                    })
                  }
                />
                <Input
                  aria-label="Dimension SQL"
                  value={dimension.sql}
                  className="flex-1 font-mono text-xs md:text-xs"
                  onChange={(event) =>
                    set({
                      dimensions: draft.dimensions.map((candidate) =>
                        candidate.id === dimension.id
                          ? { ...candidate, sql: event.target.value }
                          : candidate,
                      ),
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${dimension.name}`}
                  onClick={() =>
                    set({
                      dimensions: draft.dimensions.filter(
                        (candidate) => candidate.id !== dimension.id,
                      ),
                    })
                  }
                >
                  <XIcon />
                </Button>
              </div>
              {error(`dimensions.${dimension.id}`)}
            </div>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() =>
              set({
                dimensions: [
                  ...draft.dimensions,
                  { id: `dimension-${Date.now()}`, name: "", sql: "" },
                ],
              })
            }
          >
            <PlusIcon />
            Add dimension
          </Button>
        </div>
      </FieldSet>
      <FieldSet>
        <FieldLegend variant="label">Metrics</FieldLegend>
        <div className="flex flex-col gap-3">
          {draft.metrics.map((metric) => {
            const update = (change: Partial<typeof metric>) =>
              set({
                metrics: draft.metrics.map((candidate) =>
                  candidate.id === metric.id
                    ? { ...candidate, ...change }
                    : candidate,
                ),
              });
            const path = `metrics.${metric.id}`;
            const fieldId = `${formId}-metric-${metric.id}`;
            return (
              <div
                key={metric.id}
                className="flex flex-col gap-3 rounded-lg border p-3"
              >
                <div className="grid grid-cols-2 gap-3">
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-name`}>Name</FieldLabel>
                    <Input
                      id={`${fieldId}-name`}
                      value={metric.name}
                      className="font-mono text-xs md:text-xs"
                      aria-invalid={errors[`${path}.name`] !== undefined}
                      onChange={(event) => update({ name: event.target.value })}
                    />
                    {error(`${path}.name`)}
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-label`}>Label</FieldLabel>
                    <Input
                      id={`${fieldId}-label`}
                      value={metric.label}
                      onChange={(event) =>
                        update({ label: event.target.value })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor={`${fieldId}-sql`}>SQL</FieldLabel>
                  <Input
                    id={`${fieldId}-sql`}
                    value={metric.sql}
                    className="font-mono text-xs md:text-xs"
                    aria-invalid={errors[`${path}.sql`] !== undefined}
                    onChange={(event) => update({ sql: event.target.value })}
                  />
                  {error(`${path}.sql`)}
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-format`}>
                      Format
                    </FieldLabel>
                    <Input
                      id={`${fieldId}-format`}
                      value={metric.fmt}
                      placeholder={disabled ? undefined : "usd"}
                      onChange={(event) => update({ fmt: event.target.value })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${fieldId}-filter`}>
                      Filter
                    </FieldLabel>
                    <Input
                      id={`${fieldId}-filter`}
                      value={metric.filter}
                      className="font-mono text-xs md:text-xs"
                      aria-invalid={errors[`${path}.filter`] !== undefined}
                      onChange={(event) =>
                        update({ filter: event.target.value })
                      }
                    />
                    {error(`${path}.filter`)}
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor={`${fieldId}-description`}>
                    Description
                  </FieldLabel>
                  <Input
                    id={`${fieldId}-description`}
                    value={metric.description}
                    onChange={(event) =>
                      update({ description: event.target.value })
                    }
                  />
                </Field>
              </div>
            );
          })}
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            onClick={() =>
              set({
                metrics: [
                  ...draft.metrics,
                  {
                    id: `metric-${Date.now()}`,
                    name: "",
                    label: "",
                    sql: "",
                    fmt: "",
                    filter: "",
                    description: "",
                  },
                ],
              })
            }
          >
            <PlusIcon />
            Add metric
          </Button>
        </div>
      </FieldSet>
    </fieldset>
  );
}

export type MetricPreviewProps = {
  metrics: { name: string; label: string }[];
  metric: string;
  onMetricChange?: (metric: string) => void;
  previewStatus?: "waiting" | "loading" | "updating" | "ready";
  /** The metric by the default date grain. */
  series: { date: string; value: number }[];
  dimensions: string[];
  dimension: string;
  onDimensionChange?: (dimension: string) => void;
  /** The metric split by the dimension. */
  columns: DataColumn[];
  rows: DataRow[];
};

/** The preview beside the Editor, 400 wide (08 MT-03). */
export function MetricPreview({
  metrics,
  metric,
  onMetricChange,
  series,
  previewStatus = "ready",
  dimensions,
  dimension,
  onDimensionChange,
  columns,
  rows,
}: MetricPreviewProps) {
  const metricItems = metrics.map((item) => ({
    value: item.name,
    label: item.label || item.name,
  }));
  const dimensionItems = dimensions.map((item) => ({
    value: item,
    label: item,
  }));
  const label =
    metricItems.find((item) => item.value === metric)?.label ?? metric;
  return (
    <aside
      data-slot="metric-preview"
      className="flex w-full shrink-0 flex-col gap-4 border-t p-4 @min-[800px]:w-100 @min-[800px]:overflow-y-auto @min-[800px]:border-t-0 @min-[800px]:border-l"
    >
      <Select
        items={metricItems}
        value={metric}
        onValueChange={(next) => {
          if (typeof next === "string") onMetricChange?.(next);
        }}
      >
        <SelectTrigger aria-label="Metric" size="sm" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {metricItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {previewStatus === "loading" ||
      (previewStatus === "updating" && series.length === 0) ? (
        <Skeleton aria-label="Loading metric preview" className="h-40 w-full" />
      ) : previewStatus === "waiting" ? null : (
        <div
          className={previewStatus === "updating" ? "opacity-50" : undefined}
        >
          <EvidenceChart
            status={{
              state:
                series.length === 0 && previewStatus === "ready"
                  ? "empty"
                  : "ready",
            }}
            type="line"
            data={series}
            x="date"
            series={[{ key: "value", label }]}
          />
        </div>
      )}
      <Separator />
      <Select
        items={dimensionItems}
        value={dimension}
        onValueChange={(next) => {
          if (typeof next === "string") onDimensionChange?.(next);
        }}
      >
        <SelectTrigger aria-label="Dimension" size="sm" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {dimensionItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {previewStatus === "loading" ||
      (previewStatus === "updating" && rows.length === 0) ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        previewStatus !== "waiting" &&
        columns.length > 0 && (
          <div
            className={cn(
              "flex max-h-72 min-h-0 flex-col overflow-hidden rounded-lg border",
              previewStatus === "updating" && "opacity-50",
            )}
          >
            <DataGrid
              columns={columns}
              rows={rows}
              selection="hidden"
              editState="blocked"
              showRowThreads={false}
              empty={
                previewStatus === "ready" ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    No data to display
                  </p>
                ) : undefined
              }
            />
          </div>
        )
      )}
    </aside>
  );
}

export type MetricViewTab = "editor" | "yaml";

export type MetricViewScreenProps = {
  headerComponent?: typeof TabHeader;
  layout?: TabHeaderLayout;
  databaseName: string;
  name: string;
  commentCount?: number;
  broken?: boolean;
  tab: MetricViewTab;
  onTabChange?: (tab: MetricViewTab) => void;
  /** MetricViewEditor and MetricPreview. */
  editor: ReactNode;
  preview: ReactNode;
  yaml: SqlCodeInputProps;
  yamlError?: string;
  creating?: boolean;
  /** The definition has edits to save or discard. */
  dirty?: boolean;
  /** Validation errors keep Save off (08 MT-03). */
  hasErrors?: boolean;
  /** Save is off with the reason while editing is blocked (08 화면의 Require review). */
  editBlock?: DataEditBlock;
  onSave?: () => void;
  onDiscard?: () => void;
  onOpenComments?: () => void;
  onCopyLink?: () => void;
  className?: string;
};

/** The Metric View tab: Editor and YAML (08 Entity와 Metric 화면, MT-03). */
export function MetricViewScreen({
  headerComponent: Header = TabHeader,
  layout = "wide",
  databaseName,
  name,
  commentCount,
  broken = false,
  tab,
  onTabChange,
  editor,
  preview,
  yaml,
  yamlError,
  creating = false,
  dirty = false,
  hasErrors = false,
  editBlock,
  onSave,
  onDiscard,
  onOpenComments,
  onCopyLink,
  className,
}: MetricViewScreenProps) {
  const save = (
    <Button disabled={editBlock !== undefined || hasErrors} onClick={onSave}>
      Save
    </Button>
  );
  return (
    <div
      data-slot="metric-view-screen"
      className={cn("@container flex size-full min-h-0 flex-col", className)}
    >
      <Header
        layout={layout}
        path={[databaseName, "Metrics"]}
        current={{ label: name, icon: <ChartLineIcon /> }}
        actions={
          <>
            {broken && <Badge variant="amber">Broken</Badge>}
            {dirty && (
              <>
                <Button variant="ghost" onClick={onDiscard}>
                  Discard
                </Button>
                {editBlock !== undefined ? (
                  <DisabledHint hint={disabledEditHint(editBlock)}>
                    {save}
                  </DisabledHint>
                ) : (
                  save
                )}
              </>
            )}
            {!creating && (
              <Button
                variant="ghost"
                size="lg"
                aria-label="Comments"
                onClick={onOpenComments}
              >
                <MessageCircleIcon />
                {commentCount}
              </Button>
            )}
            {!creating && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="ghost" size="icon-lg" aria-label="More" />
                  }
                >
                  <EllipsisVerticalIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem onClick={onCopyLink}>
                    <LinkIcon aria-hidden />
                    Copy link
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />
      <div className="flex shrink-0 px-4 pt-2">
        <Tabs
          value={tab}
          onValueChange={(next) => {
            if (next === "editor" || next === "yaml") onTabChange?.(next);
          }}
        >
          <TabsList variant="line">
            <TabsTrigger value="editor">Editor</TabsTrigger>
            <TabsTrigger value="yaml">YAML</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <Separator />
      {tab === "editor" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @min-[800px]:flex-row @min-[800px]:overflow-hidden">
          <div className="min-w-0 shrink-0 px-6 py-6 @min-[800px]:flex-1 @min-[800px]:overflow-y-auto">
            <div className="max-w-2xl">{editor}</div>
          </div>
          {preview}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {yamlError && (
            <FieldError className="shrink-0 whitespace-pre-line px-4 py-2">
              {yamlError}
            </FieldError>
          )}
          <SqlCodeInput {...yaml} language="yaml" />
        </div>
      )}
    </div>
  );
}
