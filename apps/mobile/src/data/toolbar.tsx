import { getEntity } from "@work-system/protocol/entities";
import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  Columns3Icon,
  FunnelIcon,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useAppleContext } from "../ios";
import type { Route } from "../navigation";
import { useApp, useRead } from "../workspace";
import { displayCell, type Filter, filterLabel, type Sort } from "./read";
import { type MenuItem, MenuRows } from "./reader";
import { chipLayout } from "./values";

export type Options = {
  filters: Filter[];
  sort?: Sort;
  hidden: string[];
  linked?: boolean;
};

export function TableTabs({
  current,
  choose,
  count,
  children,
}: {
  current: "rows" | "structure";
  choose: (tab: "rows" | "structure") => void;
  count?: string;
  children?: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const tabs = el.querySelector('[role="tablist"]');
    const total = el.querySelector("small");
    if (!tabs || !total) {
      el.removeAttribute("data-tight");
      return;
    }
    const fit = () => {
      const style = getComputedStyle(el);
      const needed =
        tabs.getBoundingClientRect().width +
        total.getBoundingClientRect().width +
        parseFloat(style.paddingLeft) +
        parseFloat(style.paddingRight) +
        parseFloat(style.columnGap);
      el.toggleAttribute("data-tight", needed > el.clientWidth);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    observer.observe(tabs);
    observer.observe(total);
    fit();
    return () => observer.disconnect();
  }, [count]);
  return (
    <div className="dr-head">
      <div ref={bar} className="dr-tabs">
        <div role="tablist" aria-label="Table">
          {(["rows", "structure"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={current === tab}
              onClick={() => choose(tab)}
              onKeyDown={(e) => {
                if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key))
                  return;
                e.preventDefault();
                const el = e.currentTarget.parentElement;
                const next =
                  e.key === "Home" || (e.key !== "End" && tab === "structure")
                    ? "rows"
                    : "structure";
                el?.querySelectorAll("button")[
                  next === "rows" ? 0 : 1
                ]?.focus();
                choose(next);
              }}
            >
              <span>{tab === "rows" ? "Rows" : "Structure"}</span>
            </button>
          ))}
        </div>
        {count && <small>{count}</small>}
      </div>
      {children}
      {count && <small>{count}</small>}
    </div>
  );
}

type ToolbarProps = {
  options: Options;
  columns: OriginalTableDescription["columns"];
  disabled: boolean;
  hasRows: boolean;
  count?: string;
  apply: (patch: Partial<Options>) => void;
  edit: (view: "filter" | "columns") => void;
};
type Entity = NonNullable<Extract<Route, { kind: "table" }>["entityLink"]> & {
  rdb: string;
  branch?: string;
};

export function Toolbar({
  entity,
  ...props
}: ToolbarProps & { entity?: Entity }) {
  return entity ? (
    <LinkedToolbar {...props} entity={entity} />
  ) : (
    <Controls {...props} />
  );
}

function LinkedToolbar({
  entity,
  ...props
}: ToolbarProps & { entity: Entity }) {
  // Reuse the entity reader's scoped result. Never infer a foreign key
  // from the first matching row or expose a raw key from a deep link.
  const result = useRead(
    getEntity,
    { ...entity, includeManualLinks: true },
    true,
    "data",
  );
  const detail =
    result.isSuccess && result.data.state === "ready" ? result.data : undefined;
  const column = detail?.entity.label_column;
  const row = detail?.row;
  const label =
    column && row
      ? displayCell(row.values[column], row.references?.[column])
      : undefined;
  const linked = label ? `${entity.entity} = ${label}` : entity.entity;
  return <Controls {...props} linked={linked} />;
}

