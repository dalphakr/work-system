import {
  buildDocumentQueryChart,
  type DocumentQueryBigValue,
  type DocumentQueryChart,
  DocumentQueryInlineResult,
} from "@work-system/markdown";
import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import { EvidenceChart } from "@work-system/ui/patterns/structured-data/evidence-components";
import { CodeXmlIcon, FunnelIcon, RotateCwIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import type { MenuItem } from "../data/reader";
import { appleUI } from "../native";
import { useHold } from "../press";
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
  subtitle: string;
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
        data-apple-trigger={menu.token}
        onClick={(e) => menu.open(e.currentTarget)}
      />
    </div>
  );
}

export function ValueCard({
  label,
  value,
  actions,
  name,
}: {
  label: string;
  value?: string;
  actions: MenuItem[];
  name: string;
}) {
  return (
    <div className="fr-value" data-slot="evidence-component">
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
}: {
  info: QueryInfo;
  view: () => void;
  display: Display;
  filters: string[];
}) {
  const { block, result } = info;
  const { name } = block;
  const actions: MenuItem[] = [
    {
      title: "Refresh",
      icon: RotateCwIcon,
      image: "arrow.clockwise",
      run: info.refresh,
    },
    {
      title: "View query",
      icon: CodeXmlIcon,
      image: "chevron.left.forwardslash.chevron.right",
      run: view,
    },
  ];
  if (display.kind === "query") return <QueryCard info={info} view={view} />;
  const ready = result.state === "ready" ? result : undefined;
  if (display.kind === "inline") {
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
  const chart =
    display.kind === "chart" && ready
      ? buildDocumentQueryChart(ready, display.chart)
      : undefined;
  function body() {
    if (result.state === "no-access")
      return <Placeholder kind={kind} denied connection={block.connection} />;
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
          name={name}
          actions={actions}
          value={column ? resultText(column, valueText(raw)) : undefined}
        />
      );
    }
    if (!ready) return <Placeholder kind={kind} loading />;
    if (display.kind === "chart" && chart) {
      if (chart.status.state === "error") return failure(chart.status.title);
      return (
        <EvidenceChart
          {...chart}
          type={display.chart.type}
          title={display.chart.title}
          onMenuAction={(action) =>
            action === "refresh" ? info.refresh() : view()
          }
        />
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
      {filters.length > 0 && result.state !== "no-access" && (
        <small className="fr-scope">
          <FunnelIcon size={12} aria-hidden />
          {filters.join(" · ")}
        </small>
      )}
      {output}
    </div>
  );
}
