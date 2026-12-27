import { listEntities } from "@work-system/protocol/entities";
import { listMetrics } from "@work-system/protocol/metrics";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  ChartNoAxesCombinedIcon,
  DatabaseIcon,
  FileStackIcon,
  LayersIcon,
  ListFilterIcon,
  NetworkIcon,
  Table2Icon,
} from "lucide-react";
import { unavailable } from "../api";
import type { Route } from "../navigation";

import { Count, Filter, Group, Header, Page, Row, State } from "../ui";
import { useApp, useRead, useScreenState } from "../workspace";
import { EntityPage, MetricPage } from "./details";
import {
  DataFailure,
  DataState,
  ReaderBar,
  Skeleton,
  useDataDiscussion,
} from "./reader";
import { TableScreen } from "./table";
import "../files/browser.css";
import "./data.css";
import "./catalog.css";

type DatabaseRoute = Extract<Route, { kind: "database" }>;
type Source =
  | { kind: "data" }
  | Extract<Route, { kind: "database" | "entity" | "table" | "metric" }>;
export function DataScreen({ route }: { route: Source }) {
  switch (route.kind) {
    case "data":
      return <Databases />;
    case "database":
      return route.schema ? (
        <Schema route={route} schema={route.schema} />
      ) : (
        <Database route={route} />
      );
    case "table":
      return <TableScreen route={route} />;
    case "entity":
      return <EntityPage route={route} />;
    case "metric":
      return <MetricPage route={route} />;
  }
}

function Databases() {
  const ui = useApp();
  const dbs = useRead(
    rdbCommands.list,
    { includeExternal: true },
    true,
    "data",
  );
  const [term, set] = useScreenState("filter", "");
  const all = dbs.isSuccess
    ? dbs.data.rdbs.filter((v) => v.status !== "archived")
    : [];
  const filterable = all.length > 6;
  const needle = filterable ? term.trim().toLowerCase() : "";
  const databases = all.filter((v) =>
    [v.display_name, v.name].some((n) => n.toLowerCase().includes(needle)),
  );
  return (
    <Page className="fr-browser dr-catalog">
      <h1>Data</h1>
      {filterable && (
        <div className="fr-filter">
          <ListFilterIcon size={17} strokeWidth={1.75} aria-hidden />
          <Filter value={term} onChange={set} placeholder="Find a database" />
        </div>
      )}
      {(dbs.isPending || databases.length > 0) && <h2>Databases</h2>}
      {dbs.isPending ? (
        <Skeleton label="Loading databases" widths={[46, 62, 38]} />
      ) : dbs.isError ? (
        <DataFailure
          noun="databases"
          error={dbs.error}
          retry={() => void dbs.refetch()}
        />
      ) : !databases.length ? (
        needle ? (
          <DataState
            icon={ListFilterIcon}
            title={`No databases match “${term.trim()}”`}
          />
        ) : (
          <DataState
            icon={DatabaseIcon}
            title="No databases yet"
            text="Databases appear here after a workspace admin adds one on desktop."
          />
        )
      ) : (
        <div>
          {databases.map((v) => {
            const name = v.display_name || v.name;
            const available = v.status === "available";
            return (
              <Row
                key={v.id}
                className={available ? "fr-row" : undefined}
                icon={DatabaseIcon}
                aria-label={name}
                label={<Highlight name={name} term={needle} />}
                detail={
                  !available
                    ? "Unavailable"
                    : v.kind === "postgres"
                      ? "Connected PostgreSQL"
                      : "Workspace database"
                }
                disabled={!available}
                arrow={available}
                onClick={() => ui.go({ kind: "database", rdbId: v.id })}
              />
            );
          })}
        </div>
      )}
    </Page>
  );
}

