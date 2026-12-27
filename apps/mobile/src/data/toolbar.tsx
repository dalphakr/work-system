import { getEntity } from "@work-system/protocol/entities";
import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  Columns3Icon,
  FunnelIcon,
  RotateCcwIcon,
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
    const fit = () => {
      el.removeAttribute("data-tight");
      el.toggleAttribute("data-tight", el.scrollWidth > el.clientWidth + 1);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el);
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
    let active = true;
    const fit = () => {
      if (!active) return;
      bar.removeAttribute("data-fit");
      const [filter, order, fields, reset] = Array.from(bar.children);
      if (!filter || !order || !fields) return;
      const style = getComputedStyle(bar);
      const room =
        bar.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const width = (button: Element) => {
        const label = button.querySelector("span");
        return label && label.scrollWidth > label.clientWidth
          ? Number.POSITIVE_INFINITY
          : button.getBoundingClientRect().width;
      };
      bar.dataset.fit = chipLayout(
        room,
        {
          filter: width(filter),
          sort: width(order),
          columns: width(fields),
          reset: reset?.getBoundingClientRect().width ?? 0,
        },
        { filter: !!condition, sort: !!sort, columns: !!hidden.length },
      );
    };
    const observer = new ResizeObserver(fit);
    observer.observe(bar);
    observer.observe(document.documentElement);
    fit();
    if (document.fonts?.status === "loading")
      void document.fonts.ready.then(fit);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [sort, condition, hidden.length, shown]);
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
  const Direction = sort?.direction === "asc" ? ArrowUpIcon : ArrowDownIcon;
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
          <span className="dr-condition">{condition || "Filter"}</span>
          {!!condition && (
            <span className="dr-filter-count">{conditions.length}</span>
          )}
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
          <span>{sort?.column ?? "Sort"}</span>
          {sort && <Direction size={14} strokeWidth={2.2} aria-hidden />}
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
          <span>
            {hidden.length ? `${shownCount}/${columns.length}` : "Columns"}
          </span>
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
            <RotateCcwIcon size={16} aria-hidden />
            <span>Reset</span>
          </button>
        )}
      </div>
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
    </div>
  );
}
