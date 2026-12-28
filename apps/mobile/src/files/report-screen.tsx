import type { DocumentQueryBlock } from "@work-system/markdown";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  CopyIcon,
  DatabaseIcon,
  EllipsisIcon,
  EllipsisVerticalIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  Table2Icon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type MenuItem, MenuRows, ReaderBar } from "../data/reader";
import { useAppleContext } from "../ios";
import { appleUI } from "../native";
import { Page } from "../ui";
import { useApp, useCopy } from "../workspace";
import { Placeholder, QueryFailure, ResultTable, Sql } from "./report-table";
import { resultAge } from "./report-values";

const Details = createContext<{
  active?: string;
  target: HTMLElement | null;
  show: (id?: string) => void;
} | null>(null);

// Retain the document and its scroll position. The result page is a second
// projection of the live observer, never a detached snapshot of readable data.
export function ReportFile({
  header,
  children,
}: {
  header: ReactNode;
  children: ReactNode;
}) {
  const [active, show] = useState<string>();
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const back = (event: Event) => {
      event.preventDefault();
      show(undefined);
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]"))
        back(e);
    };
    window.addEventListener("reader-back", back);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("reader-back", back);
      window.removeEventListener("keydown", onEscape);
    };
  }, [active]);
  return (
    <Details.Provider value={{ active, show, target }}>
      <div className="fr-document-frame" inert={!!active}>
        <Page header={!active && header} className="m-file m-file-markdown">
          {children}
        </Page>
      </div>
      {active && <div className="fr-result-frame" ref={setTarget} />}
    </Details.Provider>
  );
}

export function useResultPage() {
  const details = useContext(Details);
  const id = useId();
  const active = details?.active === id;
  const show = details?.show;
  useLayoutEffect(() => {
    if (!active) return;
    const previous = document.activeElement;
    return () => {
      show?.();
      if (previous instanceof HTMLElement)
        requestAnimationFrame(() => previous.focus({ preventScroll: true }));
    };
  }, [active, show]);
  return {
    view: show ? () => show(id) : undefined,
    render: (child: ReactNode) =>
      active && details?.target ? createPortal(child, details.target) : null,
    close: () => show?.(),
  };
}

export const PostedOrigin = createContext<RefObject<HTMLElement | null> | null>(
  null,
);

export function useReportMenu(
  title: string,
  groups: MenuItem[][],
  subtitle?: string,
  available = true,
) {
  const ui = useApp();
  const origin = useContext(PostedOrigin);
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef(ui.close);
  close.current = ui.close;
  useLayoutEffect(() => {
    if (!available) return;
    return () => {
      if (sheet.current?.isConnected) close.current();
    };
  }, [available]);
  const system = useAppleContext(title, groups);
  return {
    token: system.token,
    open: (target: HTMLElement) => {
      if (origin) origin.current = target;
      if (system.token) system.present(target);
      else if (available)
        ui.show(
          title,
          <div ref={sheet}>
            <MenuRows groups={groups} />
          </div>,
          { subtitle },
        );
    },
  };
}

function Metadata({
  result,
  time,
}: {
  result: QueryBlockResult;
  time?: string;
}) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    if (!time) return;
    const timer = setInterval(() => set(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [time]);
  return (
    <small className="fr-result-meta">
      {result.state === "loading" ? (
        <>
          <LoaderCircleIcon className="spin" aria-hidden size={14} /> Running
        </>
      ) : result.state === "no-access" ? (
        "No access"
      ) : result.state !== "ready" ? (
        "Error"
      ) : (
        <>
          <span>
            {result.rowCount}
            {result.truncated ? "+" : ""}{" "}
            {result.rowCount === 1 ? "row" : "rows"}
            {time && " · "}
          </span>
          {time && <time dateTime={time}>{resultAge(time, now)}</time>}
        </>
      )}
    </small>
  );
}

export type QueryInfo = {
  block: DocumentQueryBlock;
  result: QueryBlockResult;
  database?: string;
  file?: string;
  time?: string;
  branch?: string;
  refresh: () => void;
};

