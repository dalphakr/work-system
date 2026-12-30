import { useQuery } from "@tanstack/react-query";
import { getMetricView, queryMetric } from "@work-system/protocol/metrics";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  ChartNoAxesCombinedIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  RotateCwIcon,
  WifiOffIcon,
} from "lucide-react";
import { useMemo } from "react";
import { RequestError, unavailable } from "../api";
import { useAppleContext } from "../ios";
import { randomId } from "../native";
import type { Route } from "../navigation";
import { useLargeReaderText } from "../reader-text";
import { Empty, Page } from "../ui";
import { useApp, useRead, useScreenState } from "../workspace";
import { useCloseOnAccessLoss } from "./access";
import { displayCell } from "./read";
import {
  DataFailure,
  DataState,
  type MenuItem,
  MenuRows,
  ReaderBar,
  useDataDiscussion,
  useLookupFailure,
} from "./reader";
import { Properties } from "./table";
import { groupDigits, type Period, periodBounds, periods } from "./values";

function requestId() {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomId().slice(15)}`;
}

function metricOverflow(strip: HTMLDivElement | null) {
  if (!strip) return;
  const update = () => {
    strip.toggleAttribute(
      "data-more",
      strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
    );
  };
  const size = new ResizeObserver(update);
  size.observe(strip);
  for (const chip of strip.children) size.observe(chip);
  strip.addEventListener("scroll", update, { passive: true });
  update();
  return () => {
    size.disconnect();
    strip.removeEventListener("scroll", update);
  };
}

function Choice({
  name,
  label,
  active,
  groups,
}: {
  name: string;
  label: string;
  active?: boolean;
  groups: MenuItem[][];
}) {
  const ui = useApp();
  const menu = useAppleContext(name, groups);
  return (
    <button
      type="button"
      className="dr-chip"
      data-active={active || undefined}
      aria-label={`${name}, ${label}`}
      data-apple-trigger={menu.token}
      onClick={(e) =>
        menu.token
          ? menu.present(e.currentTarget)
          : ui.show(name, <MenuRows groups={groups} />)
      }
    >
      <small>{name}</small>
      <span>{label}</span>
      <ChevronDownIcon size={16} aria-hidden />
    </button>
  );
}

function Loading() {
  return (
    <div role="status" aria-label="Loading results">
      <div className="dr-kv-head" aria-hidden>
        <i className="dr-skelbar" style={{ width: 52 }} />
        <i className="dr-skelbar" style={{ width: 64 }} />
      </div>
      {[62, 48, 70, 40, 56, 30].map((w) => (
        <div key={w} className="dr-kv" aria-hidden>
          <i className="dr-skelbar" style={{ width: `${w}%` }} />
          <i className="dr-skelbar" style={{ width: 72 }} />
          <i className="dr-bar" />
        </div>
      ))}
    </div>
  );
}
function formatValue(raw: string | null | undefined) {
  return groupDigits(displayCell(raw));
}
export function MetricPage({
  route,
}: {
  route: Extract<Route, { kind: "metric" }>;
}) {
  const ui = useApp(),
    rdb = route.rdbId;
  const [chosen, pick] = useScreenState("metric", "");
  const [dimension, group] = useScreenState("dimension", "");
  const [selection, select] = useScreenState<Period>("period", "All time");
  const [expanded, toggle] = useScreenState("definition", false);
  const source = { rdb, branch: route.branch ?? "original", local_changes: [] };
  const db = useRead(rdbCommands.get, { rdbId: rdb }, true, "data");
  const data = useRead(
    getMetricView,
    { ...source, name: route.name },
    true,
    "data",
  );
  const definition = data.isSuccess ? data.data.definition : undefined;
  const metric =
    definition?.metrics.find((m) => m.name === chosen) ??
    definition?.metrics[0];
  const canFilter = !!(metric?.date || definition?.date);
  const period = canFilter ? selection : "All time";
  const range = periodBounds(period, new Date());
  const dim = definition?.dimensions.some((d) => d.name === dimension)
    ? dimension
    : "";
  const valid =
    data.isSuccess &&
    !!metric &&
    data.data.validation === "valid" &&
    !unavailable(db.error);
  const query = useQuery({
    queryKey: [
      "data",
      queryMetric.name,
      source,
      route.name,
      metric?.name,
      dim,
      range,
    ],
    enabled: valid,
    queryFn: ({ signal }) =>
      ui.api.call(
        queryMetric,
        {
          ...source,
          query_id: requestId(),
          metrics: [metric?.name ?? ""],
          dimensions: dim ? [dim] : [],
          period: range,
          limit: 1000,
        },
        signal,
      ),
  });
  const accessError = [data.error, db.error, query.error].find(unavailable);
  useCloseOnAccessLoss(data.isError || query.isError || !!accessError);
  const { discussion, refreshDiscussion } = useDataDiscussion({
    rdb,
    metric_view: route.name,
  });
  const label = metric?.label || metric?.name || "";
  const values =
    query.isSuccess && valid && !accessError ? query.data : undefined;
  const results = useMemo(() => {
    const rows = values?.rows ?? [];
    const entries = rows.map((row, index) => {
      const raw = row.at(-1);
      const n = raw === null ? NaN : Number(raw);
      return { row, index, amount: Number.isFinite(n) ? n : null };
    });
    const max = Math.max(0, ...entries.map((e) => e.amount ?? 0));
    entries.sort((a, b) =>
      a.amount === null
        ? b.amount === null
          ? 0
          : 1
        : b.amount === null
          ? -1
          : b.amount - a.amount,
    );
    return { entries, max };
  }, [values]);
  const count = results.entries.length;
  const compact = useLargeReaderText(valid, true);
  const offline =
    query.isError &&
    (!(query.error instanceof RequestError) || query.error.status === 0);
  const failure = useLookupFailure("Metric view", data, db, query);
  if (failure) return failure;
  const retry = () => void query.refetch();
  return (
    <Page
      className={compact ? "dr-metric dr-metric-compact" : "dr-metric"}
      header={
        <ReaderBar
          title={route.name}
          context={[
            "Metric view",
            db.isSuccess && !accessError ? db.data.display_name : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
          discussion={accessError ? undefined : discussion}
        />
      }
    >
      {accessError || data.isError ? (
        <DataFailure
          center
          noun="this metric view"
          error={accessError ?? data.error}
          retry={() => {
            refreshDiscussion();
            if (db.isError) void db.refetch();
            void data.refetch();
            if (query.isError && valid) void query.refetch();
          }}
        />
      ) : !data.isSuccess ? (
        <Loading />
      ) : (
        <>
          {data.data.validation === "invalid" ? (
            <>
              <DataState
                icon={CircleAlertIcon}
                alert
                title="This metric view has errors"
                text="Fix the definition on desktop to see results."
              />
              {data.data.errors.map((message, index) => (
                <div key={index} className="dr-diagnostic">
                  <CircleAlertIcon size={20} strokeWidth={1.75} aria-hidden />
                  <span>{message}</span>
                </div>
              ))}
            </>
          ) : !valid || !definition || !metric ? (
            <Empty>
              {data.data.errors.join(" ") ||
                "No metrics are available in this view."}
            </Empty>
          ) : (
            <>
              <div
                ref={compact ? undefined : metricOverflow}
                key={canFilter ? "dated" : "undated"}
                className="dr-chips"
                role="toolbar"
                aria-label="Results"
              >
                <Choice
                  name="Metric"
                  label={label}
                  groups={[
                    definition.metrics.map((m) => ({
                      title: m.label || m.name,
                      selected: m.name === metric.name,
                      run: () => pick(m.name),
                    })),
                  ]}
                />
                {canFilter && (
                  <Choice
                    name="Period"
                    label={period}
                    active={period !== "All time"}
                    groups={[
                      periods.map((p) => ({
                        title: p,
                        selected: period === p,
                        run: () => select(p),
                      })),
                    ]}
                  />
                )}
                <Choice
                  name="Group by"
                  label={dim || "Total"}
                  groups={[
                    [{ title: "Total", selected: !dim, run: () => group("") }],
                    definition.dimensions.map((d) => ({
                      title: d.name,
                      selected: d.name === dim,
                      run: () => group(d.name),
                    })),
                  ]}
                />
              </div>
              {metric.description && (
                <p className="dr-description">{metric.description}</p>
              )}
              {compact && offline ? (
                <DataState
                  alert
                  icon={WifiOffIcon}
                  title="Load failed"
                  text="Can't reach the server."
                  action={
                    <button className="dr-button" type="button" onClick={retry}>
                      <RotateCwIcon size={16} aria-hidden />
                      Try again
                    </button>
                  }
                />
              ) : query.isError ? (
                <DataFailure
                  noun="these results"
                  error={query.error}
                  retry={retry}
                />
              ) : !values ? (
                <Loading />
              ) : !count && period !== "All time" ? (
                <DataState
                  icon={ChartNoAxesCombinedIcon}
                  title={
                    compact
                      ? "No results"
                      : `No results in the ${period.toLowerCase()}`
                  }
                  text={
                    compact
                      ? "Try a longer period."
                      : "Choose a longer period to see results."
                  }
                  action={
                    <button
                      type="button"
                      className="dr-button"
                      onClick={() => select("All time")}
                    >
                      Show all time
                    </button>
                  }
                />
              ) : !count ? (
                <Empty>No results.</Empty>
              ) : !dim ? (
                <div className="dr-total">
                  <small>
                    {label} · {period}
                  </small>
                  <strong>{formatValue(values.rows[0]?.[0])}</strong>
                </div>
              ) : (
                <>
                  <div className="dr-kv-head">
                    <span>{dim}</span>
                    <span>{label}</span>
                  </div>
                  {results.entries.map(({ row, index, amount }) => (
                    <button
                      className="dr-kv"
                      key={index}
                      type="button"
                      onClick={() =>
                        ui.show(
                          `Row ${index + 1}`,
                          <Properties
                            row={{
                              values: Object.fromEntries(
                                values.columns.map((c, i) => [
                                  c.name,
                                  row[i] ?? null,
                                ]),
                              ),
                            }}
                          />,
                        )
                      }
                    >
                      <span data-muted={row[0] == null || undefined}>
                        {displayCell(row[0])}
                      </span>
                      <span data-muted={row[1] == null || undefined}>
                        {formatValue(row[1])}
                      </span>
                      <i className="dr-bar" aria-hidden>
                        <i
                          style={{
                            width: `${results.max ? Math.round((Math.max(0, amount ?? 0) / results.max) * 100) : 0}%`,
                          }}
                        />
                      </i>
                    </button>
                  ))}
                  <p className="dr-description dr-summary">
                    {count} {count === 1 ? "group" : "groups"} · {period} ·
                    Sorted by {label.toLowerCase()}
                  </p>
                  {values.truncated && (
                    <p className="dr-description">
                      Showing the first 1,000 results.
                    </p>
                  )}
                </>
              )}
            </>
          )}
          <div className="dr-divider" />
          <button
            type="button"
            className="dr-disclose"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            <span>
              Definition <small>YAML</small>
            </span>
            <ChevronDownIcon size={18} strokeWidth={1.75} aria-hidden />
          </button>
          {expanded && <pre className="dr-definition">{data.data.yaml}</pre>}
        </>
      )}
    </Page>
  );
}
