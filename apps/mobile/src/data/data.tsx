import { useQueries } from "@tanstack/react-query";
import { listEntities } from "@work-system/protocol/entities";
import { listMetrics } from "@work-system/protocol/metrics";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import {
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  ChartNoAxesCombinedIcon,
  CircleAlertIcon,
  DatabaseIcon,
  LayersIcon,
  ListFilterIcon,
  NetworkIcon,
  SearchIcon,
  Table2Icon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { unavailable } from "../api";
import { CatalogFilter } from "../catalog-filter";
import { isForeground, observe } from "../native";
import type { Route } from "../navigation";
import { Page, Row } from "../ui";
import { useApp, useRead, useScreenState } from "../workspace";
import {
  CatalogError,
  Highlight,
  Retry,
  Section,
  TableRow,
} from "./catalog-rows";
import {
  type DatabaseRoute,
  metricResults,
  tableQueries,
  tableResults,
} from "./catalog-search";
import { EntityPage, MetricPage } from "./details";
import {
  DataFailure,
  DataState,
  ReaderBar,
  Skeleton,
  useDataDiscussion,
  useLookupFailure,
} from "./reader";
import { TableScreen } from "./table";
import "../files/browser.css";
import "./data.css";
import "./catalog.css";

type Source = Extract<
  Route,
  { kind: "data" | "database" | "entity" | "table" | "metric" }
>;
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

function databaseKind(db: RdbSummary) {
  if (db.kind !== "postgres") return "Workspace database";
  return db.status === "available" ? "Connected PostgreSQL" : "PostgreSQL";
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
    ? dbs.data.rdbs.filter((db) => db.status !== "archived")
    : [];
  const filterable = all.length > 6;
  const needle = filterable ? term.trim().toLowerCase() : "";
  const databases = all.filter((db) =>
    [db.display_name, db.name].some((n) => n.toLowerCase().includes(needle)),
  );
  return (
    <Page className="fr-browser dr-catalog">
      <h1>Data</h1>
      {filterable && (
        <CatalogFilter
          root
          value={term}
          onChange={set}
          placeholder="Find a database"
        />
      )}
      {(dbs.isPending || databases.length > 0) && <h2>Databases</h2>}
      {dbs.isPending ? (
        <Skeleton label="Loading databases" widths={[46, 62, 38]} />
      ) : dbs.isError ? (
        <DataFailure
          center
          noun="databases"
          error={dbs.error}
          retry={() => void dbs.refetch()}
        />
      ) : !databases.length ? (
        needle ? (
          <DataState
            center
            icon={ListFilterIcon}
            title={`No databases match “${term.trim()}”`}
          />
        ) : (
          <DataState
            center
            icon={DatabaseIcon}
            title="No databases yet"
            text="Databases appear here after a workspace admin adds one on desktop."
          />
        )
      ) : (
        <div>
          {databases.map((db) => {
            const name = db.display_name || db.name;
            const offline = db.status === "unavailable";
            const detail = offline
              ? "Can't connect right now"
              : databaseKind(db);
            return (
              <Row
                key={db.id}
                className="fr-row"
                icon={DatabaseIcon}
                aria-label={offline ? `${name}, ${detail}` : name}
                label={<Highlight name={name} term={needle} />}
                detail={
                  <>
                    {offline && (
                      <CircleAlertIcon
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    )}
                    <span>{detail}</span>
                  </>
                }
                arrow
                onClick={() => ui.go({ kind: "database", rdbId: db.id })}
              />
            );
          })}
        </div>
      )}
    </Page>
  );
}

function watchForeground(changed: () => void) {
  const stop = observe(({ event }) => {
    if (event === "pause" || event === "resume") changed();
  });
  document.addEventListener("visibilitychange", changed);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", changed);
  };
}