function actions(info: QueryInfo, copy: (s: string) => void): MenuItem[] {
  return [
    {
      title: "Refresh",
      icon: RefreshCwIcon,
      image: "arrow.clockwise",
      run: info.refresh,
    },
    {
      title: "Copy SQL",
      icon: CopyIcon,
      image: "doc.on.doc",
      run: () => copy(info.block.sourceSql),
    },
  ];
}

export function Result({
  info,
  posted,
  viewAll,
}: {
  info: QueryInfo;
  posted?: boolean;
  viewAll?: () => void;
}) {
  const { result, block } = info;
  if (result.state === "ready" && result.rows.length)
    return <ResultTable name={block.name} data={result} viewAll={viewAll} />;
  if (
    result.state === "error" ||
    result.state === "read-only" ||
    result.state === "disconnected"
  ) {
    const message =
      result.state === "error"
        ? result.message
        : result.state === "read-only"
          ? "Queries in documents are read-only."
          : "The database is disconnected.";
    return (
      <QueryFailure
        name={block.name}
        kind="table"
        message={message}
        posted={posted}
        view={viewAll}
      />
    );
  }
  return (
    <Placeholder
      kind="table"
      denied={result.state === "no-access"}
      connection={block.connection}
      loading={result.state === "loading"}
    />
  );
}

export function QueryCard({
  info,
  view,
}: {
  info: QueryInfo;
  view: () => void;
}) {
  const [expanded, set] = useState(false);
  const posted = useContext(PostedOrigin) !== null;
  const { block, result, database, time, branch } = info;
  const menu = useReportMenu(
    block.name,
    [
      actions(info, useCopy()),
      [
        posted
          ? {
              title: "View query",
              icon: CodeXmlIcon,
              image: "chevron.left.forwardslash.chevron.right",
              subtitle: block.name,
              code: true,
              run: view,
            }
          : {
              title: "View result",
              icon: Table2Icon,
              image: "tablecells",
              run: view,
              disabled: result.state !== "ready",
            },
      ],
    ],
    database,
  );
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const More = appleUI ? EllipsisIcon : EllipsisVerticalIcon;
  return (
    <section
      className="fr-query"
      aria-label={`Query ${block.name}`}
      data-expanded={expanded || undefined}
    >
      <div className="fr-query-head">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => set(!expanded)}
        >
          <Chevron aria-hidden size={16} />
          <DatabaseIcon aria-hidden size={16} strokeWidth={1.75} />
          <code>{block.name}</code>
          {(block.connection || branch) && (
            <small>
              {[block.connection, branch].filter(Boolean).join(" · ")}
            </small>
          )}
          <Metadata result={result} time={time} />
        </button>
        <button
          type="button"
          aria-label="Query actions"
          data-apple-trigger={menu.token}
          onClick={(e) => menu.open(e.currentTarget)}
        >
          <More size={18} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {expanded && (
        <>
          <Sql text={block.sourceSql} />
          <Result info={info} viewAll={view} />
        </>
      )}
    </section>
  );
}

export function ResultBody({
  info,
  posted = false,
}: {
  info: QueryInfo;
  posted?: boolean;
}) {
  const { result, time } = info;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!posted) heading.current?.focus({ preventScroll: true });
  }, [posted]);
  return (
    <div className="fr-result-body">
      <h2 ref={heading} tabIndex={posted ? undefined : -1}>
        SQL
      </h2>
      <Sql text={info.block.sourceSql} />
      <h2>
        Result
        {result.state === "ready" && <Metadata time={time} result={result} />}
      </h2>
      <Result info={info} posted={posted} />
    </div>
  );
}

export function QueryPage({
  info,
  back,
}: {
  info: QueryInfo;
  back: () => void;
}) {
  const copy = useCopy();
  return (
    <Page
      customScroll
      header={
        <ReaderBar
          title={info.block.name}
          context={[info.database, info.file].filter(Boolean).join(" · ")}
          back={back}
          menu={
            info.result.state === "ready"
              ? { label: "More", groups: [actions(info, copy)] }
              : undefined
          }
        />
      }
    >
      <ResultBody info={info} />
    </Page>
  );
}
