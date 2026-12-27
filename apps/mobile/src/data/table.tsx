import { useInfiniteQuery } from "@tanstack/react-query";
import { listEntities } from "@work-system/protocol/entities";
import {
  type OriginalRowsPage,
  type OriginalTableDescription,
  type ProductCellReference,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Columns3Icon,
  CopyIcon,
  EllipsisVerticalIcon,
  FunnelIcon,
  KeyRoundIcon,
  MessageCircleIcon,
  NetworkIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import type { MenuEntry } from "../ios";
import type { Route } from "../navigation";
import { useReaderDiscussion } from "../reader-discussion";
import { LineTabs, More } from "../timeline";
import { Group, Header, IconButton, Page, Row, State } from "../ui";
import { useApp, useCopy, useRead, useScreenState } from "../workspace";
import { useCloseOnAccessLoss } from "./access";
import { useDiscussion } from "./data";
import {
  cycleSort,
  describeCount,
  displayCell,
  entityKey,
  type Filter,
  type RowValues,
  type Sort,
} from "./read";

type TableRoute = Extract<Route, { kind: "table" }>;
type Column = OriginalTableDescription["columns"][number];
type RecordRow = OriginalRowsPage["rows"][number];
type Values = {
  values: RowValues;
  references?: Record<string, ProductCellReference>;
};

export function Properties({
  row,
  columns,
}: {
  row: Values;
  columns?: Column[];
}) {
  const copy = useCopy(),
    ui = useApp();
  const names = columns?.map((c) => c.name) ?? Object.keys(row.values);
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
function RowSheet({
  row,
  route,
  columns,
}: {
  row: RecordRow;
  route: TableRoute;
  columns: Column[];
}) {
  const ui = useApp();
  const discussion = useReaderDiscussion(
    row.row_anchor
      ? {
          kind: "data",
          data: { rdb: route.rdbId, schema: route.schema, table: route.table },
          anchor: row.row_anchor,
        }
      : undefined,
  );
  const entities = useRead(
    listEntities,
    { rdb: route.rdbId, branch: route.branch, includeManualLinks: true },
    true,
    "data",
  );
  return (
    <>
      {discussion && (
        <Row
          label="Comments"
          icon={MessageCircleIcon}
          onClick={discussion.open}
        />
      )}
      {entities.isSuccess &&
        entities.data.entities
          .filter(
            (v) =>
              v.key_table === route.table &&
              v.key_schema === route.schema &&
              !v.broken,
          )
          .map((entity) => {
            const key = entityKey(
              entity.key_columns,
              row.values,
              row.references,
            );
            return key ? (
              <Group key={entity.id}>
                <Row
                  label={entity.display_name}
                  arrow
                  icon={NetworkIcon}
                  onClick={() =>
                    ui.go({
                      kind: "entity",
                      name: entity.name,
                      entityId: entity.id,
                      rdbId: route.rdbId,
                      branch: route.branch,
                      key,
                    })
                  }
                />
              </Group>
            ) : null;
          })}
      <Properties row={row} columns={columns} />
    </>
  );
}

const operators = [
  "=",
  "≠",
  ">",
  "<",
  "contains",
  "is null",
  "is not null",
] as const;
function Filters({
  columns,
  initial,
  apply,
}: {
  columns: string[];
  initial: Filter[];
  apply: (v: Filter[]) => void;
}) {
  const [items, change] = useState<Filter[]>(
    initial.length
      ? initial
      : [{ column: columns[0] ?? "", operator: "=", value: "" }],
  );
  function replace(index: number, item: Filter) {
    change((v) => v.map((f, i) => (i === index ? item : f)));
  }
  return (
    <form
      className="m-form"
      onSubmit={(e) => {
        e.preventDefault();
        apply(items);
      }}
    >
      {items.map((entry, i) => (
        <fieldset key={i} className="m-data-filter">
          <div className="m-inline">
            <label>
              Column
              <select
                value={entry.column}
                onChange={(e) =>
                  replace(i, { ...entry, column: e.target.value })
                }
              >
                {columns.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Condition
              <select
                value={entry.operator}
                onChange={(e) => {
                  const operator =
                    operators.find((v) => v === e.target.value) ?? "=";
                  replace(
                    i,
                    operator === "is null" || operator === "is not null"
                      ? { column: entry.column, operator }
                      : {
                          column: entry.column,
                          operator,
                          value: "value" in entry ? entry.value : "",
                        },
                  );
                }}
              >
                {operators.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <IconButton
              label="Remove filter"
              icon={XIcon}
              onClick={() => change((v) => v.filter((_, n) => n !== i))}
            />
          </div>
          {"value" in entry && (
            <label>
              Value
              <input
                value={entry.value}
                onChange={(e) =>
                  replace(i, { ...entry, value: e.target.value })
                }
              />
            </label>
          )}
        </fieldset>
      ))}
      <button
        type="button"
        className="m-outline"
        onClick={() =>
          change((v) => [
            ...v,
            { column: columns[0] ?? "", operator: "=", value: "" },
          ])
        }
      >
        <PlusIcon size={16} />
        Add filter
      </button>
      <div className="m-footer-actions">
        <button type="button" className="m-ghost" onClick={() => apply([])}>
          Clear
        </button>
        <button type="submit" className="m-primary">
          Apply filters
        </button>
      </div>
    </form>
  );
}
function Columns({
  columns,
  initial,
  apply,
}: {
  columns: Column[];
  initial: string[];
  apply: (v: string[]) => void;
}) {
  const [hidden, change] = useState(initial);
  return (
    <>
      <Group>
        {columns.map((v) => (
          <Row
            key={v.name}
            label={v.name}
            detail={v.type}
            selected={!hidden.includes(v.name)}
            disabled={
              !hidden.includes(v.name) &&
              columns.filter((c) => !hidden.includes(c.name)).length === 1
            }
            onClick={() =>
              change((items) =>
                items.includes(v.name)
                  ? items.filter((n) => n !== v.name)
                  : [...items, v.name],
              )
            }
          />
        ))}
      </Group>
      <div className="m-footer-actions">
        <button type="button" className="m-ghost" onClick={() => change([])}>
          Show all
        </button>
        <button
          type="button"
          className="m-primary"
          onClick={() => apply(hidden)}
        >
          Done
        </button>
      </div>
    </>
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
    <>
      {info.description && <p className="m-description">{info.description}</p>}
      <Group title="Columns">
        {info.columns.map((column) => (
          <details className="m-column" key={column.name}>
            <summary>
              <span>
                {column.primary_key && <KeyRoundIcon size={14} />}
                {column.name}
              </span>
              <small>{column.type}</small>
            </summary>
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
            {column.enum_values && <p>{column.enum_values.join(", ")}</p>}
            {column.description && <p>{column.description}</p>}
          </details>
        ))}
      </Group>
      {!!info.constraints.length && (
        <Group title="Constraints">
          {info.constraints.map((v) => {
            const ref = v.references;
            return (
              <details className="m-column" key={v.name}>
                <summary>
                  {v.name}
                  <small>{v.kind}</small>
                </summary>
                <p>{v.definition}</p>
                {ref && (
                  <Row
                    label={`${ref.schema}.${ref.table}`}
                    detail={ref.columns.join(", ")}
                    arrow
                    onClick={() =>
                      ui.go({
                        kind: "table",
                        rdbId: route.rdbId,
                        branch: route.branch,
                        schema: ref.schema,
                        table: ref.table,
                      })
                    }
                  />
                )}
              </details>
            );
          })}
        </Group>
      )}
      {!!info.indexes.length && (
        <Group title="Indexes">
          {info.indexes.map((v) => (
            <details className="m-column" key={v.name}>
              <summary>{v.name}</summary>
              <p>{v.definition}</p>
            </details>
          ))}
        </Group>
      )}
      {info.view_definition && (
        <Group title="View definition">
          <pre className="m-plain">{info.view_definition}</pre>
        </Group>
      )}
    </>
  );
}

type Options = { filters: Filter[]; sort?: Sort; hidden: string[] };
export function TableScreen({ route }: { route: TableRoute }) {
  const ui = useApp();
  const source = { rdb: route.rdbId, schema: route.schema, table: route.table };
  const address = { ...source, branch: route.branch };
  const info = useRead(tableCommands.describe, address, true, "data");
  const [tab, choose] = useScreenState<"rows" | "structure">("tab", "rows");
  const [options, set] = useScreenState<Options>("table", {
    filters: [],
    hidden: [],
  });
  const { filters, sort, hidden } = options;
  const pk =
    info.data?.constraints.find((v) => v.kind === "primary key")?.columns ??
    info.data?.columns.filter((c) => c.primary_key).map((c) => c.name);
  const target = route.row;
  const missingKey = target && info.isSuccess && target.length !== pk?.length;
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

    entityLink: route.entityLink,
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
  const discussion = useDiscussion(source);
  const blocked = info.isError || (tab === "rows" && rows.isError);
  useCloseOnAccessLoss(blocked);
  const columns = info.isSuccess ? info.data.columns : [];
  const shown = columns.filter((column) => !hidden.includes(column.name));
  const key = shown.find((v) => v.primary_key);
  const visible = key ? [key, ...shown.filter((v) => v !== key)] : shown;
  const configured = !!filters.length || !!sort || !!hidden.length;
  function apply(patch: Partial<Options>) {
    ui.close();
    set((v) => ({ ...v, ...patch }));
    document.querySelector(".m-page .m-scroll")?.scrollTo(0, 0);
  }
  const refresh = () => {
    void info.refetch();
    if (tab === "rows" && info.isSuccess && !missingKey) void rows.refetch();
  };
  const openColumns = () =>
    ui.show(
      "Visible columns",
      <Columns
        columns={columns}
        initial={hidden}
        apply={(hidden) => apply({ hidden })}
      />,
    );
  const openFilters = () =>
    ui.show(
      "Filter rows",
      <Filters
        columns={columns.map((v) => v.name)}
        initial={filters}
        apply={(filters) => apply({ filters })}
      />,
    );
  const menu: MenuEntry[][] = [
    [
      {
        title: "Filter rows",
        image: "line.3.horizontal.decrease",
        run: openFilters,
        disabled: !columns.length,
      },
      {
        title: "Visible columns",
        image: "rectangle.split.3x1",
        run: openColumns,
        disabled: !columns.length,
      },
      ...(configured
        ? [
            {
              title: "Reset view",
              image: "arrow.uturn.backward",
              run: () => apply({ filters: [], sort: undefined, hidden: [] }),
            },
          ]
        : []),
    ],
    [
      ...(discussion
        ? [{ title: "Discussion", image: "bubble.left", run: discussion }]
        : []),
      { title: "Refresh", image: "arrow.clockwise", run: refresh },
    ],
  ];
  const more = () =>
    ui.show(
      "Table options",
      <Group>
        <Row
          icon={FunnelIcon}
          label="Filter rows"
          disabled={!columns.length}
          onClick={openFilters}
        />
        <Row
          icon={Columns3Icon}
          label="Visible columns"
          disabled={!columns.length}
          onClick={openColumns}
        />
        {configured && (
          <Row
            icon={XIcon}
            label="Reset view"
            onClick={() => apply({ filters: [], sort: undefined, hidden: [] })}
          />
        )}
        {discussion && (
          <Row
            icon={MessageCircleIcon}
            label="Discussion"
            onClick={discussion}
          />
        )}
        <Row
          icon={RefreshCwIcon}
          label="Refresh"
          onClick={() => {
            ui.close();
            refresh();
          }}
        />
      </Group>,
    );
  const first =
    info.isSuccess && rows.isSuccess ? rows.data.pages[0] : undefined;
  const list =
    rows.isSuccess && info.isSuccess
      ? rows.data.pages.flatMap((page) => page.rows)
      : [];
  const header = (
    <>
      <Header
        title={route.table}
        context={route.schema}
        menu={menu}
        action={
          <IconButton
            label="Table options"
            icon={EllipsisVerticalIcon}
            onClick={more}
          />
        }
      />
      <div className="m-feed-bar">
        <LineTabs
          label="Table"
          current={tab}
          options={[
            { value: "rows", label: "Rows" },
            { value: "structure", label: "Structure" },
          ]}
          select={choose}
        />
        {tab === "rows" && first && (
          <small>{describeCount(first.row_count, first.count_kind)}</small>
        )}
      </div>
      {tab === "rows" && configured && (
        <div className="m-data-tools">
          {filters.map((v, i) => (
            <button type="button" key={i} onClick={openFilters}>
              {v.column +
                " " +
                v.operator +
                ("value" in v ? ` ${v.value}` : "")}
            </button>
          ))}
          {hidden.length > 0 && (
            <button type="button" onClick={openColumns}>
              {hidden.length} hidden
            </button>
          )}
          {sort && (
            <button type="button" onClick={() => apply({ sort: undefined })}>
              {`${sort.column} ${sort.direction}`}
              <XIcon size={14} />
            </button>
          )}
        </div>
      )}
    </>
  );
  return (
    <Page header={header} className="m-table-view">
      <State query={info}>
        {tab === "structure" && info.data ? (
          <Structure info={info.data} route={route} />
        ) : missingKey ? (
          <p role="alert">This row is no longer available.</p>
        ) : (
          <State query={rows} empty={!list.length && "No rows."}>
            <table className="m-grid">
              <thead>
                <tr>
                  {visible.map((v) => (
                    <th
                      key={v.name}
                      aria-sort={
                        sort?.column === v.name
                          ? sort.direction === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        onClick={() => apply({ sort: cycleSort(sort, v.name) })}
                      >
                        {v.primary_key && <KeyRoundIcon size={13} />}
                        <span>{v.name}</span>
                        {sort?.column === v.name &&
                          (sort.direction === "asc" ? (
                            <ArrowUpIcon size={14} />
                          ) : (
                            <ArrowDownIcon size={14} />
                          ))}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.map((row, index) => (
                  <tr
                    key={
                      row.row_anchor ? JSON.stringify(row.row_anchor) : index
                    }
                  >
                    {visible.map((column) => {
                      const ref = row.references?.[column.name],
                        raw = row.values[column.name];
                      const val = displayCell(raw, ref);
                      return (
                        <td
                          key={column.name}
                          className={
                            raw === null ||
                            raw === "" ||
                            ref?.state === "restricted"
                              ? "dim"
                              : undefined
                          }
                        >
                          <button
                            type="button"
                            aria-label={`${column.name}, ${val}`}
                            onClick={() =>
                              ui.show(
                                `Row ${index + 1}`,
                                <RowSheet
                                  columns={columns}
                                  route={route}
                                  row={row}
                                />,
                                { large: true },
                              )
                            }
                          >
                            <span>{val}</span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.hasNextPage && (
              <More
                pending={rows.isFetchingNextPage}
                label="More rows"
                load={() => void rows.fetchNextPage()}
              />
            )}
          </State>
        )}
      </State>
    </Page>
  );
}