const noSchemas: { name: string; table_count: number }[] = [];
function Database({ route }: { route: DatabaseRoute }) {
  const { api, go } = useApp();
  const { rdbId: rdb, branch } = route;
  const [term, set] = useScreenState("filter", "");
  const needle = term.trim().toLowerCase();
  const [brokenId, showBroken] = useState<string>();
  const active = useSyncExternalStore(watchForeground, isForeground);
  const info = useRead(rdbCommands.get, { rdbId: rdb }, active, "data");
  const db = info.isSuccess ? info.data : undefined;
  const enabled = active && db?.status === "available";
  const unreachable = db?.kind === "postgres" && db.status === "unavailable";
  const schema = useRead(schemaCommands.list, { rdb, branch }, enabled, "data");
  const entities = useRead(
    listEntities,
    { rdb, branch, includeManualLinks: true },
    enabled,
    "data",
  );
  const metrics = useRead(listMetrics, { rdb }, enabled, "data");
  const accessError = [
    info.error,
    schema.error,
    entities.error,
    metrics.error,
  ].find(unavailable);
  const { discussion, refreshDiscussion } = useDataDiscussion(
    { rdb },
    // Discussion belongs to the workspace and checks its own permission.
    // Losing connectivity to PostgreSQL only suspends live schema reads.
    (enabled || (active && unreachable)) && !accessError,
  );
  const schemas =
    enabled && schema.isSuccess && !accessError
      ? schema.data.schemas
      : noSchemas;
  const broken =
    entities.isSuccess && brokenId
      ? entities.data.entities.find((e) => e.id === brokenId && e.broken)
      : undefined;

  // Removing the observers aborts both native and queued reads. Do not keep
  // disabled observers around with results from a previous permission scope.
  const search = !!needle && !broken && schemas.length > 0;
  const queries = useMemo(
    () => (search ? tableQueries(api, route, schemas) : []),
    [api, route, schemas, search],
  );
  const lists = useQueries({ queries });
  const tables = tableResults(search ? schemas : noSchemas, lists, needle);
  // A 404 can mean a removed schema or a revoked database. Check the
  // database before continuing to show results from the other schemas.
  const recheck = tables.deniedAt > info.dataUpdatedAt && info.isSuccess;
  const { refetch } = info;
  useEffect(() => {
    if (recheck) void refetch({ cancelRefetch: false });
  }, [recheck, refetch]);
  const failure = useLookupFailure(
    "Database",
    info,
    schema,
    entities,
    metrics,
    ...lists,
  );
  const viewingBroken = enabled && !!broken && !failure;
  useLayoutEffect(() => {
    if (!viewingBroken) return;
    function leave(event: Event) {
      event.preventDefault();
      showBroken(undefined);
    }
    window.addEventListener("reader-back", leave);
    return () => window.removeEventListener("reader-back", leave);
  }, [viewingBroken]);

  if (failure) return failure;

  if (accessError || info.isError)
    return (
      <Page header={<ReaderBar title="Database" />}>
        <DataFailure
          center
          noun="this database"
          error={accessError ?? info.error}
          retry={() => {
            void info.refetch();
            if (enabled) {
              void schema.refetch();
              void entities.refetch();
              void metrics.refetch();
              refreshDiscussion();
            }
          }}
        />
      </Page>
    );

  if (enabled && broken)
    return (
      <Page
        header={
          <ReaderBar
            title={broken.display_name}
            context="Entity"
            back={() => showBroken(undefined)}
          />
        }
      >
        <DataState
          center
          icon={NetworkIcon}
          title="The key of this entity no longer exists."
          text="Its key table or key column was deleted. Ask a database admin to fix it on desktop."
        />
      </Page>
    );

  const name = db ? db.display_name || db.name : "Database";
  const matches = (value: string) => value.toLowerCase().includes(needle);
  const filtered = schemas.filter((s) => matches(s.name));
  const list = entities.isSuccess
    ? entities.data.entities.filter(
        (e) => matches(e.display_name) || matches(e.name),
      )
    : [];
  const views = metrics.isSuccess
    ? metricResults(metrics.data.metrics, needle)
    : [];
  const searching =
    tables.pending || tables.rows.length > 0 || tables.failures.length > 0;
  const noMatches =
    !!needle &&
    schema.isSuccess &&
    entities.isSuccess &&
    metrics.isSuccess &&
    !filtered.length &&
    !searching &&
    !list.length &&
    !views.length;
  const blocked = db && db.status !== "available";
  return (
    <Page
      className="fr-browser dr-catalog"
      header={
        <ReaderBar
          title={name}
          context={db && databaseKind(db)}
          discussion={recheck ? undefined : discussion}
        />
      }
    >
      <CatalogFilter
        disabled={!!blocked}
        value={term}
        onChange={set}
        placeholder="Find a table, schema, entity or metric"
      />
      {blocked ? (
        <DataState
          center
          alert
          icon={CircleAlertIcon}
          title={unreachable ? `Can't reach ${name}` : "Unavailable"}
          text={
            unreachable
              ? "Work System tries again every minute. You can also try now."
              : undefined
          }
          action={
            <Retry retry={() => void info.refetch({ cancelRefetch: false })} />
          }
        />
      ) : !enabled || recheck ? (
        <CatalogLoading />
      ) : noMatches ? (
        <DataState
          center
          icon={SearchIcon}
          title={`No matches in ${name}`}
          text="Search looks at the names of tables, views, schemas, entities and metric views."
        />
      ) : (
        <>
          {(!needle || filtered.length > 0 || !schema.isSuccess) && (
            <Section
              title="Schemas"
              loading={schema.isPending ? [46, 62, 38] : undefined}
              failure={schema.isError ? "Couldn't load schemas." : undefined}
              retry={() => void schema.refetch()}
            >
              {!filtered.length && (
                <div className="dr-catalog-note">No schemas</div>
              )}
              {filtered.map((s) => (
                <Row
                  className="fr-row"
                  key={s.name}
                  label={<Highlight name={s.name} term={needle} />}
                  icon={LayersIcon}
                  detail={
                    <span>
                      {s.table_count} {s.table_count === 1 ? "table" : "tables"}
                    </span>
                  }
                  arrow
                  onClick={() => go({ ...route, schema: s.name })}
                />
              ))}
            </Section>
          )}
          {searching && (
            <Section title="Tables and views">
              {tables.rows.map(({ schema, table }) => (
                <TableRow
                  key={JSON.stringify([schema, table.name])}
                  route={route}
                  schema={schema}
                  table={table}
                  term={needle}
                />
              ))}
              {tables.pending && (
                <Skeleton label="Loading tables and views" widths={[46]} />
              )}
              {tables.failures.map((f) => (
                <CatalogError
                  key={f.schema}
                  text={`Couldn't search the tables in ${f.schema}.`}
                  retry={f.retry}
                />
              ))}
            </Section>
          )}
          {(list.length > 0 || !entities.isSuccess) && (
            <Section
              title="Entities"
              loading={entities.isPending ? [46, 62] : undefined}
              failure={entities.isError ? "Couldn't load entities." : undefined}
              retry={() => void entities.refetch()}
            >
              {list.map((e) => (
                <Row
                  className="fr-row"
                  key={e.id}
                  label={<Highlight name={e.display_name} term={needle} />}
                  icon={NetworkIcon}
                  arrow
                  detail={
                    <span>
                      {e.broken
                        ? "The key table is unavailable"
                        : `${e.key_schema}.${e.key_table}`}
                    </span>
                  }
                  trail={
                    e.broken && <span className="f-badge amber">Broken</span>
                  }
                  onClick={() =>
                    e.broken
                      ? showBroken(e.id)
                      : go({
                          kind: "table",
                          rdbId: rdb,
                          schema: e.key_schema,
                          table: e.key_table,
                          branch,
                          entity: e.name,
                        })
                  }
                />
              ))}
            </Section>
          )}
          {(!needle || views.length > 0 || !metrics.isSuccess) && (
            <Section
              title="Metric views"
              loading={metrics.isPending ? [46, 62] : undefined}
              failure={
                metrics.isError ? "Couldn't load metric views." : undefined
              }
              retry={() => void metrics.refetch()}
            >
              {!views.length && (
                <div className="dr-catalog-note">No metric views</div>
              )}
              {views.map((view) => (
                <Row
                  className="fr-row"
                  key={view.name}
                  icon={ChartNoAxesCombinedIcon}
                  arrow
                  label={<Highlight name={view.name} term={needle} />}
                  detail={
                    <span>
                      <Highlight name={view.labels.join(", ")} term={needle} />
                    </span>
                  }
                  onClick={() =>
                    go({ kind: "metric", name: view.name, rdbId: rdb, branch })
                  }
                />
              ))}
            </Section>
          )}
        </>
      )}
    </Page>
  );
}

