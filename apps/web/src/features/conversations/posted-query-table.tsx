import {
  buildDocumentQueryChart,
  type DocumentQueryBigValue,
  type DocumentQueryChart,
  DocumentQueryInlineResult,
} from "@work-system/markdown";
import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import {
  EvidenceBigValue,
  EvidenceChart,
  type EvidenceComponentAction,
  type EvidenceComponentState,
  EvidenceDataTable,
} from "@work-system/ui/patterns/structured-data/evidence-components";
import {
  QueryBlock,
  type QueryBlockResult,
} from "@work-system/ui/patterns/structured-data/query-block";
import { useSyncExternalStore } from "react";

type Published = {
  sql: string;
  inputs?: string;
  result: QueryBlockResult;
  onAction: (action: EvidenceComponentAction) => void;
};

// One instance belongs to one mounted reader, post and source revision.
export class PostedQueryResults {
  private blocks = new Map<string, Published>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read(name: string, sql: string, inputs?: string) {
    const block = this.blocks.get(name);
    return block?.sql === sql && block.inputs === inputs ? block : undefined;
  }

  publish(name: string, block: Published) {
    this.blocks.set(name, block);
    for (const listener of this.listeners) listener();
    return () => {
      if (this.blocks.get(name) !== block) return;
      this.blocks.delete(name);
      for (const listener of this.listeners) listener();
    };
  }
}

type QueryDisplaySource = {
  results: PostedQueryResults;
  name: string;
  sql: string;
  inputs?: string;
};

function usePublishedQuery({ results, name, sql, inputs }: QueryDisplaySource) {
  const snapshot = () => results.read(name, sql, inputs);
  return useSyncExternalStore(results.subscribe, snapshot, snapshot);
}

export function PostedQueryInlineValue({
  column,
  ...source
}: QueryDisplaySource & { column: string }) {
  const result = usePublishedQuery(source)?.result;
  return (
    <span
      className={
        result?.state === "ready" && result.rerunning ? "opacity-50" : undefined
      }
    >
      <DocumentQueryInlineResult result={result} column={column} />
    </span>
  );
}

export function PostedQueryDisplay({
  results,
  name,
  sql,
  inputs,
  bigValue,
  chart,
}: QueryDisplaySource & {
  chart?: DocumentQueryChart;
  bigValue?: DocumentQueryBigValue;
}) {
  const published = usePublishedQuery({ results, name, sql, inputs });
  const result = published?.result;
  if (result && result.state !== "loading" && result.state !== "ready") {
    return (
      <QueryBlock name={name} sql={sql} result={result} expanded={false} />
    );
  }
  const ready = result?.state === "ready" ? result : undefined;
  if (chart) {
    return (
      <EvidenceChart
        {...buildDocumentQueryChart(ready, chart)}
        type={chart.type}
        title={chart.title}
        onMenuAction={published?.onAction}
      />
    );
  }
  const status: EvidenceComponentState = !ready
    ? { state: "loading" }
    : ready.rowCount === 0
      ? { state: "empty" }
      : { state: "ready", rerunning: ready.rerunning };
  if (bigValue) {
    let value = "";
    let valueStatus: EvidenceComponentState = status;
    if (
      ready &&
      !ready.columns.some((column) => column.name === bigValue.value)
    ) {
      valueStatus = {
        state: "error",
        title: `Column not found: ${bigValue.value}`,
      };
    } else if (ready && ready.rowCount > 1) {
      valueStatus = {
        state: "error",
        title: "Big value requires a single result row.",
      };
    } else if (ready?.rowCount === 1) {
      value = valueText(ready.rows[0]?.values[bigValue.value] ?? null);
    }
    return (
      <EvidenceBigValue
        title={bigValue.title ?? bigValue.value}
        status={valueStatus}
        value={value}
        onMenuAction={published?.onAction}
      />
    );
  }
  return (
    <EvidenceDataTable
      status={status}
      columns={ready?.columns ?? []}
      rows={ready?.rows ?? []}
      onMenuAction={published?.onAction}
    />
  );
}
