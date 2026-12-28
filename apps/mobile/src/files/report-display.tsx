import {
  buildDocumentQueryChart,
  type DocumentQueryBigValue,
  type DocumentQueryChart,
  DocumentQueryInlineResult,
} from "@work-system/markdown";
import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import { EvidenceChartPlot } from "@work-system/ui/patterns/structured-data/evidence-components";
import { CodeXmlIcon, FunnelIcon, LockIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import type { MenuItem } from "../data/reader";
import { appleUI } from "../native";
import { useHold } from "../press";
import { ReportBars } from "./report-bars";
import { QueryCard, type QueryInfo, useReportMenu } from "./report-screen";
import { Placeholder, QueryFailure, ResultTable } from "./report-table";
import { resultText } from "./report-values";

export type Display =
  | { kind: "query" }
  | { kind: "table" }
  | { kind: "inline"; column: string }
  | { kind: "big"; value: DocumentQueryBigValue }
  | { kind: "chart"; chart: DocumentQueryChart };

function ContextArea({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions: MenuItem[];
  children: ReactNode;
}) {
  const menu = useReportMenu(title, [actions], subtitle);
  const hold = useHold(() => {
    const source = trigger.current;
    if (source) menu.open(source);
  }, "a,button,textarea,input,select");
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div
      className="fr-context"
      data-apple-menu={menu.token}
      {...(appleUI ? {} : hold)}
    >
      {children}
      <button
        ref={trigger}
        type="button"
        className="fr-context-trigger"
        aria-label={`${title} actions`}
        data-context-control={menu.token}
        onClick={(e) => menu.open(e.currentTarget)}
      />
    </div>
  );
}

function ScopeNote({ filters }: { filters: string[] }) {
  const note = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = note.current;
    const card = el?.parentElement;
    if (!el || !card?.classList.contains("fr-value")) return;
    // Markdown renders consecutive cards independently. Only combine notes
    // when the adjacent cards actually depend on the same choices.
    const previous = card.previousElementSibling;
    el.toggleAttribute(
      "data-repeated",
      previous?.classList.contains("fr-value") &&
        previous.querySelector(".fr-scope")?.textContent === el.textContent,
    );
  });
  if (!filters.length) return null;
  return (
    <small ref={note} className="fr-scope">
      <FunnelIcon size={12} strokeWidth={1.75} aria-hidden />
      {filters.join(" · ")}
    </small>
  );
}

export function ValueCard({
  label,
  value,
  actions,
  name,
  filters,
}: {
  label: string;
  value?: string;
  actions: MenuItem[];
  name: string;
  filters?: string[];
}) {
  return (
    <div className="fr-value" data-slot="evidence-component">
      {filters && <ScopeNote filters={filters} />}
      <ContextArea title={label} subtitle={name} actions={actions}>
        <span>{label}</span>
        {value === undefined ? (
          <i role="status" aria-label="Loading value" />
        ) : (
          <strong title={value}>{value}</strong>
        )}
      </ContextArea>
    </div>
  );
}

