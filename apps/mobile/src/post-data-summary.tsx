import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pullCommands } from "@work-system/protocol/projects";
import {
  BoxIcon,
  ChartLineIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  LayersIcon,
  LoaderCircleIcon,
  LockIcon,
  RotateCwIcon,
  Table2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  Component,
  createRef,
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { RequestError, unavailable } from "./api";
import { isForeground, observe } from "./native";
import {
  type Database,
  formatCount,
  moreLabel,
  rowDetails,
  type Summary,
  step,
  summaryPush,
  summaryQuery,
  summaryRows,
  type Target,
} from "./post-data-read";
import { Problem } from "./ui";
import { useApp, useRead } from "./workspace";
import "./post-data-summary.css";

const icons = {
  table: Table2Icon,
  schema: LayersIcon,
  entity: BoxIcon,
  metric_view: ChartLineIcon,
};

const TargetRow = memo(function TargetRow({
  db,
  target,
}: {
  db: Database;
  target: Target;
}) {
  const { schema, counts, spoken } = rowDetails(db, target);
  const Icon = icons[target.targetKind];
  return (
    <li className="pd-row" aria-label={spoken} tabIndex={-1}>
      <Icon size={16} aria-hidden />
      <div className="pd-details" aria-hidden>
        <span className="pd-name">
          {Array.from(target.name.matchAll(/[^_.]*[_.]|[^_.]+$/g), (part) => (
            <Fragment key={part.index}>
              {part.index > 0 && <wbr />}
              {part[0]}
            </Fragment>
          ))}
        </span>
        {counts.length > 0 && (
          <span className="pd-counts">
            {counts.map(({ label, sign, value }) => (
              <span key={label} data-change={label}>
                {sign}
                {formatCount(value)}
              </span>
            ))}
          </span>
        )}
        <span className="pd-meta">
          <span className="pd-path">
            <span>{db.displayName}</span>
            {schema && (
              <>
                {" · "}
                <span>{schema}</span>
              </>
            )}
          </span>
          {target.structureChanged && <span className="f-badge">Schema</span>}
          {target.conflictCount > 0 && (
            <span className="f-badge amber">Conflict</span>
          )}
        </span>
      </div>
    </li>
  );
});

function Receipt({ db }: { db: Database }) {
  if (db.state === "applying")
    return <strong>{db.displayName} · Applying</strong>;
  if (db.state === "failed")
    return (
      <div className="pd-state pd-failed">
        <CircleAlertIcon size={16} aria-hidden />
        <span>
          {db.displayName} <span className="f-badge">Not applied</span>
        </span>
      </div>
    );
  return (
    <div className="pd-state">
      <CheckIcon size={16} aria-hidden />
      <span>Applied to {db.displayName}</span>
    </div>
  );
}

function SummaryFailure({
  error,
  stale,
  busy,
  retry,
}: {
  error: Error;
  stale: boolean;
  busy: boolean;
  retry: () => void;
}) {
  const description = useId();
  const Icon = busy ? LoaderCircleIcon : RotateCwIcon;
  return (
    <div className="pd-error">
      <CircleAlertIcon size={20} aria-hidden />
      <div>
        <div id={description} role="alert">
          {stale
            ? "Couldn't refresh data changes."
            : "Couldn't load data changes."}
          <div>
            {error instanceof RequestError
              ? error.message
              : "Can't reach the server."}
          </div>
        </div>
        <button
          type="button"
          aria-describedby={description}
          aria-disabled={busy}
          aria-busy={busy}
          onClick={() => {
            if (!busy) retry();
          }}
        >
          <Icon size={16} className={busy ? "spin" : undefined} aria-hidden />
          Try again
        </button>
      </div>
    </div>
  );
}

// Read scrollTop before React removes rows. Once the scroll range shrinks,
// WebKit may already have clamped it. A deliberate disclosure stays put.
type BlockProps = { children: ReactNode; limit: number; loading: boolean };
class SummaryBlock extends Component<BlockProps> {
  private root = createRef<HTMLElement>();
  override getSnapshotBeforeUpdate(previous: BlockProps) {
    const node = this.root.current;
    const port = node?.closest<HTMLElement>(".m-scroll");
    if (!node || !port || previous.limit !== this.props.limit) return null;
    const bounds = node.getBoundingClientRect();
    if (bounds.top >= port.getBoundingClientRect().top) return null;
    return { port, offset: port.scrollTop - bounds.height };
  }
  override componentDidUpdate(
    _previous: BlockProps,
    _state: unknown,
    snapshot: { port: HTMLElement; offset: number } | null,
  ) {
    const node = this.root.current;
    if (snapshot && node)
      snapshot.port.scrollTop =
        snapshot.offset + node.getBoundingClientRect().height;
  }
  override render() {
    return (
      <section
        ref={this.root}
        className="pd"
        data-slot="data-changes"
        aria-label="Data changes"
        aria-busy={this.props.loading}
      >
        <h3>
          <Table2Icon size={16} aria-hidden />
          Data changes
        </h3>
        {this.props.children}
      </section>
    );
  }
}

// Fit counts before SummaryBlock restores the scroll position.
const TargetList = memo(function TargetList({
  rows,
  limit,
  list,
}: {
  rows: ReturnType<typeof summaryRows>;
  limit: number;
  list: RefObject<HTMLUListElement | null>;
}) {
  const visible = useMemo(() => rows.targets.slice(0, limit), [rows, limit]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node || !visible.length) return;
    // One observer for the list. Measure every count before changing layout.
    function fit() {
      if (!node) return;
      const first = node.querySelector<HTMLElement>(".pd-details");
      if (!first) return;
      const large = parseFloat(getComputedStyle(first).fontSize) >= 21;
      const available = first.getBoundingClientRect().width * 0.4;
      const changes = Array.from(
        node.querySelectorAll(".pd-counts"),
        (counts) => ({
          row: counts.parentElement,
          wide: counts.getBoundingClientRect().width > available,
        }),
      );
      node.toggleAttribute("data-large", large);
      for (const { row, wide } of changes)
        row?.toggleAttribute("data-wide", wide);
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [list, visible]);
  return (
    <ul ref={list}>
      {visible.map(({ db, target }) => (
        <TargetRow
          key={`${db.rdbId}:${target.targetId}`}
          db={db}
          target={target}
        />
      ))}
    </ul>
  );
});

function subscribeForeground(changed: () => void) {
  const stop = observe(({ event }) => {
    if (event === "pause" || event === "resume") changed();
  });
  document.addEventListener("visibilitychange", changed);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", changed);
  };
}

