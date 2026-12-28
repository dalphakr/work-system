import { fileCommands, type Project } from "@work-system/protocol/projects";
import {
  CircleAlertIcon,
  FileCodeIcon,
  FileTextIcon,
  ImageIcon,
  MusicIcon,
  RotateCwIcon,
  VideoIcon,
} from "lucide-react";
import { memo, useMemo, useRef, useState } from "react";
import { messageOf } from "./api";
import { failureReason } from "./composer-uploads-state";
import { withFailureTitle } from "./failure-text";
import { inspect } from "./files/kinds";
import { EmptyList } from "./foundation-list";
import { Filter, Group } from "./ui";
import { useRead } from "./workspace";
import "./composer-files.css";

function fileGlyph(name: string) {
  switch (inspect(name).kind) {
    case "image":
      return ImageIcon;
    case "video":
      return VideoIcon;
    case "audio":
      return MusicIcon;
    default:
      return /\.(?:mdx|tsx?|jsx?|json|css|html|py|sh|ya?ml)$/i.test(name)
        ? FileCodeIcon
        : FileTextIcon;
  }
}

function FileSkeleton() {
  return (
    <div role="status" aria-busy="true">
      <span className="f-sr">Loading files…</span>
      {[62, 48, 70, 40, 56].map((width) => (
        <div className="m-picker-loading" aria-hidden key={width}>
          <i className="m-picker-tile f-skel" />
          <span>
            <i className="f-skel" style={{ width: `${width}%` }} />
            <i className="f-skel" style={{ width: `${width * 0.6}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

function FileFailure({ error, retry }: { error: unknown; retry: () => void }) {
  const title = "Couldn't load files.";
  const reason = failureReason(messageOf(error));
  const detail = withFailureTitle(title, reason).slice(title.length).trim();
  return (
    <EmptyList
      title={title}
      icon={CircleAlertIcon}
      action={
        <button type="button" className="f-btn outlined" onClick={retry}>
          <RotateCwIcon size={16} strokeWidth={1.75} aria-hidden />
          Try again
        </button>
      }
    >
      {detail}
    </EmptyList>
  );
}

type SelectFile = (project: Project, path: string) => void;

// Reuse the existing rows when scrolling into another batch or composing text.
const FileChoice = memo(function FileChoice({
  project,
  path,
  select,
}: {
  project: Project;
  path: string;
  select: SelectFile;
}) {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const folder = slash < 0 ? project.name : path.slice(0, slash);
  const Glyph = fileGlyph(name);
  return (
    <button
      type="button"
      className="m-picker-file"
      aria-label={slash < 0 ? name : `${name}, ${folder}`}
      onPointerDown={(e) => {
        // Keep the IME from moving this row before the click.
        if (e.isPrimary && e.button === 0) e.preventDefault();
      }}
      onClick={() => select(project, path)}
    >
      <span className="m-picker-tile">
        <Glyph aria-hidden size={16} strokeWidth={1.75} />
      </span>
      <span>
        <bdi>{name}</bdi>
        <small>{folder}</small>
      </span>
    </button>
  );
});

const pageSize = 100;

export function ProjectFiles({
  project,
  term,
  changeProject,
  select,
}: {
  project: Project;
  term: string;
  changeProject?: () => void;
  select: SelectFile;
}) {
  const files = useRead(
    fileCommands.listTree,
    { projectId: project.id },
    true,
    "files",
  );
  const paths = files.isSuccess ? files.data.paths : undefined;
  const [filter, setFilter] = useState(term);
  const [beforeComposition, hold] = useState<string>();
  const query = (beforeComposition ?? filter).normalize().toLowerCase();
  const [limit, setLimit] = useState(pageSize);
  const matches = useMemo(() => {
    if (!paths || !query) return paths;
    const found: string[] = [];
    for (const path of paths) {
      if (path.normalize().toLowerCase().includes(query)) found.push(path);
      if (found.length > limit) break;
    }
    return found;
  }, [paths, query, limit]);
  const more = matches && limit < matches.length;
  const results = useRef<HTMLElement>(null);
  function resetPosition() {
    setLimit(pageSize);
    if (results.current) results.current.scrollTop = 0;
  }
  return (
    <>
      <search
        className="m-compose-file-search"
        onCompositionStart={() => hold(filter)}
        onCompositionEnd={() => hold(undefined)}
      >
        <Filter
          placeholder={`Search files in ${project.name}`}
          value={filter}
          onChange={(value) => {
            if (!value) hold(undefined);
            setFilter(value);
            resetPosition();
          }}
          onSubmit={resetPosition}
        />
      </search>
      <section
        className="m-picker-results"
        aria-label={`Files in ${project.name}`}
        ref={results}
        onFocus={(e) => {
          if (more && e.target === e.currentTarget.lastElementChild)
            setLimit(limit + pageSize);
        }}
        onScroll={({ currentTarget: list }) => {
          if (
            more &&
            list.scrollHeight - list.scrollTop < list.clientHeight * 2
          )
            setLimit(limit + pageSize);
        }}
      >
        {changeProject && (
          <Group
            title={project.name}
            action={
              <button type="button" onClick={changeProject}>
                Change project
              </button>
            }
          >
            {null}
          </Group>
        )}
        {files.isPending || (files.isError && files.isFetching) ? (
          <FileSkeleton />
        ) : files.isError ? (
          <FileFailure error={files.error} retry={() => void files.refetch()} />
        ) : !matches?.length ? (
          <p className="m-picker-empty" role="status">
            No files found
          </p>
        ) : (
          matches
            .slice(0, limit)
            .map((path) => (
              <FileChoice
                key={path}
                project={project}
                path={path}
                select={select}
              />
            ))
        )}
      </section>
    </>
  );
}
