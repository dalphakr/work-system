import { Button } from "@work-system/ui/components/ui/button";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@work-system/ui/components/ui/chart";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Label } from "@work-system/ui/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { chartColor } from "@work-system/ui/lib/chart-color";
import { cn } from "@work-system/ui/lib/utils";
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  CodeXmlIcon,
  EllipsisIcon,
  RotateCwIcon,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  useId,
} from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  type BarShapeProps,
  CartesianGrid,
  Line,
  LineChart,
  Rectangle,
  XAxis,
  YAxis,
} from "recharts";
import { DataGrid } from "./data-grid";
import { QueryBlockAlert } from "./query-block";
import type { DataColumn, DataRow } from "./structured-data-types";

export type EvidenceComponentAction = "refresh" | "view-query";

const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact" });

/**
 * loading: Skeleton. error: an Alert in the block's place (08 EV-10).
 * empty: the query returned no rows.
 * ready with rerunning: an input changed and the query runs again. The last result dims (08 EV-13).
 */
export type EvidenceComponentState =
  | { state: "loading" }
  | { state: "error"; title: string; description?: string }
  | { state: "empty" }
  | { state: "ready"; rerunning?: boolean };

type FrameProps = {
  status: EvidenceComponentState;
  /** The empty text: No results for tables, No data to display for charts. */
  emptyText: string;
  /** Height of the Skeleton and the empty box. */
  placeholderClassName: string;
  onMenuAction?: (action: EvidenceComponentAction) => void;
  children: ReactNode;
};

