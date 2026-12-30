import { useInfiniteQuery } from "@tanstack/react-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import {
  type OriginalRowsPage,
  type OriginalTableDescription,
  type ProductCellReference,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  ChevronRightIcon,
  CopyIcon,
  FunnelIcon,
  KeyRoundIcon,
  LockIcon,
  RefreshCwIcon,
  RotateCwIcon,
  Table2Icon,
} from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RequestError, unavailable } from "../api";
import type { Route } from "../navigation";
import { IconButton, Page } from "../ui";
import { useApp, useCopy, useRead, useScreenState } from "../workspace";
import { useCloseOnAccessLoss } from "./access";
import { Grid } from "./grid";
import { Columns, Filters } from "./options";
import {
  describeCount,
  displayCell,
  type RowValues,
  recordFields,
  rowAddress,
} from "./read";
import {
  DataFailure,
  DataState,
  ReaderBar,
  Skeleton,
  useDataDiscussion,
  useLookupFailure,
} from "./reader";
import { RecordPage } from "./record";
import { type Options, TableTabs, Toolbar } from "./toolbar";

import { holdRows, includesRecord } from "./values";

type TableRoute = Extract<Route, { kind: "table" }>;
type Column = OriginalTableDescription["columns"][number];
type RecordRow = OriginalRowsPage["rows"][number];
type Values = {
  values: RowValues;
  references?: Record<string, ProductCellReference>;
};

// Close the detached sheet if a successful read masks or removes its data.
export function useOpenRecord(records: Values[]) {
  const ui = useApp();
  const record = useRef<Values | null>(null);
  const close = useEffectEvent(ui.close);
  useLayoutEffect(() => {
    const active = record.current;
    if (active && !includesRecord(records, active)) close();
  }, [records]);
  return record;
}

