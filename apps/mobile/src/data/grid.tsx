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
  alignColumnStops,
  baselineOffsets,
  edgeFade,
  fitColumns,
  groupDigits,
  keyLines,
  keyParts,
  labelFit,
  nameParts,
  numeric,
  sortOffset,
  textLabel,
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

type KeyLayout = (value: string) => ReturnType<typeof keyLines>;

function KeyValue({
  text,
  layout,
  parts,
}: {
  text: string;
  layout?: KeyLayout;
  parts?: ReturnType<typeof keyParts>;
}) {
  const lines = parts ?? layout?.(text);
  if (lines)
    return (
      <span className="dr-key-lines" title={text}>
        <span>{lines.prefix}</span>
        <span>
          {lines.suffix}
          {parts && <Baseline />}
        </span>
      </span>
    );
  if (text.length < 14) return <span>{text}</span>;
  const tokens = text.split("-");
  const end = tokens.length > 2 ? tokens.slice(-2).join("-") : "";
  const tail =
    (end.length > 10 ? tokens.at(-1) : end) ||
    Array.from(text).slice(-8).join("");
  return (
    <span className="dr-mid" title={text}>
      <span>{text.slice(0, -tail.length)}</span>
      <span>{tail}</span>
    </span>
  );
}

function Baseline() {
  return <span className="dr-baseline" aria-hidden />;
}

function PairedName({ text }: { text: string }) {
  const parts = nameParts(text);
  if (!parts) return <span>{text}</span>;
  return (
    <span className="dr-name-lines" aria-hidden>
      <span>{parts.qualifier}</span>
      <span>
        <Baseline />
        {parts.name}
      </span>
    </span>
  );
}

// Each marker is relative to its own unshifted content box. Moving that
// box in normal flow reserves room for all lines, including offscreen cells.
// Read the whole page before writing margins. No work is needed on pan.
function baseline(box: HTMLElement | null) {
  const marker = box?.querySelector(".dr-baseline");
  if (!box || !marker) return;
  return marker.getBoundingClientRect().top - box.getBoundingClientRect().top;
}

function alignPairs(table: HTMLTableElement) {
  const shifts = new Map<HTMLElement, number>();
  for (const row of table.querySelectorAll("tr[data-pair]")) {
    const key = row.querySelector<HTMLElement>(".dr-key-lines");
    const at = baseline(key);
    if (!key || at === undefined) continue;
    const name = row.querySelector<HTMLElement>(".dr-name-lines");
    const next = row.querySelector<HTMLElement>(".dr-next-label");
    const offsets = baselineOffsets(at, baseline(name), baseline(next));
    shifts.set(key, offsets.key);
    if (name) shifts.set(name, offsets.name);
    if (next) shifts.set(next, offsets.next);
  }
  for (const [box, shift] of shifts) {
    const margin = `${shift}px`;
    if (box.style.getPropertyValue("--dr-shift") !== margin)
      box.style.setProperty("--dr-shift", margin);
  }
}

