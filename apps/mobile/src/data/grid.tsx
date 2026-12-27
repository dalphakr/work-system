import type {
  OriginalRowsPage,
  OriginalTableDescription,
  ProductCellReference,
} from "@work-system/protocol/rdb-structure";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  KeyRoundIcon,
  ListTodoIcon,
  LockIcon,
  MessageCircleIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useApp } from "../workspace";
import { cycleSort, displayCell, type Sort } from "./read";
import {
  edgeFade,
  fitColumns,
  groupDigits,
  numeric,
  sortOffset,
} from "./values";

type Column = OriginalTableDescription["columns"][number];
type Row = OriginalRowsPage["rows"][number];

function shown(column: Column, row: Row) {
  const name = column.name,
    ref = row.references?.[name],
    raw = row.values[name];
  const text = displayCell(raw, ref);
  return !ref &&
    !column.primary_key &&
    !/(^|_)id$/i.test(name) &&
    numeric(column.type)
    ? groupDigits(text)
    : text;
}

function refIcon(ref?: ProductCellReference) {
  if (ref?.state === "restricted") return LockIcon;
  if (ref?.state === "visible")
    return ref.kind === "issue"
      ? ListTodoIcon
      : ref.kind === "thread"
        ? MessageCircleIcon
        : undefined;
}

function KeyValue({ text }: { text: string }) {
  if (text.length < 14) return <span>{text}</span>;
  const parts = text.split("-");
  const end = parts.length > 2 ? parts.slice(-2).join("-") : "";
  const tail =
    (end.length > 10 ? parts.at(-1) : end) ||
    Array.from(text).slice(-8).join("");
  return (
    <span className="dr-mid" title={text}>
      <span>{text.slice(0, -tail.length)}</span>
      <span>{tail}</span>
    </span>
  );
}

