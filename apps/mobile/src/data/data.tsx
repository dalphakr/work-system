import type { dataChannelCommands } from "@work-system/protocol/data-channels";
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
  MessageCircleIcon,
  NetworkIcon,
  Table2Icon,
} from "lucide-react";
import type { CommandInput } from "../api";
import type { Route } from "../navigation";
import { useReaderDiscussion } from "../reader-discussion";
import {
  Count,
  Filter,
  Group,
  Header,
  IconButton,
  Page,
  Row,
  State,
} from "../ui";
import { useApp, useRead, useScreenState } from "../workspace";
import { EntityPage, MetricPage } from "./details";
import { TableScreen } from "./table";
import "./data.css";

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
  const databases = dbs.data?.rdbs.filter(
    (v) =>
      v.status !== "archived" &&
      `${v.display_name} ${v.name}`
        .toLowerCase()
        .includes(term.trim().toLowerCase()),
  );
  return (
    <Page className="menu">
      <Filter value={term} onChange={set} placeholder="Find a database" />
      <Group title="Structured Data">
        <State
          query={dbs}
          empty={
            !databases?.length &&
            (term ? "No matching databases." : "No databases available.")
          }
        >
          {databases?.map((v) => (
            <Row
              key={v.id}
              icon={DatabaseIcon}
              label={v.display_name || v.name}
              detail={
                v.status === "unavailable"
                  ? "Unavailable"
                  : v.kind === "postgres"
                    ? "Connected PostgreSQL"
                    : v.name
              }
              disabled={v.status !== "available"}
              arrow={v.status === "available"}
              onClick={() => ui.go({ kind: "database", rdbId: v.id })}
            />
          ))}
        </State>
      </Group>
    </Page>
  );
}

export function useDiscussion(
  address: CommandInput<typeof dataChannelCommands.get>,
) {
  return useReaderDiscussion({ kind: "data", data: address })?.open;
}
function Database({ route }: { route: DatabaseRoute }) {
  const ui = useApp(),
    rdb = route.rdbId;
  const info = useRead(rdbCommands.get, { rdbId: rdb }, true, "data");
  const name = info.data?.display_name ?? "Database";
  const schema = useRead(schemaCommands.list, { rdb }, true, "data");
  const entities = useRead(
    listEntities,
    { rdb, includeManualLinks: true },
    true,
    "data",
  );
  const metrics = useRead(listMetrics, { rdb }, true, "data");
  const discussion = useDiscussion({ rdb });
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
  return (
    <Page
      header={
        <Header
          title={name}
          icon={DatabaseIcon}
          action={
            discussion && (
              <IconButton
                icon={MessageCircleIcon}
                label="Show discussion"
                onClick={discussion}
              />
            )
          }
        />
      }
    >
      <Filter
        value={term}
        onChange={set}
        placeholder="Find a schema, entity or metric"
      />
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
                  ui.go({ kind: "metric", name: view, rdbId: rdb })
                }
              />
            ))}
          </State>
        </Group>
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
  const discussion = useDiscussion({ rdb, schema });
  return (
    <Page
      header={
        <Header
          title={schema}
          context={info.data?.display_name}
          action={
            discussion && (
              <IconButton
                icon={MessageCircleIcon}
                label="Show discussion"
                onClick={discussion}
              />
            )
          }
        />
      }
    >
      <Filter value={term} onChange={set} placeholder="Find a table or view" />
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
    </Page>
  );
}
