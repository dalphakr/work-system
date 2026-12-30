import { fileCommands } from "@work-system/protocol/projects";
import {
  CircleAlertIcon,
  FileArchiveIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderClosedIcon,
  FolderIcon,
  GitBranchIcon,
  ListFilterIcon,
  LockIcon,
  LockKeyholeIcon,
  type LucideIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SearchIcon,
  UnplugIcon,
  WifiOffIcon,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RequestError } from "../api";
import { CatalogFilter } from "../catalog-filter";
import type { Route } from "../navigation";
import { Header, IconButton, Page, Row } from "../ui";
import { useApp, useProjects, useRead, useScreenState } from "../workspace";
import { children, inspect } from "./kinds";
import "./browser.css";

const icons = {
  markdown: FileTextIcon,
  text: FileIcon,
  binary: FileIcon,
  image: FileImageIcon,
  audio: FileAudioIcon,
  video: FileVideoIcon,
  pdf: FileTextIcon,
};

export function fileIcon(name: string) {
  if (/\.zip$/i.test(name)) return FileArchiveIcon;
  if (/\.(?:mdx|ts|tsx|js|json|css|html|py|sh|ya?ml)$/i.test(name))
    return FileCodeIcon;
  return icons[inspect(name).kind];
}

function matches(text: string, term: string) {
  if (!term) return text;
  const lower = text.toLowerCase();
  const pieces = [];
  let start = 0;
  for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, start)) {
    pieces.push(
      text.slice(start, i),
      <mark key={i}>{text.slice(i, i + term.length)}</mark>,
    );
    start = i + term.length;
  }
  return (
    <>
      {pieces}
      {text.slice(start)}
    </>
  );
}

function FileName({ name, term }: { name: string; term: string }) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 9 ? name.slice(dot) : "";
  const stem = Array.from(name.slice(0, name.length - ext.length));
  const tail =
    stem.length > 24
      ? stem.slice(-20, -7).findIndex((c) => "-_ ".includes(c))
      : -1;
  const preferred = stem.length > 24 ? (tail < 0 ? 12 : 20 - tail) : 0;
  const [length, set] = useState(preferred);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || (!preferred && !ext)) return;
    const observer = new ResizeObserver(() => {
      const right = el.lastElementChild;
      if (!right) return;
      const room =
        el.clientWidth - parseFloat(getComputedStyle(el).fontSize) * 3.4;
      if (right.getBoundingClientRect().width > room && length > 0)
        set([10, 7, 4, 0].find((v) => v < length) ?? 0);
    });
    observer.observe(el);
    if (el.lastElementChild) observer.observe(el.lastElementChild);
    return () => observer.disconnect();
  }, [length, preferred, ext]);
  const split = stem.length - length;
  return (
    <span className="fr-name" ref={ref} title={name}>
      <span>{matches(stem.slice(0, split).join(""), term)}</span>
      <span>{matches(stem.slice(split).join("") + ext, term)}</span>
    </span>
  );
}

export function ReaderState({
  icon: Icon,
  title,
  text,
  retry,
  alert = false,
}: {
  icon: LucideIcon;
  title: string;
  text?: string;
  retry?: () => void;
  alert?: boolean;
}) {
  return (
    <div className="fr-state" role={alert ? "alert" : "status"} data-fill>
      <Icon size={24} strokeWidth={1.75} aria-hidden />
      <b>{title}</b>
      {text && <p>{text}</p>}
      {retry && (
        <button type="button" className="fr-button" onClick={retry}>
          <RotateCwIcon size={16} aria-hidden />
          Try again
        </button>
      )}
    </div>
  );
}
function Failure({
  query,
  noun,
}: {
  query: { error: unknown; refetch: () => unknown };
  noun: "projects" | "files";
}) {
  const error = query.error;
  const title = `Couldn't load ${noun}`;
  if (noun === "files" && error instanceof RequestError) {
    if (error.code.startsWith("github_"))
      return (
        <ReaderState
          alert
          icon={UnplugIcon}
          title={title}
          text="The project's GitHub connection needs attention. A project admin can reconnect it in project settings on desktop."
        />
      );
    if (error.status === 403 || error.status === 404)
      return (
        <ReaderState
          alert
          icon={LockIcon}
          title="You don't have access to this project"
          text="Ask a project admin for access, then open it again."
        />
      );
  }
  const offline = !(error instanceof RequestError) || error.status === 0;
  return (
    <ReaderState
      alert
      icon={offline ? WifiOffIcon : CircleAlertIcon}
      title={title}
      text={
        offline
          ? "Can't reach the server."
          : "Couldn't read the server's response."
      }
      retry={() => void query.refetch()}
    />
  );
}

