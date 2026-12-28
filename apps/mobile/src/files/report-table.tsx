import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CodeXmlIcon,
  LockIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { numericResult, resultHeading, resultText } from "./report-values";
import { tokens } from "./source";

type Ready = Extract<QueryBlockResult, { state: "ready" }>;

export function Sql({ text }: { text: string }) {
  return (
    <pre className="fr-sql">
      <code>
        {text.split("\n").map((line, i) => {
          const indent = line.match(/^\s*/)?.[0].length ?? 0;
          return (
            <span key={i} style={{ paddingLeft: `min(50%, ${indent + 2}ch)` }}>
              {line ? tokens(line.slice(indent)) : " "}
            </span>
          );
        })}
      </code>
    </pre>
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
  const rows = data.rows.slice(0, count);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    function sync() {
      if (!el) return;
      el.toggleAttribute("data-x", el.scrollLeft > 0);
      el.toggleAttribute(
        "data-more",
        el.scrollWidth - el.scrollLeft - el.clientWidth > 1,
      );
    }
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", sync);
    };
  }, []);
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
    <div className="fr-table">
      <div className="fr-table-scroll" ref={scroll}>
        <table
          aria-label={`${name} result`}
          aria-rowcount={data.rows.length + 1}
        >
          <thead>
            <tr>
              {data.columns.map((column) => {
                const [first, last] = resultHeading(column.name);
                return (
                  <th
                    key={column.name}
                    scope="col"
                    aria-label={column.name}
                    data-number={numericResult(column) || undefined}
                  >
                    {first}
                    {last && (
                      <>
                        <br />
                        {last}
                      </>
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
                {data.columns.map((column) => {
                  const raw = row.values[column.name] ?? null;
                  const value = resultText(column, valueText(raw));
                  return (
                    <td
                      title={value}
                      key={column.name}
                      data-null={raw === null || undefined}
                      data-number={numericResult(column) || undefined}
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
  view,
}: {
  message: string;
  kind: "chart" | "table" | "values";
  name: string;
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
            <p>The query failed. {message}</p>
            <small>The report's author can fix the query on desktop.</small>
          </>
        )}
      </div>
    </div>
  );
}
