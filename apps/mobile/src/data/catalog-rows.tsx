import type { OriginalTable } from "@work-system/protocol/rdb-structure";
import {
  CircleAlertIcon,
  EyeIcon,
  MessageCircleIcon,
  RotateCwIcon,
  Table2Icon,
} from "lucide-react";
import {
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Row } from "../ui";
import { useApp } from "../workspace";
import type { DatabaseRoute } from "./catalog-search";
import { Skeleton } from "./reader";

export function Highlight({ name, term }: { name: string; term: string }) {
  const start = term ? name.toLowerCase().indexOf(term) : -1;
  if (start < 0) return name;
  const end = start + term.length;
  return (
    <>
      {name.slice(0, start)}
      <mark>{name.slice(start, end)}</mark>
      {name.slice(end)}
    </>
  );
}

export function Section({
  title,
  count,
  loading,
  failure,
  retry,
  children,
}: {
  title: string;
  count?: number;
  loading?: number[];
  failure?: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="dr-catalog-group">
      <h2>
        {title}
        {count !== undefined && <span>{count}</span>}
      </h2>
      {loading ? (
        <Skeleton label={`Loading ${title.toLowerCase()}`} widths={loading} />
      ) : failure && retry ? (
        <CatalogError text={failure} retry={retry} />
      ) : (
        children
      )}
    </section>
  );
}

export function Retry({
  retry,
  description,
}: {
  retry: () => void;
  description?: string;
}) {
  return (
    <button
      type="button"
      className="dr-button"
      aria-describedby={description}
      onClick={retry}
    >
      <RotateCwIcon size={16} aria-hidden />
      Try again
    </button>
  );
}

export function CatalogError({
  text,
  retry,
}: {
  text: string;
  retry: () => void;
}) {
  const id = useId();
  return (
    <div className="dr-catalog-error" role="alert">
      <CircleAlertIcon size={20} strokeWidth={1.75} aria-hidden />
      <span id={id}>
        {text} <span>Try again in a moment.</span>
      </span>
      <Retry retry={retry} description={id} />
    </div>
  );
}

// Keep the distinguishing end of long identifiers. Only long names need to
// measure the suffix, including when the system text size or width changes.
function TableName({ name, term }: { name: string; term: string }) {
  const chars = Array.from(name);
  const separator = chars.slice(-20, -7).findIndex((c) => "-_ ".includes(c));
  const preferred =
    chars.length > 24 ? (separator < 0 ? 12 : 20 - separator) : 0;
  const [length, setLength] = useState(preferred);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const tail = box?.lastElementChild;
    if (!box || !tail || !preferred) return;
    let previous = 0;
    const observer = new ResizeObserver(() => {
      const width = box.clientWidth;
      if (width > previous && previous) {
        setLength(preferred);
      } else if (
        tail.getBoundingClientRect().width >
        width - 3.4 * parseFloat(getComputedStyle(box).fontSize)
      ) {
        setLength((n) => [10, 7, 4, 0].find((k) => k < n) ?? 0);
      }
      previous = width;
    });
    observer.observe(box);
    observer.observe(tail);
    return () => observer.disconnect();
  }, [preferred]);
  if (!preferred) return <Highlight name={name} term={term} />;
  const split = chars.length - length;
  return (
    <span className="fr-name" ref={ref} title={name}>
      <span>
        <Highlight name={chars.slice(0, split).join("")} term={term} />
      </span>
      <span>
        <Highlight name={chars.slice(split).join("")} term={term} />
      </span>
    </span>
  );
}

export function TableRow({
  route,
  schema,
  table,
  term,
}: {
  route: DatabaseRoute;
  schema: string;
  table: OriginalTable;
  term: string;
}) {
  const ui = useApp();
  const { name, kind } = table;
  const view = kind !== "table";
  const detail = route.schema
    ? table.description || (view ? "View" : "Table")
    : `${schema}.${name}`;
  const count =
    route.schema && ui.api.scopedDiscussions ? table.thread_count : 0;
  return (
    <Row
      className="fr-row"
      icon={view ? EyeIcon : Table2Icon}
      aria-label={`${name}, ${detail}${count ? `, ${count} ${count === 1 ? "thread" : "threads"}` : ""}`}
      label={<TableName term={term} name={name} />}
      detail={<span>{detail}</span>}
      trail={
        count > 0 && (
          <span className="dr-thread-count" aria-hidden>
            <MessageCircleIcon size={16} strokeWidth={1.75} />
            {count}
          </span>
        )
      }
      arrow
      onClick={() =>
        ui.go({
          kind: "table",
          rdbId: route.rdbId,
          branch: route.branch,
          schema,
          table: name,
        })
      }
    />
  );
}