function Skeleton({ projects = false }: { projects?: boolean }) {
  return (
    <div
      role="status"
      aria-label={projects ? "Loading projects" : "Loading files"}
    >
      {[46, 62, 38, 54, 70, 42, 58, 34]
        .slice(0, projects ? 3 : 8)
        .map((width) => (
          <div
            key={width}
            className="fr-placeholder"
            data-two={projects || undefined}
            aria-hidden
          >
            <i />
            <div>
              <i style={{ width: `${width}%` }} />
              {projects && (
                <i style={{ width: `${Math.round(width * 0.6)}%` }} />
              )}
            </div>
          </div>
        ))}
    </div>
  );
}
export function Projects() {
  const ui = useApp(),
    projects = useProjects();
  const [filter, set] = useScreenState("filter", "");
  const all = projects.isSuccess ? projects.data.projects : [];
  const filterable = all.length > 6;
  const term = filterable ? filter.trim().toLowerCase() : "";
  const list = all.filter((p) => p.name.toLowerCase().includes(term));
  return (
    <Page className="fr-browser fr-file-list">
      <h1>Files</h1>
      {filterable && (
        <CatalogFilter
          root
          placeholder="Find a project"
          value={filter}
          onChange={set}
        />
      )}
      {(projects.isPending || list.length > 0) && <h2>Projects</h2>}
      {projects.isPending ? (
        <Skeleton projects />
      ) : projects.isError ? (
        <Failure noun="projects" query={projects} />
      ) : !list.length ? (
        term ? (
          <ReaderState
            icon={ListFilterIcon}
            title={`No projects match “${filter.trim()}”`}
          />
        ) : (
          <ReaderState
            icon={FolderClosedIcon}
            title="No projects yet"
            text="Projects you join appear here with their files."
          />
        )
      ) : (
        <div>
          {list.map((project) => (
            <Row
              key={project.id}
              className="fr-row"
              aria-label={
                project.visibility === "private"
                  ? `${project.name}, Private, ${project.defaultBranch}`
                  : undefined
              }
              icon={FolderClosedIcon}
              arrow
              label={
                <span className="fr-project">
                  <span>{matches(project.name, term)}</span>
                  {project.visibility === "private" && (
                    <LockKeyholeIcon size={14} aria-hidden />
                  )}
                </span>
              }
              detail={
                <>
                  {project.visibility === "private" && (
                    <span className="fr-private" aria-hidden>
                      Private ·
                    </span>
                  )}
                  <GitBranchIcon size={16} strokeWidth={1.75} aria-hidden />
                  <span>{project.defaultBranch}</span>
                </>
              }
              onClick={() =>
                ui.go({ kind: "folder", projectId: project.id, folder: "" })
              }
            />
          ))}
        </div>
      )}
    </Page>
  );
}

export function Folder({
  route,
}: {
  route: Extract<Route, { kind: "folder" }>;
}) {
  const { folder, projectId } = route;
  const project = useProjects().data?.projects.find((p) => p.id === projectId);
  const name = project?.name ?? "Files";
  const files = useRead(fileCommands.listTree, { projectId }, true, "files");
  const [filter, set] = useScreenState("filter", "");
  const [limit, increase] = useScreenState("limit", 120);
  const ui = useApp();
  const term = filter.trim().toLowerCase();
  const paths = files.isSuccess ? files.data.paths : undefined;
  const items = useMemo(
    () => children(paths ?? [], folder, term),
    [paths, folder, term],
  );
  const rows = useRef<HTMLDivElement>(null);
  const focus = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focus.current === null || focus.current >= limit) return;
    rows.current?.querySelectorAll("button")[focus.current]?.focus();
    focus.current = null;
  }, [limit]);
  const disabled = files.isError || (!files.isPending && !paths?.length);
  return (
    <Page
      className="fr-browser fr-file-list"
      header={
        <Header
          title={folder.split("/").at(-1) || name}
          context={
            folder
              ? [name, ...folder.split("/").slice(0, -1)].join(" / ")
              : project?.defaultBranch
          }
          action={
            <IconButton
              label="Refresh files"
              icon={RefreshCwIcon}
              disabled={files.isFetching}
              onClick={() => void files.refetch()}
            />
          }
        />
      }
    >
      <CatalogFilter
        disabled={disabled}
        value={filter}
        onChange={(value) => {
          set(value);
          increase(120);
        }}
        placeholder="Search this project"
      />
      {files.isPending ? (
        <Skeleton />
      ) : files.isError ? (
        <Failure query={files} noun="files" />
      ) : !items.length ? (
        term ? (
          <ReaderState
            icon={SearchIcon}
            title="No matching files"
            text={`Search looks at file names and paths in ${name}.`}
          />
        ) : folder ? (
          <ReaderState icon={FolderIcon} title="This folder is empty" />
        ) : (
          <ReaderState
            icon={FolderIcon}
            title={`No files in ${name} yet`}
            text="Files appear here after someone adds them to the project."
          />
        )
      ) : (
        <>
          {term && (
            <h2 aria-live="polite">
              {items.length} {items.length === 1 ? "result" : "results"} in{" "}
              {name}
            </h2>
          )}
          <div ref={rows}>
            {items.slice(0, limit).map((row) => (
              <Row
                key={row.path}
                aria-label={
                  term && row.path.includes("/")
                    ? `${row.name}, ${row.path.slice(0, row.path.lastIndexOf("/"))}`
                    : row.name
                }
                className="fr-row"
                icon={row.folder ? FolderIcon : fileIcon(row.name)}
                label={<FileName name={row.name} term={term} />}
                arrow={row.folder}
                detail={
                  term ? (
                    <>
                      <FolderIcon size={16} strokeWidth={1.75} aria-hidden />
                      <span>
                        {matches(
                          row.path.includes("/")
                            ? row.path.slice(0, row.path.lastIndexOf("/"))
                            : name,
                          term,
                        )}
                      </span>
                    </>
                  ) : undefined
                }
                onClick={() =>
                  ui.go(
                    row.folder
                      ? { kind: "folder", projectId, folder: row.path }
                      : { kind: "file", projectId, path: row.path },
                  )
                }
              />
            ))}
          </div>
          {limit < items.length && (
            <div className="fr-more">
              <small>
                {limit} of {items.length} items
              </small>
              <button
                type="button"
                className="fr-button"
                onClick={() => {
                  if (document.documentElement.dataset.input === "keyboard")
                    focus.current = limit;
                  increase(limit + 120);
                }}
              >
                Show {Math.min(120, items.length - limit)} more
              </button>
            </div>
          )}
        </>
      )}
    </Page>
  );
}