/** Loading, error, and empty states, and the more menu that shows on hover (08 쿼리 블록과 컴포넌트). */
function EvidenceFrame({
  status,
  emptyText,
  placeholderClassName,
  onMenuAction,
  children,
}: FrameProps) {
  if (status.state === "loading") {
    return (
      <Skeleton
        data-slot="evidence-component"
        className={cn("w-full rounded-lg", placeholderClassName)}
      />
    );
  }
  if (status.state === "error") {
    return (
      <QueryBlockAlert title={status.title} description={status.description} />
    );
  }
  return (
    <div
      data-slot="evidence-component"
      className={cn(
        "group/evidence relative",
        status.state === "ready" && status.rerunning && "opacity-50",
      )}
    >
      {status.state === "empty" ? (
        <div
          className={cn(
            "flex items-center justify-center rounded-lg border text-sm text-muted-foreground",
            placeholderClassName,
          )}
        >
          {emptyText}
        </div>
      ) : (
        children
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Component actions"
              className="absolute top-1 right-1 bg-background opacity-0 group-hover/evidence:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
            />
          }
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onClick={() => onMenuAction?.("refresh")}>
            <RotateCwIcon aria-hidden />
            Refresh
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onMenuAction?.("view-query")}>
            <CodeXmlIcon aria-hidden />
            View query
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export type EvidenceDataTableProps = {
  status: EvidenceComponentState;
  columns: DataColumn[];
  rows: DataRow[];
  onMenuAction?: (action: EvidenceComponentAction) => void;
};

/** `<DataTable>`: the same table as the SQL editor's results. */
export function EvidenceDataTable({
  status,
  columns,
  rows,
  onMenuAction,
}: EvidenceDataTableProps) {
  return (
    <EvidenceFrame
      status={status}
      emptyText="No results"
      placeholderClassName="h-40"
      onMenuAction={onMenuAction}
    >
      <div className="isolate flex max-h-80 min-h-0 flex-col overflow-hidden rounded-lg border">
        <DataGrid
          columns={columns}
          rows={rows}
          selection="hidden"
          editState="blocked"
          showRowThreads={false}
        />
      </div>
    </EvidenceFrame>
  );
}

export type EvidenceBigValueProps = {
  status: EvidenceComponentState;
  title: string;
  /** Formatted, such as `$128,400`. */
  value: string;
  /** The comparison under the value, such as `+12.4%` vs last month. */
  comparison?: { value: string; label: string; direction: "up" | "down" };
  onMenuAction?: (action: EvidenceComponentAction) => void;
};

/** `<BigValue>`: a title, a large number, and an optional comparison. */
export function EvidenceBigValue({
  status,
  title,
  value,
  comparison,
  onMenuAction,
}: EvidenceBigValueProps) {
  const Arrow =
    comparison?.direction === "down" ? ArrowDownRightIcon : ArrowUpRightIcon;
  return (
    <EvidenceFrame
      status={status}
      emptyText="No data to display"
      placeholderClassName="h-24"
      onMenuAction={onMenuAction}
    >
      <div className="flex min-w-40 flex-col gap-1 rounded-lg border px-4 py-3">
        <span className="text-sm text-muted-foreground">{title}</span>
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {comparison && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <span
              className={cn(
                "flex items-center gap-0.5 font-medium",
                comparison.direction === "up"
                  ? "text-success-foreground"
                  : "text-destructive",
              )}
            >
              <Arrow className="size-3" />
              {comparison.value}
            </span>
            {comparison.label}
          </span>
        )}
      </div>
    </EvidenceFrame>
  );
}

/** `<Value>`: one formatted value inside a sentence. */
export function EvidenceValue({
  value,
  loading = false,
}: {
  value: string;
  loading?: boolean;
}) {
  if (loading) {
    return <Skeleton className="inline-block h-4 w-12 align-middle" />;
  }
  return <span className="font-semibold tabular-nums">{value}</span>;
}

export type EvidenceChartProps = {
  status: EvidenceComponentState;
  type: "line" | "bar" | "area";
  title?: string;
  /** Rows of the query result. */
  data: Record<string, string | number>[];
  /** The column on the x axis. */
  x: string;
  /** Columns drawn as series, with their labels. Colors follow the chart tokens. */
  series: { key: string; label: string }[];
  onMenuAction?: (action: EvidenceComponentAction) => void;
};

/** `<LineChart>`, `<BarChart>`, and `<AreaChart>` in the default Evidence look, colored by the chart tokens. */
export function EvidenceChart({
  status,
  onMenuAction,
  ...plot
}: EvidenceChartProps) {
  return (
    <EvidenceFrame
      status={status}
      emptyText="No data to display"
      placeholderClassName="h-64"
      onMenuAction={onMenuAction}
    >
      <EvidenceChartPlot {...plot} />
    </EvidenceFrame>
  );
}

/** Use the same plot in surfaces that supply their own contextual actions. */
export function EvidenceChartPlot({
  type,
  title,
  data,
  x,
  series,
  barLayout,
  barPresentation,
}: Omit<EvidenceChartProps, "status" | "onMenuAction"> & {
  barLayout?: Pick<
    ComponentProps<typeof BarChart>,
    "barCategoryGap" | "maxBarSize" | "margin"
  >;
  /** A reader with its own accessible selection and readout can supply the axes and wrap each mark. */
  barPresentation?: {
    xAxis: Pick<
      ComponentProps<typeof XAxis>,
      "interval" | "tick" | "height" | "tickSize"
    >;
    yAxis: Pick<
      ComponentProps<typeof YAxis>,
      "ticks" | "domain" | "tickMargin" | "tickSize" | "interval"
    >;
    renderBar: (index: number, mark: ReactElement) => ReactElement;
  };
}) {
  const config: ChartConfig = Object.fromEntries(
    series.map((item, index) => [
      item.key,
      { label: item.label, color: `var(--chart-${(index % 5) + 1})` },
    ]),
  );
  const presentation = type === "bar" ? barPresentation : undefined;
  const axes = [
    <CartesianGrid key="grid" vertical={false} />,
    <XAxis
      key="x"
      dataKey={x}
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      {...presentation?.xAxis}
    />,
    <YAxis
      key="y"
      tickLine={false}
      axisLine={false}
      width={40}
      tickFormatter={(value: number) => compactNumber.format(value)}
      {...presentation?.yAxis}
    />,
    !presentation && (
      <ChartTooltip key="tooltip" content={<ChartTooltipContent />} />
    ),
  ];
  let chart: ReactNode;
  if (type === "line") {
    chart = (
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {axes}
        {series.map((item) => (
          <Line
            key={item.key}
            dataKey={item.key}
            type="monotone"
            stroke={chartColor(item.key)}
            strokeWidth={2}
            dot={false}
          />
        ))}
      </LineChart>
    );
  } else if (type === "bar") {
    chart = (
      <BarChart
        data={data}
        margin={{ left: 0, right: 8, top: 8 }}
        {...barLayout}
        {...(presentation && { accessibilityLayer: false })}
      >
        {axes}
        {series.map((item) => (
          <Bar
            key={item.key}
            dataKey={item.key}
            fill={chartColor(item.key)}
            radius={4}
            {...(presentation && {
              isAnimationActive: false,
              shape: ({
                originalDataIndex,
                x,
                y,
                width,
                height,
              }: BarShapeProps) =>
                presentation.renderBar(
                  originalDataIndex,
                  <Rectangle
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    fill={chartColor(item.key)}
                    radius={[4, 4, 0, 0]}
                  />,
                ),
            })}
          />
        ))}
      </BarChart>
    );
  } else {
    chart = (
      <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        {axes}
        {series.map((item) => (
          <Area
            key={item.key}
            dataKey={item.key}
            type="monotone"
            stroke={chartColor(item.key)}
            fill={chartColor(item.key)}
            fillOpacity={0.2}
          />
        ))}
      </AreaChart>
    );
  }
  return (
    <figure className="flex flex-col gap-2">
      {title && (
        <figcaption className="text-sm font-medium">{title}</figcaption>
      )}
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        {chart}
      </ChartContainer>
    </figure>
  );
}

export type EvidenceDropdownProps = {
  /** The variable's title, such as Segment. */
  title: string;
  value: string;
  options: { value: string; label: string }[];
  onValueChange?: (value: string) => void;
};

/** `<Dropdown>`: an input whose value fills the queries that use it (08 EV-13). */
export function EvidenceDropdown({
  title,
  value,
  options,
  onValueChange,
}: EvidenceDropdownProps) {
  const id = useId();
  return (
    <div data-slot="evidence-input" className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{title}</Label>
      <Select
        items={options}
        value={value}
        onValueChange={(next) => {
          if (typeof next === "string") onValueChange?.(next);
        }}
      >
        <SelectTrigger id={id} size="sm" className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
