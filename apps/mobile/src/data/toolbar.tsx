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
import { useApp } from "../workspace";
import type { Filter, Sort } from "./read";
import { type MenuItem, MenuRows } from "./reader";

export type Options = { filters: Filter[]; sort?: Sort; hidden: string[] };
const filterLabel = (f: Filter) =>
  [f.column, f.operator, ...("value" in f ? [f.value] : [])].join(" ");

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

export function Toolbar({
  options,
  columns,
  disabled,
  empty,
  apply,
  edit,
}: {
  options: Options;
  columns: OriginalTableDescription["columns"];
  disabled: boolean;
  empty: boolean;
  apply: (patch: Partial<Options>) => void;
  edit: (view: "filter" | "columns") => void;
}) {
  const ui = useApp();
  const { sort, filters, hidden } = options;
  const configured = !!(sort || filters.length || hidden.length);
  const chips = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = chips.current;
    if (!bar) return;
    let active = true;
    const fit = () => {
      if (!active) return;
      bar.removeAttribute("data-icon-only");
      if (!configured && bar.scrollWidth > bar.clientWidth) {
        bar.setAttribute("data-icon-only", "");
      }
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
  const Direction = sort?.direction === "asc" ? ArrowUpIcon : ArrowDownIcon;
  const condition = filters.map(filterLabel).join(", ");
  const shown = `${columns.length - hidden.length} of ${columns.length} columns`;
  return (
    <div className="dr-tools" role="toolbar" aria-label="Table view">
      <div className="dr-chips" ref={chips}>
        <button
          className="dr-chip"
          type="button"
          disabled={disabled || empty}
          aria-label={condition ? `Filters: ${condition}` : "Filter rows"}
          onClick={() => edit("filter")}
        >
          <FunnelIcon size={16} aria-hidden />
          <span>{condition || "Filter"}</span>
        </button>
        <button
          type="button"
          className="dr-chip"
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
          className="dr-chip"
          type="button"
          disabled={disabled}
          aria-label={hidden.length ? `${shown} shown` : "Visible columns"}
          onClick={() => edit("columns")}
        >
          <Columns3Icon size={16} aria-hidden />
          <span>{hidden.length ? shown : "Columns"}</span>
        </button>
        {configured && (
          <button
            type="button"
            className="dr-button small"
            onClick={() => apply({ sort: undefined, hidden: [], filters: [] })}
          >
            Reset view
          </button>
        )}
      </div>
    </div>
  );
}
