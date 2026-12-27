import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pullCommands } from "@work-system/protocol/projects";
import {
  BoxIcon,
  ChartLineIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  DatabaseIcon,
  InfoIcon,
  LayersIcon,
  LoaderCircleIcon,
  LockIcon,
  MonitorIcon,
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
  type ChangeGroup,
  type DatabaseNotice,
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

const TargetRow = memo(function TargetRow({ target }: { target: Target }) {
  const { schema, kind, counts, spoken } = rowDetails(target);
  const structure = target.targetKind === "table" && target.structureChanged;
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
        {(counts.length > 0 || structure || target.conflictCount > 0) && (
          <span className="pd-counts">
            {counts.map(({ label, sign, value }) => (
              <span key={label} data-change={label}>
                {sign}
                {formatCount(value)}
              </span>
            ))}
            {structure && <span className="f-badge">Schema</span>}
            {target.conflictCount > 0 && (
              <span className="f-badge amber">Conflict</span>
            )}
          </span>
        )}
        <span className="pd-path">
          {kind}
          {schema && (
            <>
              {" "}
              · <bdi>{schema}</bdi>
            </>
          )}
        </span>
      </div>
    </li>
  );
});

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
type BlockProps = {
  children: ReactNode;
  limits: ReadonlyMap<string, number>;
  loading: boolean;
  total?: number;
};
class SummaryBlock extends Component<BlockProps> {
  private root = createRef<HTMLElement>();
  override getSnapshotBeforeUpdate(previous: BlockProps) {
    const node = this.root.current;
    const port = node?.closest<HTMLElement>(".m-scroll");
    if (!node || !port || previous.limits !== this.props.limits) return null;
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
          <span>
            Data changes
            {this.props.total !== undefined &&
              ` · ${formatCount(this.props.total)}`}
          </span>
        </h3>
        {this.props.children}
      </section>
    );
  }
}

const messages = {
  applied: [CheckIcon, "Applied"],
  applying: [LoaderCircleIcon, "Applying"],
  failed: [CircleAlertIcon, "Couldn’t apply data"],
  conflicts: [TriangleAlertIcon, "Conflicts with original data"],
  "not-applied": [CircleDashedIcon, "Not applied"],
  approval: [ClockIcon, "Needs approval from another member"],
  uncounted: [
    InfoIcon,
    "Your approval doesn't count because you aren't a member of this database.",
  ],
} as const;

function Notices({ items }: { items: DatabaseNotice[] }) {
  return items.map((item) => {
    const [Icon, text] = messages[item];
    return (
      <span key={item} className="pd-result" data-state={item}>
        <Icon
          className={item === "applying" ? "spin" : undefined}
          size={16}
          aria-hidden
        />
        {text}
      </span>
    );
  });
}