function Highlight({ name, term }: { name: string; term: string }) {
  if (!term) return name;
  const lower = name.toLowerCase();
  let start = 0;
  const parts = [];
  for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, start)) {
    parts.push(
      name.slice(start, i),
      <mark key={i}>{name.slice(i, i + term.length)}</mark>,
    );
    start = i + term.length;
  }
  return (
    <>
      {parts}
      {name.slice(start)}
    </>
  );
}
function Database({ route }: { route: DatabaseRoute }) {
  const ui = useApp(),
    rdb = route.rdbId;
  const info = useRead(rdbCommands.get, { rdbId: rdb }, true, "data");
  const name = info.isSuccess ? info.data.display_name : "Database";
  const schema = useRead(
    schemaCommands.list,
    { rdb, branch: route.branch },
    true,
    "data",
  );
  const entities = useRead(
    listEntities,
    { rdb, branch: route.branch, includeManualLinks: true },
    true,
    "data",
  );
  const metrics = useRead(listMetrics, { rdb }, true, "data");
  const { discussion, refreshDiscussion } = useDataDiscussion({ rdb });
  const [term, set] = useScreenState("filter", "");
  const match = (value: string) =>
    value.toLowerCase().includes(term.toLowerCase().trim());
  const schemas = schema.data?.schemas.filter((v) => match(v.name));
  const list = entities.data?.entities.filter((v) =>
    match(`${v.display_name} ${v.name}`),
  );
  const views = Array.from(
    new Set(
      metrics.data?.metrics
        .filter((v) => match([v.viewName, v.name, v.label].join(" ")))
        .map((v) => v.viewName),
    ),
  );
  const accessError = [
    info.error,
    schema.error,
    entities.error,
    metrics.error,
  ].find(unavailable);
  if (accessError)
    return (
      <Page header={<Header title="Database" />}>
        <DataFailure
          noun="this database"
          error={accessError}
          retry={() => {
            refreshDiscussion();
            void info.refetch();
            void schema.refetch();
            void entities.refetch();
            void metrics.refetch();
          }}
        />
      </Page>
    );
  const loading = schema.isPending && entities.isPending && metrics.isPending;
  return (
    <Page
      className="fr-browser dr-catalog"
      header={
        <ReaderBar
          title={name}
          context={
            info.isSuccess
              ? info.data.kind === "builtin"
                ? "Workspace database"
                : "Connected PostgreSQL"
              : undefined
          }
          discussion={discussion}
        />
      }
    >
      <Filter
        value={term}
        onChange={set}
        placeholder="Find a schema, entity or metric"
      />
      {loading ? (
        <>
          <h2>Schemas</h2>
          <Skeleton label="Loading schemas" widths={[46, 62, 38]} oneLine />
          <div className="dr-divider" />
          <h2>Entities</h2>
          <Skeleton label="Loading entities" widths={[46, 62]} />
          <div className="dr-divider" />
          <h2>Metric views</h2>
          <Skeleton label="Loading metric views" widths={[46, 62]} />
        </>
      ) : (
        <>
          <Group title="Schemas">
            <State
              query={schema}
              empty={!schemas?.length && "No matching schemas."}
            >
              {schemas?.map((v) => (
                <Row
                  key={v.name}
                  label={v.name}
                  icon={LayersIcon}
                  trail={<Count value={v.table_count} />}
                  arrow
                  onClick={() => ui.go({ ...route, schema: v.name })}
                />
              ))}
            </State>
          </Group>
          {(!!list?.length || !entities.isSuccess) && (
            <Group title="Entities">
              <State query={entities}>
                {list?.map((v) => (
                  <Row
                    key={v.id}
                    label={v.display_name}
                    icon={NetworkIcon}
                    arrow={!v.broken}
                    detail={
                      v.broken
                        ? "The key table is unavailable."
                        : `${v.key_schema}.${v.key_table}`
                    }
                    disabled={v.broken}
                    onClick={() =>
                      ui.go({
                        kind: "table",
                        rdbId: rdb,
                        schema: v.key_schema,
                        table: v.key_table,
                        branch: route.branch,
                        entity: v.name,
                      })
                    }
                  />
                ))}
              </State>
            </Group>
          )}
          {(!!views.length || !metrics.isSuccess) && (
            <Group title="Metric views">
              <State query={metrics}>
                {views.map((view) => (
                  <Row
                    key={view}
                    label={view}
                    icon={ChartNoAxesCombinedIcon}
                    arrow
                    detail={metrics.data?.metrics
                      .filter((m) => m.viewName === view)
                      .map((m) => m.label || m.name)
                      .join(", ")}
                    onClick={() =>
                      ui.go({
                        kind: "metric",
                        name: view,
                        rdbId: rdb,
                        branch: route.branch,
                      })
                    }
                  />
                ))}
              </State>
            </Group>
          )}
        </>
      )}
    </Page>
  );
}
function Schema({ route, schema }: { route: DatabaseRoute; schema: string }) {
  const ui = useApp(),
    rdb = route.rdbId;
  const info = useRead(rdbCommands.get, { rdbId: rdb }, true, "data");
  const data = useRead(
    tableCommands.list,
    { rdb, schema, branch: route.branch },
    true,
    "data",
  );
  const [term, set] = useScreenState("filter", "");
  const rows = data.data?.tables.filter((v) =>
    v.name.toLowerCase().includes(term.trim().toLowerCase()),
  );
  const { discussion, refreshDiscussion } = useDataDiscussion({ rdb, schema });
  const accessError = [info.error, data.error].find(unavailable);
  return (
    <Page
      className="fr-browser dr-catalog"
      header={
        <ReaderBar
          title={schema}
          context={
            info.isSuccess && !accessError ? info.data.display_name : undefined
          }
          discussion={accessError ? undefined : discussion}
        />
      }
    >
      <fieldset disabled={data.isError || !!accessError}>
        <Filter
          value={term}
          onChange={set}
          placeholder="Find a table or view"
        />
      </fieldset>
      {accessError || data.isError ? (
        <DataFailure
          noun="this schema"
          error={accessError ?? data.error}
          retry={() => {
            refreshDiscussion();
            if (info.isError) void info.refetch();
            void data.refetch();
          }}
        />
      ) : data.isPending ? (
        <>
          <h2>Tables and views</h2>
          <Skeleton
            label="Loading tables and views"
            widths={[46, 62, 38, 54, 70]}
          />
        </>
      ) : (
        <Group title="Tables and views">
          <State
            query={data}
            empty={
              !rows?.length &&
              (term ? "No matches." : "There are no tables in this schema.")
            }
          >
            {rows?.map((v) => (
              <Row
                key={v.name}
                icon={v.kind === "table" ? Table2Icon : FileStackIcon}
                label={v.name}
                arrow
                detail={
                  v.description ??
                  (v.kind !== "table" ? v.kind.replaceAll("_", " ") : undefined)
                }
                trail={
                  ui.api.scopedDiscussions && v.thread_count > 0 ? (
                    <Count value={v.thread_count} />
                  ) : undefined
                }
                onClick={() =>
                  ui.go({
                    kind: "table",
                    rdbId: rdb,
                    branch: route.branch,
                    schema,
                    table: v.name,
                  })
                }
              />
            ))}
          </State>
        </Group>
      )}
    </Page>
  );
}