function CatalogLoading() {
  return (
    <>
      <Section title="Schemas" loading={[46, 62, 38]} />
      <Section title="Entities" loading={[46, 62]} />
      <Section title="Metric views" loading={[46, 62]} />
    </>
  );
}

function Schema({ route, schema }: { route: DatabaseRoute; schema: string }) {
  const { api } = useApp();
  const { rdbId: rdb, branch } = route;
  const info = useRead(rdbCommands.get, { rdbId: rdb }, true, "data");
  const db = info.isSuccess ? info.data : undefined;
  const blocked = db && db.status !== "available";
  // Scoped table counts also change on thread events. The chat group is
  // invalidated on both thread and database events, including access changes.
  const data = useRead(
    tableCommands.list,
    { rdb, schema, branch },
    db?.status === "available",
    api.scopedDiscussions ? "chat" : "data",
  );
  const [term, set] = useScreenState("filter", "");
  const needle = term.trim().toLowerCase();
  const rows = data.isSuccess
    ? data.data.tables.filter((t) => t.name.toLowerCase().includes(needle))
    : [];
  const accessError = [info.error, data.error].find(unavailable);
  const { discussion, refreshDiscussion } = useDataDiscussion(
    { rdb, schema },
    !!db && !blocked && !accessError,
  );
  const failure = useLookupFailure("Schema", info, data);
  if (failure && !blocked) return failure;
  const failed = accessError || info.isError || data.isError;
  return (
    <Page
      className="fr-browser dr-catalog"
      header={
        <ReaderBar
          title={accessError ? "Schema" : schema}
          context={!accessError && db ? db.display_name : undefined}
          discussion={discussion}
        />
      }
    >
      <CatalogFilter
        disabled={
          !!failed || !!blocked || (data.isSuccess && !data.data.tables.length)
        }
        value={term}
        onChange={set}
        placeholder="Find a table or view"
      />
      {blocked ? (
        <DataState
          center
          alert
          icon={CircleAlertIcon}
          title={
            db.status === "unavailable"
              ? "Can't connect right now"
              : "Unavailable"
          }
          action={<Retry retry={() => void info.refetch()} />}
        />
      ) : failed ? (
        <DataFailure
          center
          noun="this schema"
          error={accessError ?? info.error ?? data.error}
          retry={() => {
            if (info.isError) void info.refetch();
            if (db) {
              refreshDiscussion();
              void data.refetch();
            }
          }}
        />
      ) : !db || data.isPending ? (
        <Section title="Tables and views" loading={[46, 62, 38, 54, 70]} />
      ) : !rows.length ? (
        needle ? (
          <DataState
            center
            icon={SearchIcon}
            title="No matching tables or views"
            text="Check the spelling or search for another name."
          />
        ) : (
          <DataState
            center
            icon={Table2Icon}
            title="No tables in this schema"
            text={`Tables and views created in ${schema} appear here.`}
          />
        )
      ) : (
        <Section title="Tables and views" count={rows.length}>
          {rows.map((table) => (
            <TableRow
              key={table.name}
              route={route}
              schema={schema}
              table={table}
              term={needle}
            />
          ))}
        </Section>
      )}
    </Page>
  );
}