function DataChanges({
  threadId,
  version,
}: {
  threadId: string;
  version: number;
}) {
  const { api } = useApp();
  const cache = useQueryClient();
  const active = useSyncExternalStore(subscribeForeground, isForeground);
  const options = useMemo(
    () => summaryQuery(api, threadId, version),
    [api, threadId, version],
  );
  const query = useQuery({ ...options, enabled: active });
  const [limit, setLimit] = useState(5);
  const keyboardRow = useRef<number | null>(null);
  const [retrying, setRetrying] = useState<Error>();
  const summary =
    query.data && "databases" in query.data ? query.data : undefined;
  const error =
    query.error ??
    (query.data && "denied" in query.data ? query.data.denied : retrying);
  const rows = useMemo(() => summary && summaryRows(summary), [summary]);
  const list = useRef<HTMLUListElement>(null);
  const notice = useRef<HTMLSpanElement>(null);
  const last = useRef<Summary | undefined>(undefined);

  useLayoutEffect(() => {
    const { queryKey } = options;
    if (!active) {
      const scope = { queryKey, exact: true };
      void cache.cancelQueries(scope);
      cache.setQueryData(queryKey, () => ({ checking: true as const }));
      void cache.invalidateQueries({ ...scope, refetchType: "none" });
      return;
    }
    return observe((message) => {
      if (message.event === "push" && isForeground())
        summaryPush(cache, queryKey, message.data);
    });
  }, [active, cache, options]);

  useLayoutEffect(() => {
    const index = keyboardRow.current;
    keyboardRow.current = null;
    if (index !== null) {
      const row = list.current?.children.item(index);
      if (row instanceof HTMLElement) row.focus();
    }
  }, [limit]);

  useLayoutEffect(() => {
    const region = notice.current;
    const previous = last.current;
    last.current = summary;
    if (
      region &&
      summary &&
      previous &&
      previous.databases !== summary.databases
    ) {
      region.replaceChildren("Data changes updated.");
    }
  }, [summary]);

  if (query.data === null && !error) return null;
  const remaining = (rows?.targets.length ?? 0) - limit;
  const loading = !error && !rows;
  const empty = rows && !rows.targets.length && !rows.restricted;
  return (
    <SummaryBlock limit={limit} loading={loading}>
      <span className="sr-only" role="status" ref={notice} />
      {empty && <div className="pd-empty">No data changes</div>}
      {(!empty || error) && (
        <div className="pd-card">
          {loading && (
            <div className="pd-skeleton" aria-hidden>
              <span />
              <span />
              <span />
            </div>
          )}
          {rows && rows.targets.length > 0 && (
            <TargetList rows={rows} limit={limit} list={list} />
          )}
          {remaining > 0 && (
            <button
              type="button"
              className="pd-more"
              onClick={(event) => {
                if (event.detail === 0) keyboardRow.current = limit;
                setLimit(limit + Math.min(remaining, step));
              }}
            >
              <ChevronDownIcon size={16} aria-hidden />
              {moreLabel(remaining)}
            </button>
          )}
          {rows?.restricted && (
            <div className="pd-restricted">
              <LockIcon size={16} aria-hidden />
              Changes in a database you can't access
            </div>
          )}
          {error && (
            <SummaryFailure
              error={error}
              stale={!!rows}
              busy={query.isFetching}
              retry={() => {
                setRetrying(error);
                void query
                  .refetch({ cancelRefetch: false })
                  .finally(() => setRetrying(undefined));
              }}
            />
          )}
        </div>
      )}
      {rows?.states.map((db) => (
        <Receipt key={db.rdbId} db={db} />
      ))}
      {rows && rows.conflicts > 0 && (
        <div className="pd-state pd-conflicts">
          <TriangleAlertIcon size={16} aria-hidden />
          {formatCount(rows.conflicts)}{" "}
          {rows.conflicts === 1 ? "conflict" : "conflicts"} with original data
        </div>
      )}
    </SummaryBlock>
  );
}

export function PullSummary({
  threadId,
  standalone,
}: {
  threadId: string;
  standalone: boolean;
}) {
  const file = useRead(pullCommands.get, { pullId: threadId }, !standalone);
  if (!standalone && file.isError && (!file.data || unavailable(file.error))) {
    return (
      <Problem
        error={file.error}
        retry={() => void file.refetch({ cancelRefetch: false })}
      />
    );
  }
  const version = standalone ? 0 : (file.data?.dataVersion ?? 0);
  if (!standalone && (!version || file.data?.threadId !== threadId))
    return null;
  return <DataChanges key={threadId} threadId={threadId} version={version} />;
}