// Only sample the first page. Paging, live events and the sort cycle must
// not push the current column out from under a finger.
function useWidths(
  ref: RefObject<HTMLTableElement | null>,
  columns: Column[],
  first: Row[],
  cache: RefObject<Map<string, number>>,
) {
  const [widths, set] = useState<number[]>([]);
  useLayoutEffect(() => {
    const table = ref.current,
      wrap = table?.parentElement;
    if (!table || !wrap) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    let active = true;
    const update = () => {
      if (!active || !wrap.clientWidth) return;
      const style = getComputedStyle(table);
      const font = `${style.fontSize} ${style.fontFamily}`;
      const gutter = parseFloat(style.getPropertyValue("--m-gutter")) || 16;
      const measured = columns.map((c, i) => {
        const key = JSON.stringify([
          font,
          c.name,
          c.type,
          c.primary_key,
          i === 0,
        ]);
        const saved = cache.current.get(key);
        if (saved !== undefined) return saved;
        context.font = `500 ${font}`;
        let size =
          context.measureText(c.name).width + 18 + (c.primary_key ? 18 : 0);
        if (i) context.font = `400 ${font}`;
        const num = numeric(c.type);
        const cap = i ? 220 : Math.max(wrap.clientWidth * 0.45, 220);
        for (const row of first) {
          if (size >= cap) break;
          const value = shown(c, row).slice(0, 256);
          size = Math.max(
            size,
            context.measureText(num ? value.replace(/\d/g, "0") : value).width +
              (refIcon(row.references?.[c.name]) ? 18 : 0),
          );
        }
        if (first.length) cache.current.set(key, size);
        return size;
      });
      const next = fitColumns(columns, measured, wrap.clientWidth, gutter);
      set((old) =>
        old.length === next.length && old.every((w, i) => w === next[i])
          ? old
          : next,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(wrap);
    if (table.tHead) observer.observe(table.tHead);
    update();
    if (document.fonts?.status === "loading")
      void document.fonts.ready.then(() => {
        if (active) {
          cache.current.clear();
          update();
        }
      });
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [columns, first, ref, cache]);
  return widths;
}

function move(event: KeyboardEvent<HTMLButtonElement>) {
  const from = event.currentTarget;
  const tr = from.closest("tr");
  const list = tr?.parentElement;
  if (!tr || !list) return;
  let target: Element | null;
  switch (event.key) {
    case "ArrowUp":
      target = tr.previousElementSibling;
      break;
    case "ArrowDown":
      target = tr.nextElementSibling;
      break;
    case "Home":
      target = list.firstElementChild;
      break;
    case "End":
      target = list.lastElementChild;
      break;
    default:
      return;
  }
  event.preventDefault();
  const next = target?.querySelector("button");
  if (!next) return;
  from.tabIndex = -1;
  next.tabIndex = 0;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const GridRow = memo(function GridRow({
  row,
  index,
  columns,
  open,
}: {
  row: Row;
  index: number;
  columns: Column[];
  open: (index: number) => void;
}) {
  return (
    // The first cell owns the keyboard action. A tap anywhere in this row
    // opens the same record, including when the key column is pinned.
    <tr onClick={() => open(index)}>
      {columns.map((column, i) => {
        const ref = row.references?.[column.name],
          raw = row.values[column.name];
        const val = shown(column, row);
        const muted = ref ? ref.state !== "visible" : raw == null || raw === "";
        const Icon = refIcon(ref);
        const content = (
          <>
            {Icon && <Icon aria-hidden size={14} strokeWidth={2} />}
            {!i && !muted ? <KeyValue text={val} /> : <span>{val}</span>}
          </>
        );
        return (
          <td
            key={column.name}
            data-number={
              (!muted && columns.length > 1 && numeric(column.type)) ||
              undefined
            }
            data-muted={muted || undefined}
            data-ref={ref?.state === "visible" || undefined}
          >
            {i ? (
              content
            ) : (
              <button
                type="button"
                aria-label={`Row ${index + 1}. ${column.name}, ${val}. Open details`}
                tabIndex={index ? -1 : 0}
                onKeyDown={move}
              >
                {content}
              </button>
            )}
          </td>
        );
      })}
    </tr>
  );
});

export function Grid({
  name,
  columns,
  first,
  rows,
  sort,
  total,
  loading,
  change,
  open,
  children,
  scroller,
  measured,
  reveal,
}: {
  name: string;
  columns: Column[];
  first: Row[];
  rows: Row[];
  sort: Sort;
  total?: number;
  loading: boolean;
  change: (sort: Sort) => void;
  open: (index: number) => void;
  children?: ReactNode;
  scroller: RefObject<HTMLDivElement | null>;
  measured: RefObject<Map<string, number>>;
  reveal: RefObject<((column: string) => void) | null>;
}) {
  const table = useRef<HTMLTableElement>(null),
    ring = useRef<HTMLDivElement>(null);
  const widths = useWidths(table, columns, first, measured);
  // A workspace update can replace the navigation callback while all cells
  // stay identical. Keep the row props stable and use the last committed route.
  const currentOpen = useRef(open);
  useLayoutEffect(() => {
    currentOpen.current = open;
  }, [open]);
  const openRow = useCallback(
    (index: number) => currentOpen.current(index),
    [],
  );
  // Only the Sort menu calls this. Refetching, returning from a record and
  // tapping a header must never reapply a previous reveal.
  useImperativeHandle(
    reveal,
    () => (name: string) => {
      const wrap = scroller.current;
      if (!wrap) return;
      const index = columns.findIndex((c) => c.name === name);
      const next = sortOffset(widths, index, wrap.scrollLeft, wrap.clientWidth);
      if (next !== wrap.scrollLeft) wrap.scrollLeft = next;
    },
    [columns, scroller, widths],
  );
  const { screens, entryId } = useApp();
  const columnNames = JSON.stringify(columns.map((column) => column.name));
  const measuredGrid =
    !loading && widths.length > 0 && widths.length === columns.length;
  useLayoutEffect(() => {
    const wrap = scroller.current,
      el = table.current,
      mark = ring.current;
    if (!wrap || !el || !mark) return;
    // The first column stays pinned. Its measured width changes the
    // horizontal snap targets, so set it before restoring the scroll offset.
    wrap.style.scrollPaddingLeft = `${widths[0] ?? 0}px`;
    const entry = screens.get(entryId) ?? new Map<string, unknown>();
    if (measuredGrid) {
      screens.set(entryId, entry);
      const left = entry.get("grid-left");
      if (entry.get("grid-columns") === columnNames && typeof left === "number")
        wrap.scrollLeft = left;
    }
    function remember() {
      if (!wrap || !measuredGrid || wrap.scrollWidth <= wrap.clientWidth)
        return;
      entry.set("grid-columns", columnNames);
      entry.set("grid-left", wrap.scrollLeft);
    }
    let lastEdge = -1;
    const position = () => {
      const edge = wrap.scrollLeft + wrap.clientWidth;
      if (edge !== lastEdge) {
        lastEdge = edge;
        const fade = edgeFade(widths, edge);
        wrap.toggleAttribute("data-x", wrap.scrollLeft > 1);
        wrap.toggleAttribute("data-more", fade > 0);
        wrap.style.setProperty("--dr-fade", `${fade}px`);
      }
      const focused = document.activeElement;
      const row = focused?.closest("tbody tr");
      if (!row || !el.contains(row)) {
        mark.hidden = true;
        return;
      }
      const br = wrap.getBoundingClientRect(),
        fr = row.getBoundingClientRect();
      const top = Math.max(
        fr.top,
        el.tHead?.getBoundingClientRect().bottom ?? br.top,
      );
      const height = Math.min(fr.bottom, br.bottom) - top;
      mark.hidden = height < 8;
      mark.style.top = `${top - br.top + wrap.scrollTop - wrap.clientTop}px`;
      mark.style.left = `${wrap.scrollLeft + 8}px`;
      mark.style.width = `${wrap.clientWidth - 16}px`;
      mark.style.height = `${height}px`;
    };
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(wrap);
    wrap.addEventListener("scroll", remember, { passive: true });
    wrap.addEventListener("scroll", position, { passive: true });
    wrap.addEventListener("focusin", position);
    wrap.addEventListener("focusout", position);
    position();
    return () => {
      remember();
      observer.disconnect();
      wrap.removeEventListener("scroll", remember);
      wrap.style.removeProperty("scroll-padding-left");
      wrap.style.removeProperty("--dr-fade");
      wrap.removeAttribute("data-x");
      wrap.removeAttribute("data-more");
      wrap.removeEventListener("scroll", position);
      wrap.removeEventListener("focusin", position);
      wrap.removeEventListener("focusout", position);
    };
  }, [scroller, widths, measuredGrid, columnNames, entryId, screens]);
  return (
    <>
      <table
        className="dr-grid"
        ref={table}
        aria-label={`${name} rows`}
        aria-rowcount={total === undefined ? -1 : total + 1}
        style={{ width: widths.reduce((a, b) => a + b, 0) || "100%" }}
      >
        <colgroup>
          {columns.map((c, i) => (
            <col key={c.name} style={{ width: widths[i] }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) => {
              const order =
                c.name === sort?.column
                  ? sort.direction === "asc"
                    ? "ascending"
                    : "descending"
                  : "none";
              const Icon = order === "ascending" ? ArrowUpIcon : ArrowDownIcon;
              return (
                <th
                  scope="col"
                  key={c.name}
                  aria-sort={order}
                  data-number={
                    (columns.length > 1 && numeric(c.type)) || undefined
                  }
                >
                  <button
                    type="button"
                    aria-disabled={loading || !rows.length || undefined}
                    aria-label={
                      c.name +
                      (order === "none" ? "" : `, sorted ${order}`) +
                      ". Sort"
                    }
                    onClick={() => {
                      if (!loading && rows.length)
                        change(cycleSort(sort, c.name));
                    }}
                  >
                    {c.primary_key && (
                      <KeyRoundIcon size={14} strokeWidth={2} aria-hidden />
                    )}
                    <span>{c.name}</span>
                    {order !== "none" && (
                      <Icon size={14} strokeWidth={2.2} aria-hidden />
                    )}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        {loading ? (
          <tbody aria-label="Loading rows" aria-busy="true">
            {Array.from({ length: 12 }, (_, i) => (
              <tr key={i} aria-hidden>
                {columns.map((c, j) => (
                  <td key={c.name} data-number={numeric(c.type) || undefined}>
                    <i
                      className="dr-skelbar"
                      style={{ width: `${46 + ((i * 7 + j * 11) % 40)}%` }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ) : (
          <tbody>
            {rows.map((row, i) => (
              <GridRow
                key={row.row_anchor ? JSON.stringify(row.row_anchor) : i}
                row={row}
                index={i}
                columns={columns}
                open={openRow}
              />
            ))}
          </tbody>
        )}
      </table>
      {children}
      <div className="dr-ring" ref={ring} aria-hidden hidden />
    </>
  );
}
