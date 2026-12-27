import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { RequestError } from "./api";
import { isForeground, observe } from "./native";
import {
  type ChangeGroup,
  changeBadge,
  changeCounts,
  type DatabaseNotice,
  disclosure,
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
import { useApp } from "./workspace";
import "./post-data-summary.css";

const icons = {
  table: Table2Icon,
  schema: LayersIcon,
  entity: BoxIcon,
  metric_view: ChartLineIcon,
};

function Counts({ target }: { target: Target }) {
  const counts = changeCounts(target);
  const structure = changeBadge(target);
  if (!counts.length && !structure && !target.conflictCount) return null;
  return (
    <span className="pd-counts">
      {counts.map(({ label, sign, value }) => (
        <span key={label} data-change={label}>
          {sign}
          {formatCount(value)}
        </span>
      ))}
      {structure && <span className="f-badge">{structure}</span>}
      {target.conflictCount > 0 && (
        <span className="f-badge red">Conflict</span>
      )}
    </span>
  );
}

// With tabular digits, the same signs, digit lengths and badges have the
// same width. Measure each combination once, including undisclosed targets.
function CountWidths({ groups }: { groups: ChangeGroup[] }) {
  const probe = useRef<HTMLDivElement>(null);
  const samples = useMemo(() => {
    const unique = new Map<string, Target>();
    for (const { db } of groups) {
      for (const target of db.targets) {
        const { added, modified, deleted } = target.rowCounts;
        const key = [
          added && String(added).length,
          modified && String(modified).length,
          deleted && String(deleted).length,
          changeBadge(target),
          target.conflictCount > 0,
        ].join("/");
        if (!unique.has(key)) unique.set(key, target);
      }
    }
    return Array.from(unique.entries());
  }, [groups]);
  useLayoutEffect(() => {
    const node = probe.current;
    const block = node?.closest(".pd");
    const first = block?.querySelector<HTMLElement>(".pd-details");
    if (!node || !first || !block) return;
    const fit = () => {
      const below =
        parseFloat(getComputedStyle(first).fontSize) >= 21 ||
        node.getBoundingClientRect().width >
          first.getBoundingClientRect().width * 0.4;
      block.toggleAttribute("data-below", below);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(first);
    observer.observe(node);
    return () => {
      observer.disconnect();
      block.removeAttribute("data-below");
    };
  }, [samples]);
  return (
    <div className="pd-measure" aria-hidden>
      <div ref={probe}>
        {samples.map(([key, target]) => (
          <Counts key={key} target={target} />
        ))}
      </div>
    </div>
  );
}

const TargetRow = memo(function TargetRow({ target }: { target: Target }) {
  const { schema, kind, spoken } = rowDetails(target);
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
        <Counts target={target} />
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
          {busy ? "Trying again…" : "Try again"}
        </button>
      </div>
    </div>
  );
}

// Read the card edge before React removes rows. Once the scroll range shrinks,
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
    // Include the title and both status lines when they change with the
    // card. Keep the reader at the same reply when the block shrinks.
    const bounds = node.getBoundingClientRect();
    const top = port.getBoundingClientRect().top;
    if (bounds.top >= top) return null;
    return { port, bottom: bounds.bottom };
  }
  override componentDidUpdate(
    _previous: BlockProps,
    _state: unknown,
    snapshot: { port: HTMLElement; bottom: number } | null,
  ) {
    const node = this.root.current;
    if (snapshot && node)
      snapshot.port.scrollTop +=
        node.getBoundingClientRect().bottom - snapshot.bottom;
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
            {this.props.total === undefined
              ? "Data changes"
              : `Data changes · ${formatCount(this.props.total)}`}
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
  approval: [ClockIcon, "Needs approval"],
  "other-approval": [
    ClockIcon,
    "Another\u00a0member needs\u00a0to\u00a0approve",
  ],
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
  limit: requested,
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
  const { initial, remaining, visible, limit } = useMemo(
    () => disclosure(db.targets, requested),
    [db.targets, requested],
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
          aria-label={moreLabel(remaining)}
          type="button"
          className="pd-more"
          onClick={(event) => {
            if (!event.detail) move.current = limit;
            resize(limit + step);
          }}
        >
          <ChevronDownIcon size={16} aria-hidden />
          {remaining > step + 1
            ? `Show ${step} more · ${formatCount(remaining)} left`
            : moreLabel(remaining)}
        </button>
      )}
      {limit > initial && (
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

export function PullSummary({
  threadId,
  version,
  fileState,
  children,
}: {
  threadId: string;
  version?: number;
  fileState?: Parameters<typeof summaryRows>[1];
  children: (rows?: ReturnType<typeof summaryRows>) => ReactNode;
}) {
  const { api } = useApp();
  const cache = useQueryClient();
  const active = useSyncExternalStore(subscribeForeground, isForeground);
  const options = useMemo(
    () => summaryQuery(api, threadId, version ?? 0),
    [api, threadId, version],
  );
  const enabled = version !== undefined;
  const query = useQuery({ ...options, enabled: enabled && active });
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [retrying, setRetrying] = useState<Error>();
  const read =
    active && enabled && query.data && "databases" in query.data
      ? query.data
      : undefined;
  const behind = !!read && read.dataVersion < (version ?? 0);
  const summary = behind ? undefined : read;
  const { isFetching, isError, refetch } = query;
  useLayoutEffect(() => {
    // A push may have already read this revision. Only ask again if an
    // earlier in-flight read actually returned an obsolete revision.
    if (behind && !isFetching && !isError)
      void refetch({ cancelRefetch: false });
  }, [behind, isFetching, isError, refetch]);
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
    if (!enabled || !active) {
      const scope = { queryKey, exact: true };
      void cache.cancelQueries(scope);
      if (enabled || cache.getQueryData(queryKey))
        cache.setQueryData(queryKey, () => ({ checking: true as const }));
      void cache.invalidateQueries({ ...scope, refetchType: "none" });
      return;
    }
    return observe((message) => {
      if (message.event === "push" && isForeground())
        summaryPush(cache, queryKey, message.data);
    });
  }, [active, cache, enabled, options]);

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

  const show = enabled && (query.data !== null || !!error);
  const loading = !error && !rows;
  const empty = rows && !rows.groups.length && !rows.restricted;
  return (
    <>
      {children(rows)}
      {show && (
        <SummaryBlock
          limits={limits}
          loading={loading}
          total={rows && rows.groups.length > 1 ? rows.total : undefined}
        >
          <span className="sr-only" role="status" ref={notice} />
          {!!rows?.groups.length && <CountWidths groups={rows.groups} />}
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
              <span>
                {formatCount(rows.conflicts)}{" "}
                {rows.conflicts === 1 ? "conflict" : "conflicts"} with original
                data
              </span>
            </div>
          )}
          {rows?.hint && !error && !query.isFetching && (
            <div className="pd-state">
              <MonitorIcon size={16} aria-hidden />
              <span>{rows.hint}</span>
            </div>
          )}
        </SummaryBlock>
      )}
    </>
  );
}