// Only sample the first page. Paging, live events and the sort cycle must
// not push the current column out from under a finger.
function useWidths(
  ref: RefObject<HTMLTableElement | null>,
  columns: Column[],
  first: Row[],
  cache: Map<string, number>,
) {
  const [layout, set] = useState<{
    widths: number[];
    font?: string;
    keySize?: number;
    keyLayout?: KeyLayout;
    paired?: boolean;
    compact?: boolean;
  }>({ widths: [] });
  useLayoutEffect(() => {
    const table = ref.current,
      wrap = table?.closest<HTMLDivElement>(".m-scroll");
    if (!table || !wrap) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    let active = true;
    const update = (fontsChanged = false) => {
      if (!active || !wrap.clientWidth) return;
      const style = getComputedStyle(table);
      const font = `${style.fontSize} ${style.fontFamily}`;
      const fontSize = parseFloat(style.fontSize);
      const large = fontSize >= 21;
      const iconSpace = fontSize + 4;
      const viewport = wrap.clientWidth;
      const keySize = Math.min(fontSize, viewport < 360 ? 24 : 28);
      const gutter = parseFloat(style.getPropertyValue("--m-gutter")) || 16;
      const measured = columns.map((c, i) => {
        const key = JSON.stringify([
          font,
          c.name,
          c.type,
          c.primary_key,
          i === 0,
        ]);
        const saved = cache.get(key);
        if (saved !== undefined) return saved;
        context.font = `500 ${font}`;
        let size =
          context.measureText(c.name).width +
          iconSpace * (c.primary_key ? 2 : 1);
        if (i) context.font = `400 ${font}`;
        const num = numeric(c.type);
        const cap = i ? 220 : Math.max(viewport * (large ? 0.55 : 0.45), 220);
        for (const row of first) {
          if (size >= cap) break;
          const value = shown(c, row).slice(0, 256);
          size = Math.max(
            size,
            context.measureText(num ? value.replace(/\d/g, "0") : value).width +
              (refIcon(row.references?.[c.name]) ? iconSpace : 0),
          );
        }
        if (first.length) cache.set(key, size);
        return size;
      });
      const keyFont = `500 ${keySize}px ${style.fontFamily}`;
      const prefixFont = `500 ${(fontSize * 12) / 14}px ${style.fontFamily}`;
      const measure = (face: string) => (value: string) => {
        context.font = face;
        return context.measureText(value).width;
      };
      const pair = measure(keyFont),
        prefix = measure(prefixFont);
      const fit = labelFit(
        columns,
        first,
        viewport,
        gutter,
        large,
        pair,
        prefix,
      );
      const preferred = fitColumns(
        columns,
        measured,
        viewport,
        gutter,
        large,
        fit?.width,
      );
      const widths = alignColumnStops(columns, preferred, viewport);
      const room =
        (widths[0] ?? 0) - gutter - (columns.length === 1 ? gutter : 12);
      const keyLayout: KeyLayout = (value) =>
        keyLines(value, room, pair, prefix);
      set((old) =>
        !fontsChanged &&
        old.paired === !!fit &&
        old.compact === fit?.compact &&
        old.font === font &&
        old.keySize === keySize &&
        old.widths.length === widths.length &&
        old.widths.every((w, i) => w === widths[i])
          ? old
          : {
              widths,
              font,
              keySize,
              paired: !!fit,
              compact: fit?.compact,
              keyLayout: large ? keyLayout : undefined,
            },
      );
    };
    const observer = new ResizeObserver(() => update());
    observer.observe(wrap);
    const label = table.querySelector("th span");
    if (label) observer.observe(label);
    if (table.tHead) observer.observe(table.tHead);
    update();
    const loaded = () => {
      cache.clear();
      update(true);
    };
    document.fonts?.addEventListener("loadingdone", loaded);
    return () => {
      document.fonts?.removeEventListener("loadingdone", loaded);
      active = false;
      observer.disconnect();
    };
  }, [columns, first, ref, cache]);
  return layout;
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
  keyLayout,
  paired,
  open,
}: {
  row: Row;
  keyLayout?: KeyLayout;
  paired?: boolean;
  index: number;
  columns: Column[];
  open: (index: number) => void;
}) {
  const key = columns[0];
  const parts =
    paired && key && !row.references?.[key.name]
      ? keyParts(row.values[key.name] ?? "")
      : undefined;
  return (
    // The first cell owns the keyboard action. A tap anywhere in this row
    // opens the same record, including when the key column is pinned.
    <tr data-pair={!!parts || undefined} onClick={() => open(index)}>
      {columns.map((column, i) => {
        const ref = row.references?.[column.name],
          raw = row.values[column.name];
        const val = shown(column, row);
        const muted = ref ? ref.state !== "visible" : raw == null || raw === "";
        const Icon = refIcon(ref);
        const name = !!parts && i === 1 && !ref && !muted;
        const next = !!parts && i === 2 && !ref && !muted && textLabel(column);
        const content = (
          <>
            {Icon && <Icon aria-hidden size={14} strokeWidth={2} />}
            {!i && !muted ? (
              <KeyValue
                text={val}
                layout={ref ? undefined : keyLayout}
                parts={parts}
              />
            ) : name ? (
              <PairedName text={val} />
            ) : next ? (
              <span className="dr-next-label">
                <Baseline />
                {val}
              </span>
            ) : (
              <span>{val}</span>
            )}
          </>
        );
        return (
          <td
            key={column.name}
            data-name={name || undefined}
            aria-label={name ? val : undefined}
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
  measured: Map<string, number>;
  reveal: RefObject<((column: string) => void) | null>;
}) {
  const table = useRef<HTMLTableElement>(null),
    ring = useRef<HTMLDivElement>(null);
  const layout = useWidths(table, columns, first, measured);
  const { widths, keyLayout, paired, compact } = layout;
  useLayoutEffect(() => {
    if (table.current && layout.paired && rows.length && columns.length > 1)
      alignPairs(table.current);
  }, [layout, rows, columns]);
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
    const el = table.current,
      wrap = el?.closest<HTMLDivElement>(".m-scroll"),
      mark = ring.current;
    if (!wrap || !el || !mark) return;
    // The first column stays pinned. Its measured width changes the
    // horizontal snap targets, so set it before restoring the scroll offset.
    wrap.style.scrollPaddingLeft = `${widths[0] ?? 0}px`;
    const entry = screens.get(entryId) ?? new Map<string, unknown>();
    if (measuredGrid) {
      screens.set(entryId, entry);
      const left = entry.get("grid-left");
      // A skeleton can fit several columns that move when the first page
      // arrives. Do not let WebKit carry its last snap into a new visit.
      wrap.scrollLeft =
        entry.get("grid-columns") === columnNames && typeof left === "number"
          ? left
          : 0;
      wrap.setAttribute("data-grid-ready", "");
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
        // Scroll offsets are fractional on scaled displays, but both widths
        // are rounded to CSS pixels. Use the same tolerance at either edge.
        wrap.toggleAttribute("data-more", edge < wrap.scrollWidth - 1);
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
      wrap.removeAttribute("data-grid-ready");
      wrap.removeAttribute("data-x");
      wrap.removeAttribute("data-more");
      wrap.removeEventListener("scroll", position);
      wrap.removeEventListener("focusin", position);
      wrap.removeEventListener("focusout", position);
    };
  }, [widths, measuredGrid, columnNames, entryId, screens]);
  return (
    <>
      <div
        className="dr-grid-frame"
        style={{
          width: widths.reduce((sum, width) => sum + width, 0) || "100%",
        }}
      >
        <table
          className="dr-grid"
          data-paired={paired || undefined}
          data-compact-name={compact || undefined}
          ref={table}
          aria-label={`${name} rows`}
          aria-rowcount={total === undefined ? -1 : total + 1}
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
                const Icon =
                  order === "ascending" ? ArrowUpIcon : ArrowDownIcon;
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
                  keyLayout={keyLayout}
                  paired={paired}
                  open={openRow}
                />
              ))}
            </tbody>
          )}
        </table>
        <div className="dr-grid-edge" aria-hidden />
      </div>
      {children}
      <div className="dr-ring" ref={ring} aria-hidden hidden />
    </>
  );
}