function Controls({
  options,
  columns,
  disabled,
  hasRows,
  count,
  linked,
  apply,
  edit,
}: ToolbarProps & { linked?: string }) {
  const ui = useApp();
  const { sort, filters, hidden } = options;
  const conditions = filters.map((filter) => filterLabel(filter));
  if (linked) conditions.unshift(linked);
  const condition = conditions.join(", ");
  const empty = !hasRows && !condition;
  const shownCount = columns.length - hidden.length;
  const shown = `${shownCount} of ${columns.length}`;
  const configured = !!(sort || condition || hidden.length);
  const chips = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = chips.current;
    if (!bar) return;
    const fit = () => {
      const scale =
        parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
      bar.dataset.fit = chipLayout(bar.clientWidth, scale, configured);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(bar);
    const label = bar.closest(".dr-head")?.querySelector('[role="tab"] span');
    if (label) observer.observe(label);
    fit();
    return () => observer.disconnect();
  }, [configured]);
  const items: MenuItem[][] = [
    [
      {
        title: "Default order",
        selected: !sort,
        run: () => apply({ sort: undefined }),
      },
      ...columns.map(({ name }) => ({
        title: name,
        selected: sort?.column === name,
        run: () =>
          apply({
            sort: {
              column: name,
              direction: sort?.column === name ? sort.direction : "asc",
            },
          }),
      })),
    ],
    (["asc", "desc"] as const).map((direction) => ({
      title: direction === "asc" ? "Ascending" : "Descending",
      icon: direction === "asc" ? ArrowUpIcon : ArrowDownIcon,
      image: direction === "asc" ? "arrow.up" : "arrow.down",
      disabled: !sort,
      selected: sort?.direction === direction,
      run: () => {
        if (sort) apply({ sort: { ...sort, direction } });
      },
    })),
  ];
  const menu = useAppleContext("Sort rows", items);
  return (
    <div className="dr-tools" role="toolbar" aria-label="Table view">
      <div className="dr-chips" ref={chips}>
        <button
          className="dr-chip dr-funnel"
          type="button"
          disabled={disabled || empty}
          data-active={!!condition || undefined}
          aria-label={condition ? `Filters: ${condition}` : "Filter rows"}
          onClick={() => edit("filter")}
        >
          <FunnelIcon size={16} aria-hidden />
          <span>Filter</span>
        </button>
        <button
          type="button"
          className="dr-chip dr-sort"
          data-active={!!sort || undefined}
          aria-label={
            sort
              ? `Sorted by ${sort.column}, ${sort.direction === "asc" ? "ascending" : "descending"}`
              : "Sort rows"
          }
          disabled={disabled || empty}
          data-apple-trigger={menu.token}
          onClick={(e) =>
            menu.token
              ? menu.present(e.currentTarget)
              : ui.show("Sort rows", <MenuRows groups={items} />)
          }
        >
          <ArrowUpDownIcon size={16} aria-hidden />
          <span>Sort</span>
          <ChevronDownIcon size={16} aria-hidden />
        </button>
        <button
          className="dr-chip dr-fields"
          type="button"
          disabled={disabled}
          data-active={!!hidden.length || undefined}
          aria-label={
            hidden.length ? `${shown} columns shown` : "Visible columns"
          }
          onClick={() => edit("columns")}
        >
          <Columns3Icon size={16} aria-hidden />
          <span>Columns</span>
        </button>
        {configured && (
          <button
            type="button"
            className="dr-button small dr-reset"
            aria-label="Reset view"
            onClick={() =>
              apply({ sort: undefined, hidden: [], filters: [], linked: false })
            }
          >
            <span>Reset</span>
          </button>
        )}
        {!configured && count && (
          <small className="dr-count" aria-hidden="true">
            {count}
          </small>
        )}
      </div>
      {configured && (
        <div className="dr-chip-summary" aria-hidden="true">
          {count && <span className="dr-count">{count}</span>}
          {conditions.map((value, i) => (
            <span className="dr-filter-summary" key={i}>
              {value}
            </span>
          ))}
          {sort && (
            <span className="dr-sort-summary">
              {sort.column} {sort.direction === "asc" ? "↑" : "↓"}
            </span>
          )}
          {!!hidden.length && (
            <span className="dr-fields-summary">{shown} columns</span>
          )}
        </div>
      )}
    </div>
  );
}