export function Properties({
  row,
  columns,
  keys,
  record,
}: {
  keys?: readonly string[];
  record?: RefObject<Values | null>;
  row: Values;
  columns?: Column[];
}) {
  const copy = useCopy(),
    ui = useApp();
  useLayoutEffect(() => {
    if (!record) return;
    record.current = row;
    return () => {
      if (record.current === row) record.current = null;
    };
  }, [record, row]);
  const names = keys
    ? recordFields(row.values, keys, columns)
    : (columns?.map((c) => c.name) ?? Object.keys(row.values));
  return (
    <dl className="m-fields">
      {names.map((key) => {
        const raw = row.values[key];
        const ref = row.references?.[key];
        const text = displayCell(raw, ref);
        const masked = ref?.state === "restricted" || ref?.state === "deleted";
        const route: Route | undefined =
          ref?.state === "visible"
            ? ref.kind === "thread" || ref.kind === "issue"
              ? { kind: "thread", id: ref.id }
              : ref.kind === "channel"
                ? { kind: "channel", id: ref.id }
                : undefined
            : undefined;
        return (
          <div key={key}>
            <dt>{key}</dt>
            <dd className={masked || !raw ? "dim" : undefined}>
              {route ? (
                <button
                  type="button"
                  className="m-reference"
                  onClick={() => ui.go(route)}
                >
                  {text}
                </button>
              ) : (
                <span>{text}</span>
              )}
              {raw !== undefined && raw !== null && !masked && (
                <IconButton
                  label={`Copy ${key}`}
                  icon={CopyIcon}
                  onClick={() => copy(ref ? text : raw)}
                />
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
function SectionTitle({ title, count }: { title: string; count?: number }) {
  return (
    <h2 className="dr-section">
      {title}
      {count !== undefined && <small>{count}</small>}
    </h2>
  );
}

function Structure({
  info,
  route,
}: {
  info: OriginalTableDescription;
  route: TableRoute;
}) {
  const ui = useApp();
  return (
    <div className="dr-structure">
      {info.description && <p className="dr-description">{info.description}</p>}
      <section>
        <SectionTitle title="Columns" count={info.columns.length} />
        {info.columns.map((column) => (
          <div className="dr-col" key={column.name}>
            <div>
              <b>
                {column.primary_key && (
                  <KeyRoundIcon size={16} strokeWidth={2} aria-hidden />
                )}
                {column.name}
              </b>
              <code>{column.type}</code>
            </div>
            <p>
              {[
                column.primary_key && "Primary key",
                column.unique && "Unique",
                column.nullable ? "Nullable" : "Not null",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {column.default_value !== null && (
              <p>
                Default <code>{column.default_value}</code>
              </p>
            )}
            {!!column.enum_values?.length && (
              <p>Values: {column.enum_values.join(", ")}</p>
            )}
            {column.description && (
              <p className="dr-note">{column.description}</p>
            )}
          </div>
        ))}
      </section>
      {!!info.constraints.length && (
        <section>
          <SectionTitle title="Constraints" count={info.constraints.length} />
          {info.constraints.map((c) => {
            const ref = c.references;
            return (
              <div className="dr-col" key={c.name}>
                <div>
                  <b>{c.name}</b>
                  <span className="dr-tag">
                    {c.kind.charAt(0).toUpperCase() + c.kind.slice(1)}
                  </span>
                </div>
                <pre>{c.definition}</pre>
                {ref && (
                  <button
                    className="dr-ref"
                    type="button"
                    aria-label={`Open referenced table ${ref.schema}.${ref.table}`}
                    onClick={() =>
                      ui.go({
                        kind: "table",
                        rdbId: route.rdbId,
                        branch: route.branch,
                        schema: ref.schema,
                        table: ref.table,
                      })
                    }
                  >
                    <Table2Icon size={16} strokeWidth={1.75} aria-hidden />
                    {ref.schema}.{ref.table}
                    <ChevronRightIcon size={16} strokeWidth={2} aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
      {!!info.indexes.length && (
        <section>
          <SectionTitle title="Indexes" count={info.indexes.length} />
          {info.indexes.map((index) => (
            <div className="dr-col" key={index.name}>
              <div>
                <b>{index.name}</b>
              </div>
              <pre>{index.definition}</pre>
            </div>
          ))}
        </section>
      )}
      {info.view_definition && (
        <section>
          <SectionTitle title="View definition" />
          <pre className="dr-definition">{info.view_definition}</pre>
        </section>
      )}
    </div>
  );
}

const noColumns: Column[] = [];
const noRows: RecordRow[] = [];

// Background reads check access even while a sheet or a table setting is open.
// Keep an unchanged reading position on ordinary cell edits, never on a
// failed read, a changed relation, or a change to protected references.
function useRowPages(
  pages: OriginalRowsPage[] | undefined,
  key: string,
  columns: Column[],
) {
  const [previous, setPrevious] = useState({ key, pages, columns });
  const matches = key === previous.key && previous.columns === columns;
  const changed = matches && holdRows(previous.pages, pages);
  if (!changed && (!matches || previous.pages !== pages))
    setPrevious({ key, pages, columns });
  return {
    display: changed ? previous.pages : pages,
    changed,
    accept: (response: OriginalRowsPage[]) =>
      setPrevious((prev) =>
        prev.key === key && prev.columns === columns && prev.pages
          ? { key, pages: response, columns }
          : prev,
      ),
  };
}

export function TableScreen({ route }: { route: TableRoute }) {
  const ui = useApp();
  const source = { rdb: route.rdbId, schema: route.schema, table: route.table };
  const address = { ...source, branch: route.branch };
  const info = useRead(tableCommands.describe, address, true, "data");
  const [tab, choose] = useScreenState<"rows" | "structure">("tab", "rows");
  const [options, set] = useScreenState<Options>("table", {
    filters: [],
    hidden: [],
    linked: !!route.entityLink,
  });
  const { filters, sort, hidden } = options;
  const entityLink = options.linked ? route.entityLink : undefined;
  const pk =
    info.data?.constraints.find((v) => v.kind === "primary key")?.columns ??
    info.data?.columns.filter((c) => c.primary_key).map((c) => c.name);
  const target = route.row;
  const missingKey =
    target &&
    info.isSuccess &&
    (!target.length || target.length !== pk?.length);
  const selection =
    target && pk
      ? pk.map((column, i) => ({
          column,
          operator: "=" as const,
          value: target[i] ?? "",
        }))
      : [];
  const request = {
    ...source,
    entityLink,
    filters: [...selection, ...filters],
    sort,
  };
  const rows = useInfiniteQuery({
    queryKey: ["data", tableCommands.rows.name, request, route.branch],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      ui.api.call(
        tableCommands.rows,
        route.branch
          ? { ...request, branch: route.branch, limit: 50, cursor: pageParam }
          : { ...request, limit: 50, cursor: pageParam },
        signal,
      ),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: tab === "rows" && info.isSuccess && !missingKey,
  });
  const copy = useCopy();
  const db = useRead(rdbCommands.get, { rdbId: route.rdbId }, true, "data");
  const { discussion, refreshDiscussion } = useDataDiscussion(source, !target);
  const accessError = [info.error, rows.error, db.error].find(unavailable);
  const failed =
    !!accessError || info.isError || (tab === "rows" && rows.isError);
  useCloseOnAccessLoss(failed);
  const [panel, edit] = useState<"columns" | "filter">();
  const scroll = useRef<HTMLDivElement>(null);
  // Opening a record unmounts the table. Keep only measured sizes for the
  // lifetime of this entry so a different first page after sorting cannot
  // shrink a column and clamp the saved horizontal position on return.
  const [measured] = useScreenState("grid-widths", new Map<string, number>());
  const reveal = useRef<((column: string) => void) | null>(null);
  const columns =
    info.isSuccess && !accessError ? info.data.columns : noColumns;
  const restoredHidden = useMemo(() => {
    const active = hidden.filter((n) => columns.some((c) => c.name === n));
    return active.length === columns.length ? [] : active;
  }, [hidden, columns]);
  const visible = useMemo(() => {
    const shown = columns.filter((c) => !restoredHidden.includes(c.name));
    if (!shown.length) return columns;
    const primary = shown.find((c) => c.primary_key);
    return primary ? [primary, ...shown.filter((c) => c !== primary)] : shown;
  }, [columns, restoredHidden]);
  const valid = info.isSuccess && !accessError && !missingKey;
  const result = useRowPages(
    valid && rows.isSuccess ? rows.data.pages : undefined,
    JSON.stringify([request, route.branch]),
    columns,
  );
  const first = result.display?.[0];
  const list = useMemo(
    () => result.display?.flatMap((page) => page.rows) ?? noRows,
    [result.display],
  );
  const pageCount = first
    ? describeCount(first.row_count, first.count_kind)
    : undefined;
  // The change banner leaves the original snapshot on screen until Refresh.
  const count =
    first?.row_count === 0 && !filters.length && !entityLink
      ? undefined
      : pageCount;
  const refresh = () => {
    refreshDiscussion();
    void info.refetch();
    if (db.isError) void db.refetch();
    if (
      !missingKey &&
      ((info.isSuccess && tab === "rows") ||
        (rows.isError && (!target || info.isSuccess)))
    )
      void rows.refetch().then((updated) => {
        if (updated.isSuccess) result.accept(updated.data.pages);
      });
  };
  const [local, setLocal] = useState<{ row: RecordRow; index: number }>();
  const open = useCallback(
    (index: number) => {
      const row = list[index];
      if (!row) return;
      const key = rowAddress(row, pk);
      if (key) ui.go({ ...route, entityLink, row: key });
      else setLocal({ row, index });
    },
    [ui, route, entityLink, list, pk],
  );
  // Tables without a stable key have no row address. Do not reopen by
  // index if refreshing the page removes or redacts the chosen row.
  const active = local && valid && !failed && includesRecord(list, local.row);
  useLayoutEffect(() => {
    if (local && !active) setLocal(undefined);
  }, [local, active]);
  function apply(patch: Partial<Options>) {
    set((prev) => ({ ...prev, ...patch }));
    // Applying a filter happens on a separate page after the table unmounts.
    ui.scroll.set(ui.entryId, 0);
    if (patch.filters) {
      ui.screens.get(ui.entryId)?.delete("grid-left");
      scroll.current?.scrollTo(0, 0);
    } else if (scroll.current) {
      scroll.current.scrollTop = 0;
    }
  }
  useLayoutEffect(() => {
    if (failed || !valid) {
      measured.clear();
      edit(undefined);
    }
  }, [failed, valid, measured]);
  const denied =
    !target &&
    !entityLink &&
    accessError instanceof RequestError &&
    accessError.status === 403 &&
    accessError.code === "forbidden";
  const failure = useLookupFailure(target ? "Row" : "Table", info, rows, db);
  if (failure && !denied) return failure;
  if (panel && valid && !failed) {
    const close = () => edit(undefined);
    if (panel === "columns")
      return (
        <Columns
          columns={columns}
          hidden={restoredHidden}
          change={(hidden) => set((prev) => ({ ...prev, hidden }))}
          close={close}
        />
      );
    return (
      <Filters
        name={route.table}
        columns={columns}
        initial={filters}
        apply={(filters) => {
          apply({ filters });
          close();
        }}
        close={close}
      />
    );
  }
  if (
    target &&
    tab === "rows" &&
    !filters.length &&
    !accessError &&
    (failed ||
      missingKey ||
      !info.isSuccess ||
      !rows.isSuccess ||
      !rows.data.pages[0]?.rows.length)
  ) {
    const widths = [30, 48, 36, 40, 56, 34, 44];
    return (
      <Page
        className="dr-row"
        header={
          <ReaderBar
            title={target.join(", ")}
            context={route.table}
            discussion={discussion}
          />
        }
      >
        {failed ? (
          <DataFailure
            noun="this row"
            error={info.error ?? rows.error}
            retry={refresh}
            center
          />
        ) : missingKey || rows.isSuccess ? (
          <DataState
            center
            icon={Table2Icon}
            title="This row is no longer available"
            text="It was deleted or its key changed. Open the table to find it again."
            action={
              <button
                type="button"
                className="dr-button"
                onClick={() => ui.go({ ...route, row: undefined })}
              >
                <Table2Icon size={16} aria-hidden />
                Open table
              </button>
            }
          />
        ) : (
          <Skeleton
            shape="field"
            label="Loading row"
            widths={
              columns.length
                ? columns.map((_, i) => widths[i % widths.length] ?? 30)
                : widths
            }
          />
        )}
      </Page>
    );
  }
  const current =
    target && valid && tab === "rows" && rows.isSuccess
      ? rows.data.pages[0]?.rows[0]
      : undefined;
  if (current) {
    return (
      <RecordPage
        route={route}
        columns={columns}
        keys={pk}
        row={current}
        index={0}
      />
    );
  }
  if (active && local) {
    return (
      <RecordPage
        route={route}
        columns={columns}
        keys={pk}
        row={local.row}
        index={local.index}
        back={() => setLocal(undefined)}
      />
    );
  }
  const dbName = db.isSuccess ? db.data.display_name : undefined;
  const fullName = `${route.schema}.${route.table}`;
  const grid = valid && tab === "rows";
  const header = (
    <>
      <ReaderBar
        fixedHeader
        title={route.table}
        context={
          accessError
            ? undefined
            : [route.entity, [dbName, route.schema].filter(Boolean).join(" / ")]
                .filter(Boolean)
                .join(" · ")
        }
        discussion={accessError ? undefined : discussion}
        menu={
          accessError
            ? undefined
            : {
                label: "Table options",
                subtitle: count,
                groups: [
                  [
                    {
                      title: "Refresh",
                      icon: RefreshCwIcon,
                      image: "arrow.clockwise",
                      run: refresh,
                    },
                    {
                      title: "Copy table name",
                      icon: CopyIcon,
                      image: "doc.on.doc",
                      subtitle: fullName,
                      run: () => copy(fullName),
                    },
                  ],
                ],
              }
        }
      />
      <TableTabs
        current={tab}
        choose={(v) => {
          if (tab !== v) {
            scroll.current?.scrollTo(0, 0);
            choose(v);
          }
        }}
        count={grid ? count : undefined}
      >
        {grid && (
          <Toolbar
            options={{ ...options, hidden: restoredHidden }}
            columns={columns}
            disabled={!columns.length || !rows.isSuccess}
            hasRows={!!list.length}
            count={count}
            entity={
              first && entityLink
                ? { ...entityLink, rdb: route.rdbId, branch: route.branch }
                : undefined
            }
            apply={(patch) => {
              if (patch.sort) reveal.current?.(patch.sort.column);
              apply(patch);
            }}
            edit={edit}
          />
        )}
      </TableTabs>
      {grid && result.changed && (
        <div className="dr-banner" role="status">
          <RefreshCwIcon size={16} strokeWidth={1.75} aria-hidden />
          <span>Rows changed since this table loaded.</span>
          <button
            type="button"
            className="dr-button small"
            aria-label="Refresh rows"
            onClick={refresh}
          >
            Refresh
          </button>
        </div>
      )}
    </>
  );
  const moreCount =
    first?.count_kind === "exact" && first.row_count > list.length
      ? Math.min(50, first.row_count - list.length)
      : undefined;
  return (
    <Page
      header={header}
      className={grid ? "dr-table has-grid" : "dr-table"}
      scrollRef={scroll}
      onScroll={(list) =>
        list.parentElement?.classList.toggle("scrolled", list.scrollTop > 0)
      }
    >
      {denied ? (
        <DataState
          center
          alert
          icon={LockIcon}
          title="You don't have access to this table"
          text="Ask a database admin for access, then try again."
          action={
            <button className="dr-button" type="button" onClick={refresh}>
              <RotateCwIcon size={16} aria-hidden />
              Try again
            </button>
          }
        />
      ) : accessError || info.isError ? (
        <DataFailure
          center
          noun="this table"
          error={accessError ?? info.error}
          retry={refresh}
        />
      ) : !info.isSuccess ? (
        <Skeleton
          label="Loading table"
          widths={[30, 42, 36, 28, 40, 34, 26, 38]}
          shape="text"
        />
      ) : tab === "structure" ? (
        <Structure info={info.data} route={route} />
      ) : missingKey ? (
        <p role="alert" data-fill>
          This row is no longer available.
        </p>
      ) : (
        <Grid
          name={route.table}
          scroller={scroll}
          measured={measured}
          reveal={reveal}
          columns={visible}
          first={first?.rows ?? noRows}
          rows={list}
          sort={sort}
          total={first?.count_kind === "exact" ? first.row_count : undefined}
          loading={rows.isPending}
          change={(sort) => apply({ sort })}
          open={open}
        >
          {rows.isError ? (
            <DataFailure
              center={!list.length}
              noun="this table"
              error={rows.error}
              retry={refresh}
            />
          ) : (
            rows.isSuccess &&
            (list.length ? (
              <div
                className="dr-gridfoot"
                data-complete={!rows.hasNextPage || undefined}
              >
                {rows.hasNextPage && (
                  <span role="status">
                    {list.length} of {pageCount}
                  </span>
                )}
                {rows.hasNextPage && (
                  <button
                    type="button"
                    className="dr-button small"
                    disabled={rows.isFetching || result.changed}
                    aria-busy={rows.isFetchingNextPage}
                    onClick={() =>
                      void rows.fetchNextPage({ cancelRefetch: false })
                    }
                  >
                    {moreCount ? `Show ${moreCount} more` : "More rows"}
                  </button>
                )}
              </div>
            ) : filters.length || entityLink ? (
              <DataState
                center
                icon={FunnelIcon}
                title="No rows match these filters"
                action={
                  <button
                    type="button"
                    className="dr-button"
                    onClick={() => apply({ filters: [], linked: false })}
                  >
                    Clear filters
                  </button>
                }
              />
            ) : target ? (
              <p role="alert" data-fill>
                This row is no longer available.
              </p>
            ) : (
              <DataState
                center
                icon={Table2Icon}
                title="This table has no rows"
                text="Rows added on desktop or by an agent appear here."
              />
            ))
          )}
        </Grid>
      )}
    </Page>
  );
}
