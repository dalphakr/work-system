import { useQuery } from "@tanstack/react-query";
import { getEntity } from "@work-system/protocol/entities";
import { getMetricView, queryMetric } from "@work-system/protocol/metrics";
import {
  ChartNoAxesCombinedIcon,
  MessageCircleIcon,
  Table2Icon,
} from "lucide-react";
import { randomId } from "../native";
import type { Route } from "../navigation";
import { Empty, Group, Header, IconButton, Page, Row, State } from "../ui";
import { useApp, useRead, useScreenState } from "../workspace";
import { useCloseOnAccessLoss } from "./access";
import { useDiscussion } from "./data";
import { describeCount, displayCell } from "./read";
import { Properties } from "./table";

function requestId() {
  const time = Date.now().toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomId().slice(15)}`;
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
  const source = { rdb, branch: route.branch ?? "original", local_changes: [] };
  const data = useRead(
    getMetricView,
    { ...source, name: route.name },
    true,
    "data",
  );
  const definition = data.data?.definition;
  const metric =
    definition?.metrics.find((v) => v.name === chosen) ??
    definition?.metrics[0];
  const query = useQuery({
    queryKey: [
      "data",
      queryMetric.name,
      source,
      route.name,
      metric?.name,
      dimension,
    ],
    enabled: data.isSuccess && !!metric && data.data?.validation === "valid",
    queryFn: ({ signal }) =>
      ui.api.call(
        queryMetric,
        {
          ...source,
          query_id: requestId(),
          metrics: [metric?.name ?? ""],
          dimensions: dimension ? [dimension] : [],
          limit: 1000,
        },
        signal,
      ),
  });
  useCloseOnAccessLoss(data.isError || query.isError);
  const discussion = useDiscussion({ rdb, metric_view: route.name });
  return (
    <Page
      header={
        <Header
          icon={ChartNoAxesCombinedIcon}
          title={route.name}
          context="Metric view"
          action={
            discussion && (
              <IconButton
                label="Show discussion"
                icon={MessageCircleIcon}
                onClick={discussion}
              />
            )
          }
        />
      }
    >
      <State query={data}>
        {metric && definition && data.data?.validation === "valid" ? (
          <>
            <div className="m-form">
              <label>
                Metric
                <select
                  value={metric.name}
                  onChange={(e) => pick(e.target.value)}
                >
                  {definition.metrics.map((v) => (
                    <option value={v.name} key={v.name}>
                      {v.label || v.name}
                    </option>
                  ))}
                </select>
              </label>
              {metric.description && <p>{metric.description}</p>}
              {!!definition.dimensions.length && (
                <label>
                  Group by
                  <select
                    value={dimension}
                    onChange={(e) => group(e.target.value)}
                  >
                    <option value="">Total</option>
                    {definition.dimensions.map((v) => (
                      <option key={v.name}>{v.name}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <State
              query={query}
              empty={!query.data?.rows.length && "No results."}
            >
              {query.data?.columns.length === 1 &&
              query.data.rows.length === 1 ? (
                <div className="m-total">
                  <small>{metric.label || metric.name}</small>
                  <strong>{displayCell(query.data.rows[0]?.[0])}</strong>
                </div>
              ) : (
                <div className="m-results">
                  <table className="m-grid">
                    <thead>
                      <tr>
                        {query.data?.columns.map((v) => (
                          <th key={v.name}>{v.name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {query.data?.rows.map((r, i) => (
                        <tr key={i}>
                          {r.map((value, j) => (
                            <td key={j}>
                              <button
                                type="button"
                                onClick={() =>
                                  ui.show(
                                    `Row ${i + 1}`,
                                    <Properties
                                      row={{
                                        values: Object.fromEntries(
                                          (query.data?.columns ?? []).map(
                                            (col, k) => [
                                              col.name,
                                              r[k] ?? null,
                                            ],
                                          ),
                                        ),
                                      }}
                                    />,
                                  )
                                }
                              >
                                <span>{displayCell(value)}</span>
                              </button>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {query.data?.truncated && (
                <p className="m-description">
                  Showing the first 1,000 results.
                </p>
              )}
            </State>
          </>
        ) : (
          <Empty>
            {data.data?.errors.join(" ") ||
              "No metrics are available in this view."}
          </Empty>
        )}
        <details className="m-column">
          <summary>Definition</summary>
          <pre className="m-plain">{data.data?.yaml}</pre>
        </details>
      </State>
    </Page>
  );
}

export function EntityPage({
  route,
}: {
  route: Extract<Route, { kind: "entity" }>;
}) {
  const ui = useApp();
  const state = useRead(
    getEntity,
    {
      rdb: route.rdbId,
      branch: route.branch,
      entity: route.name,
      entityId: route.entityId,
      key: route.key,
      includeManualLinks: true,
    },
    true,
    "data",
  );
  useCloseOnAccessLoss(state.isError);
  const detail = state.isSuccess ? state.data : undefined,
    entity = detail?.entity;
  const label =
    entity?.label_column && detail?.row
      ? displayCell(
          detail.row.values[entity.label_column],
          detail.row.references?.[entity.label_column],
        )
      : undefined;
  return (
    <Page
      header={
        <Header
          title={label || entity?.display_name || route.name}
          context={label ? entity?.display_name : "Entity"}
        />
      }
    >
      <State
        query={state}
        empty={detail?.state !== "ready" && "This row is no longer available."}
      >
        {detail?.row && <Properties row={detail.row} />}
        {!!detail?.threads.length && (
          <Group title="Discussions">
            {detail.threads.map((v) => (
              <Row
                key={v.id}
                label={v.firstLine}
                icon={MessageCircleIcon}
                arrow
                onClick={() => ui.go({ kind: "thread", id: v.id })}
              />
            ))}
          </Group>
        )}
        {detail?.linked.map((link) => (
          <Group
            key={`${link.schema_name}.${link.table_name}`}
            title={link.table_name}
            action={
              <small>{describeCount(link.row_count, link.count_kind)}</small>
            }
          >
            {link.rows.map((item, i) => (
              <Row
                key={i}
                label={Object.keys(item.values)
                  .slice(0, 4)
                  .map((k) => displayCell(item.values[k], item.references?.[k]))
                  .join(" · ")}
                onClick={() =>
                  ui.show(link.table_name, <Properties row={item} />)
                }
              />
            ))}
            <Row
              label="Open table"
              icon={Table2Icon}
              onClick={() =>
                ui.go({
                  kind: "table",
                  rdbId: route.rdbId,
                  branch: route.branch,
                  entityLink: {
                    entity: route.name,
                    entityId: route.entityId,
                    key: route.key,
                  },
                  schema: link.schema_name,
                  table: link.table_name,
                })
              }
            />
          </Group>
        ))}
      </State>
    </Page>
  );
}
