import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CodeXmlIcon,
  LockIcon,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { reportColumns } from "./report-layout";
import { reportMeasure, useReportMeasure } from "./report-measure";
import { numericResult, resultHeading, resultText } from "./report-values";
import { tokens } from "./source";

type Ready = Extract<QueryBlockResult, { state: "ready" }>;

export function Sql({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  return (
    <pre className="fr-sql">
      <code>
        {lines.map((line, i) => {
          const indent = line.match(/^\s*/)?.[0] ?? "";
          return (
            <span key={i} className="fr-sql-line">
              <span
                aria-hidden
                className="fr-sql-number"
                style={{ width: `${String(lines.length).length}ch` }}
              >
                {i + 1}
              </span>
              <span
                style={{
                  paddingLeft: `min(var(--fr-indent-limit, 50%), ${indent.replaceAll("\t", "  ").length}ch)`,
                }}
              >
                {line.trim() ? tokens(line.slice(indent.length)) : " "}
              </span>
            </span>
          );
        })}
      </code>
    </pre>
  );
}

function FieldName({ name, shortened }: { name: string; shortened: boolean }) {
  const [open, setOpen] = useState(false);
  if (!shortened) return <span className="fr-field">{name}</span>;
  const Chevron = open ? ChevronUpIcon : ChevronDownIcon;
  const [first, last] = resultHeading(name);
  return (
    <button
      className="fr-field"
      type="button"
      aria-label={name}
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      <span>
        {first}
        {last && (
          <>
            <wbr />
            {last}
          </>
        )}
      </span>
      <Chevron aria-hidden size={14} strokeWidth={1.75} />
    </button>
  );
}

export function ResultTable({
  name,
  data,
  viewAll,
}: {
  name: string;
  data: Ready;
  viewAll?: () => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(100);
  const more = useRef<HTMLTableRowElement>(null);
  const count = viewAll ? 10 : limit;
  const rows = useMemo(() => data.rows.slice(0, count), [count, data.rows]);
  const { probe, size } = useReportMeasure();
  const { headings, starts, sizes } = useMemo(() => {
    const title = reportMeasure(size, 500, 12);
    const cell = reportMeasure(size, 400, 14);
    const headings = data.columns.map((col) => Math.ceil(title(col.name)));
    const widths = data.columns.map((col, i) => {
      const pad = size.width < 320 ? 14 : 20;
      let extent = Math.min(headings[i] ?? 0, 120);
      const numeric = numericResult(col);
      for (const row of rows) {
        const value = resultText(col, valueText(row.values[col.name] ?? null));
        extent = Math.max(
          extent,
          cell(numeric ? value.replace(/\d/g, "0") : value),
        );
        if (extent >= size.width) break;
      }
      return Math.max(48, Math.ceil(extent) + pad + (i === 0 ? 8 : 0));
    });
    return { headings, ...reportColumns(size.width, widths) };
  }, [size, data.columns, rows]);
  const key = sizes[0] ?? 0;
  const pane = size.width - key;
  const pages = starts.length;
  const pageAt = new Map(starts.map((i, page) => [i, page]));
  const move = (page: number) => {
    const el = scroll.current;
    if (!el) return;
    el.scrollLeft = page * pane;
    const direction = page === 0 ? ".fr-next" : ".fr-previous";
    const target = el.querySelector<HTMLButtonElement>(
      `${direction}[data-from="${page}"]`,
    );
    target?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const last = more.current;
    if (!last || viewAll || data.rows.length <= limit) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit((n) => n + 100);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(last);
    return () => observer.disconnect();
  }, [limit, viewAll, data]);
  return (
    <div className="fr-table" data-narrow={size.width < 320 || undefined}>
      <span aria-hidden className="fr-measure" ref={probe} />
      <div
        className="fr-table-scroll"
        ref={scroll}
        style={{ scrollPaddingInlineStart: key }}
      >
        <table
          aria-label={`${name} result`}
          aria-rowcount={data.rows.length + 1}
          style={{ width: key + pane * pages || "100%" }}
        >
          <colgroup>
            {data.columns.map((column, i) => (
              <col key={column.name} style={{ width: sizes[i] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {data.columns.map((column, i) => {
                const page = pageAt.get(i) ?? -1;
                const next = pageAt.get(i + 1) ?? -1;
                const before = page > 0;
                const after = next > 0;
                const reserved = (before ? 34 : 0) + (after ? 34 : 0);
                const padding =
                  (size.width < 320 ? 14 : 20) + (i === 0 ? 8 : 0);
                const shortened =
                  size.width > 0 &&
                  (headings[i] ?? 0) > (sizes[i] ?? 0) - reserved - padding;
                return (
                  <th
                    key={column.name}
                    scope="col"
                    aria-label={column.name}
                    data-number={numericResult(column) || undefined}
                    data-page={page >= 0 ? page : undefined}
                    data-before={before || undefined}
                    data-after={after || undefined}
                  >
                    {before && (
                      <button
                        type="button"
                        className="fr-page fr-previous"
                        data-from={page}
                        aria-label="Previous columns"
                        onClick={() => move(page - 1)}
                      >
                        <ChevronLeftIcon size={18} aria-hidden />
                      </button>
                    )}
                    <FieldName name={column.name} shortened={shortened} />
                    {after && (
                      <button
                        type="button"
                        className="fr-page fr-next"
                        data-from={next - 1}
                        aria-label="Next columns"
                        onClick={() => move(next)}
                      >
                        <ChevronRightIcon size={18} aria-hidden />
                      </button>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                key={row.key}
                ref={index === rows.length - 1 ? more : undefined}
              >
                {data.columns.map((column, i) => {
                  const raw = row.values[column.name] ?? null;
                  const value = resultText(column, valueText(raw));
                  return (
                    <td
                      title={value}
                      key={column.name}
                      data-null={raw === null || undefined}
                      data-number={numericResult(column) || undefined}
                      data-before={(pageAt.get(i) ?? 0) > 0 || undefined}
                      data-after={(pageAt.get(i + 1) ?? 0) > 0 || undefined}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {viewAll && data.rows.length > count && (
        <button type="button" className="fr-all-rows" onClick={viewAll}>
          <span>
            {count} of {data.rowCount}
            {data.truncated ? "+" : ""} rows
          </span>
          <b>
            View all
            <ChevronRightIcon size={16} aria-hidden />
          </b>
        </button>
      )}
    </div>
  );
}

export function Placeholder({
  kind,
  loading,
  denied,
  connection,
}: {
  kind: "chart" | "table" | "values";
  loading?: boolean;
  denied?: boolean;
  connection?: string;
}) {
  if (loading)
    return (
      <div
        className="fr-result-pending"
        data-kind={kind}
        role="status"
        aria-label={`Loading ${kind}`}
      >
        {kind === "table" &&
          [62, 80, 54, 72, 66].map((width) => (
            <i key={width} style={{ width: `${width}%` }} />
          ))}
      </div>
    );
  return (
    <div className="fr-no-result" data-kind={kind}>
      {denied ? (
        <>
          <span>
            <LockIcon aria-hidden size={16} strokeWidth={1.75} />
            {connection ? `No access to ${connection}` : "No access"}
          </span>
          {connection && <small>Ask a workspace admin for access.</small>}
        </>
      ) : (
        "No results"
      )}
    </div>
  );
}

export function QueryFailure({
  message,
  kind,
  name,
  posted,
  view,
}: {
  message: string;
  kind: "chart" | "table" | "values";
  name: string;
  posted?: boolean;
  view?: () => void;
}) {
  const target = kind === "values" ? "these values" : `this ${kind}`;
  return (
    <div className="fr-query-failure" role="alert">
      <CircleAlertIcon aria-hidden size={20} strokeWidth={1.75} />
      <div>
        {view ? (
          <>
            <p>Couldn't show {target}. Its query failed.</p>
            <small>
              <code>{name}</code> · {message}
            </small>
            <button type="button" className="fr-button" onClick={view}>
              <CodeXmlIcon size={16} aria-hidden />
              View query
            </button>
          </>
        ) : (
          <>
            <p>
              {posted ? "The query failed: " : "The query failed. "}
              {message}
              {posted && !/[.!?]\s*$/.test(message) && "."}
            </p>
            <small>The report's author can fix the query on desktop.</small>
          </>
        )}
      </div>
    </div>
  );
}