function TargetList({
  group,
  limit,
  resize,
}: {
  group: ChangeGroup;
  limit: number;
  resize: (value: number) => void;
}) {
  const { db, notices } = group;
  const list = useRef<HTMLUListElement>(null);
  const firstControl = useRef<HTMLButtonElement>(null);
  const move = useRef<number | "less" | "collapse" | null>(null);
  const heading = useId();
  const remaining = db.targets.length - limit;
  const visible = useMemo(
    () => db.targets.slice(0, limit),
    [db.targets, limit],
  );
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const action = move.current;
    move.current = null;
    if (typeof action === "number") {
      const row = node.children.item(action);
      if (row instanceof HTMLElement) row.focus();
    } else if (action) {
      if (action === "less")
        firstControl.current?.focus({ preventScroll: true });
      const head = node.previousElementSibling;
      const port = node.closest(".m-scroll");
      if (
        head &&
        port &&
        head.getBoundingClientRect().top < port.getBoundingClientRect().top
      )
        head.scrollIntoView({ block: "start" });
    }
  }, [limit]);
  // Align the change counts of a whole database. Text scaling can trigger
  // the second line even when only one row has a long set of badges.
  useLayoutEffect(() => {
    const node = list.current;
    if (!node || !visible.length) return;
    const fit = () => {
      const first = node.querySelector<HTMLElement>(".pd-details");
      if (!first) return;
      const width = first.getBoundingClientRect().width * 0.4;
      const below =
        parseFloat(getComputedStyle(first).fontSize) >= 21 ||
        Array.from(node.querySelectorAll(".pd-counts")).some(
          (el) => el.getBoundingClientRect().width > width,
        );
      node.toggleAttribute("data-below", below);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div className="pd-group">
      <div className="pd-db">
        <DatabaseIcon size={16} aria-hidden />
        <div>
          <h4 id={heading}>
            <bdi>{db.displayName}</bdi>
            <small>{formatCount(db.targets.length)}</small>
          </h4>
          <Notices items={notices} />
        </div>
      </div>
      <ul ref={list} aria-labelledby={heading}>
        {visible.map((target) => (
          <TargetRow key={target.targetId} target={target} />
        ))}
      </ul>
      {remaining > 0 && (
        <button
          ref={firstControl}
          type="button"
          className="pd-more"
          onClick={(event) => {
            if (!event.detail) move.current = limit;
            resize(limit + step);
          }}
        >
          <ChevronDownIcon size={16} aria-hidden />
          {moreLabel(remaining)}
        </button>
      )}
      {limit > 5 && db.targets.length > 5 && (
        <button
          type="button"
          className="pd-more"
          onClick={(event) => {
            move.current = event.detail ? "collapse" : "less";
            resize(5);
          }}
        >
          <ChevronUpIcon size={16} aria-hidden />
          Show less
        </button>
      )}
    </div>
  );
}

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
  fileState,
}: {
  threadId: string;
  version: number;
  fileState?: Parameters<typeof summaryRows>[1];
}) {
  const { api } = useApp();
  const cache = useQueryClient();
  const active = useSyncExternalStore(subscribeForeground, isForeground);
  const options = useMemo(
    () => summaryQuery(api, threadId, version),
    [api, threadId, version],
  );
  const query = useQuery({ ...options, enabled: active });
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [retrying, setRetrying] = useState<Error>();
  const summary =
    query.data && "databases" in query.data ? query.data : undefined;
  const error =
    query.error ??
    (query.data && "denied" in query.data ? query.data.denied : retrying);
  const rows = useMemo(
    () => summary && summaryRows(summary, fileState),
    [summary, fileState],
  );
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
  const loading = !error && !rows;
  const empty = rows && !rows.groups.length && !rows.restricted;
  return (
    <SummaryBlock
      limits={limits}
      loading={loading}
      total={rows && rows.groups.length > 1 ? rows.total : undefined}
    >
      <span className="sr-only" role="status" ref={notice} />
      {rows?.stale && (
        <div className="pd-state pd-stale">
          <TriangleAlertIcon size={16} aria-hidden />
          Data changed after the last approval
        </div>
      )}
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
          {rows?.groups.map((group) => (
            <TargetList
              key={group.db.rdbId}
              group={group}
              limit={limits.get(group.db.rdbId) ?? 5}
              resize={(next) =>
                setLimits((prev) => new Map(prev).set(group.db.rdbId, next))
              }
            />
          ))}
          {rows?.restricted && (
            <div className="pd-restricted">
              <LockIcon size={16} aria-hidden />
              <div>
                Changes in a database you can't access
                <Notices items={rows.hidden} />
              </div>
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
      {rows && rows.conflicts > 0 && (
        <div className="pd-state pd-conflicts">
          <TriangleAlertIcon size={16} aria-hidden />
          {formatCount(rows.conflicts)}{" "}
          {rows.conflicts === 1 ? "conflict" : "conflicts"} with original data
        </div>
      )}
      {rows?.hint && !error && !query.isFetching && (
        <div className="pd-state">
          <MonitorIcon size={16} aria-hidden />
          {rows.hint}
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
  return (
    <DataChanges
      key={threadId}
      threadId={threadId}
      version={version}
      fileState={standalone ? undefined : file.data?.state}
    />
  );
}