export function ReportDisplay({
  info,
  view,
  display,
  filters,
  report,
}: {
  info: QueryInfo;
  view: () => void;
  display: Display;
  filters: string[];
  report: boolean;
}) {
  const { block, result } = info;
  const { name } = block;
  const actions: MenuItem[] = [
    {
      title: "Refresh",
      icon: RefreshCwIcon,
      image: "arrow.clockwise",
      run: info.refresh,
    },
    {
      title: "View query",
      subtitle: display.kind === "chart" ? name : undefined,
      code: display.kind === "chart",
      icon: CodeXmlIcon,
      image: "chevron.left.forwardslash.chevron.right",
      run: view,
    },
  ];
  const spec = display.kind === "chart" ? display.chart : undefined;
  const chart = useMemo(
    () =>
      spec && result.state === "ready"
        ? buildDocumentQueryChart(result, spec)
        : undefined,
    [result, spec],
  );
  if (display.kind === "query") return <QueryCard info={info} view={view} />;
  const ready = result.state === "ready" ? result : undefined;
  if (display.kind === "inline") {
    if (report && result.state === "no-access")
      return (
        <span data-document-query-value="no-access">
          <span aria-hidden>—</span>
          <span className="sr-only">No access</span>
        </span>
      );
    const column = ready?.columns.find((c) => c.name === display.column);
    const cell = ready?.rows[0]?.values[display.column];
    if (column && ready?.rowCount === 1 && cell != null)
      return (
        <span data-document-query-value="ready" className="fr-inline-value">
          {resultText(column, valueText(cell))}
        </span>
      );
    return (
      <DocumentQueryInlineResult result={result} column={display.column} />
    );
  }
  const kind = display.kind === "big" ? "values" : display.kind;
  const failure = (message: string) => (
    <QueryFailure name={name} kind={kind} message={message} view={view} />
  );
  function body() {
    if (result.state === "no-access") {
      if (report && display.kind === "big")
        return (
          <div className="fr-value" data-slot="evidence-component">
            <div className="fr-context">
              <span>{display.value.title ?? display.value.value}</span>
              <small className="fr-value-denied">
                <LockIcon size={14} strokeWidth={1.75} aria-hidden />
                No access
              </small>
            </div>
          </div>
        );
      return (
        <Placeholder
          kind={kind}
          denied
          connection={report ? undefined : block.connection}
        />
      );
    }
    if (result.state === "error") return failure(result.message);
    if (result.state === "read-only")
      return failure("Queries in documents are read-only.");
    if (result.state === "disconnected")
      return failure("The database is disconnected.");
    if (ready && !ready.rowCount) return <Placeholder kind={kind} />;
    if (display.kind === "big") {
      const { value, title } = display.value;
      const column = ready?.columns.find((c) => c.name === value);
      if (ready && !column) return failure(`Column not found: ${value}`);
      if (ready && ready.rowCount !== 1)
        return failure("Big value requires a single result row.");
      const raw = ready?.rows[0]?.values[value] ?? null;
      return (
        <ValueCard
          label={title ?? value}
          filters={report ? filters : undefined}
          name={name}
          actions={actions}
          value={column ? resultText(column, valueText(raw)) : undefined}
        />
      );
    }
    if (!ready) return <Placeholder kind={kind} loading />;
    if (display.kind === "chart" && chart) {
      if (chart.status.state === "error") return failure(chart.status.title);
      if (chart.status.state !== "ready") return <Placeholder kind="chart" />;
      return (
        <ContextArea title={display.chart.title || name} actions={actions}>
          <div data-slot="evidence-component">
            {display.chart.type === "bar" ? (
              <ReportBars
                chart={chart}
                result={ready}
                title={display.chart.title}
              />
            ) : (
              <EvidenceChartPlot
                {...chart}
                type={display.chart.type}
                title={report ? undefined : display.chart.title}
              />
            )}
          </div>
        </ContextArea>
      );
    }
    return (
      <ContextArea
        actions={actions}
        title={name}
        subtitle={info.database ?? ""}
      >
        <ResultTable name={name} data={ready} viewAll={view} />
      </ContextArea>
    );
  }
  const output = body();
  if (kind === "values") return output;
  if (kind === "chart" && display.kind === "chart") {
    if (report || display.chart.type === "bar")
      return (
        <figure className="fr-result-chart">
          {(display.chart.title ||
            (report && result.state !== "no-access" && filters.length > 0)) && (
            <figcaption>
              {report && result.state !== "no-access" && (
                <ScopeNote filters={filters} />
              )}
              {display.chart.title}
            </figcaption>
          )}
          {output}
        </figure>
      );
    if (chart?.status.state === "ready") return output;
    return (
      <div className="fr-result-chart">
        {display.chart.title && <b>{display.chart.title}</b>}
        {output}
      </div>
    );
  }
  return (
    <div className="fr-result-table">
      {result.state !== "no-access" && <ScopeNote filters={filters} />}
      {output}
    </div>
  );
}
