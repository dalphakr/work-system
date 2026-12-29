import { useQuery } from "@tanstack/react-query";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  ChevronDown,
  EllipsisVertical,
  FileDiff,
  FolderOpen,
  GitCommitHorizontal,
  Pencil,
  Undo2,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import type { ScreenProps } from "../../feature";
import { msg } from "../../features/local/client";
import { LocalDiffContent } from "../../features/projects/local-change-diff";
import { FrameHeader, frameLayouts } from "../../frame-header";
import type { Change, Repository, Snapshot } from "./state";

export function More({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon"
            variant="ghost"
            className="size-11 shrink-0"
            aria-label={label}
          />
        }
      >
        <EllipsisVertical />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type CommitDraft = { paths: string[]; message: string };

export function Changes({
  status,
  draft,
  update,
  disabled,
  conflicts,
  discard,
  show,
  diff,
  open,
  commit,
}: {
  status: Snapshot;
  draft: CommitDraft;
  update: (draft: CommitDraft) => void;
  disabled: boolean;
  conflicts: Set<string>;
  discard: (changes: Change[]) => void;
  show: (path: string) => void;
  diff: (item: Change) => void;
  open: (path: string) => void;
  commit: (selection: CommitDraft) => void;
}) {
  const id = useId();
  const { changes } = status;
  const paths = changes.map((c) => c.path);
  const selected = new Set(draft.paths);
  const selection = paths.filter((path) => selected.has(path));
  const eligible =
    !disabled &&
    selection.length > 0 &&
    !!draft.message.trim() &&
    selection.length <= 5000;
  const submit = () => {
    if (eligible) commit({ paths: selection, message: draft.message });
  };
  return (
    <>
      <div className="flex min-h-11 items-center gap-3 border-b px-3">
        <Checkbox
          aria-label="Select all changes"
          checked={!!changes.length && selection.length === changes.length}
          disabled={disabled || !changes.length}
          onCheckedChange={(v) => update({ ...draft, paths: v ? paths : [] })}
        />
        <h2 className="font-medium">Changes</h2>
        <span className="text-xs text-muted-foreground">{changes.length}</span>
        {!!changes.length && (
          <span className="ml-auto text-xs text-muted-foreground">
            {selection.length} selected
          </span>
        )}
      </div>
      {changes.map((item) => {
        const { path, status } = item;
        const file = path.split("/").at(-1) ?? path;
        const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
        const conflict = conflicts.has(path);
        return (
          <div
            key={path}
            className="flex min-h-13 min-w-0 items-center gap-3 border-b pl-3"
          >
            <Checkbox
              aria-label={`Stage ${path}`}
              checked={selected.has(path)}
              disabled={disabled}
              onCheckedChange={(v) =>
                update({
                  ...draft,
                  paths: v
                    ? [...selection, path]
                    : selection.filter((p) => p !== path),
                })
              }
            />
            <button
              type="button"
              title={path}
              aria-label={`View changes to ${path}`}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left font-medium"
              onClick={() => diff(item)}
            >
              <FileIcon path={path} />
              <span className="truncate">{file}</span>
              {parent && (
                <small className="hidden min-w-0 truncate text-xs font-normal text-muted-foreground @lg:flex">
                  {parent}
                </small>
              )}
            </button>
            <Badge
              variant={
                conflict || status === "deleted"
                  ? "destructive"
                  : status === "added"
                    ? "green"
                    : "amber"
              }
            >
              {conflict
                ? "Conflict"
                : status.charAt(0).toUpperCase() + status.slice(1)}
            </Badge>
            <More label={`Changes to ${path}`}>
              <DropdownMenuItem onClick={() => diff(item)}>
                <FileDiff />
                View changes
              </DropdownMenuItem>
              {status !== "deleted" && (
                <>
                  <DropdownMenuItem onClick={() => open(path)}>
                    <Pencil />
                    Open file
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => show(path)}>
                    <FolderOpen />
                    Show in Files
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={disabled}
                variant="destructive"
                onClick={() => discard([item])}
              >
                <Undo2 />
                Discard changes…
              </DropdownMenuItem>
            </More>
          </div>
        );
      })}
      {changes.length === 0 ? (
        <p className="px-3 py-5 text-xs text-muted-foreground">
          No uncommitted changes
        </p>
      ) : (
        <div className="mb-3 border-b pt-5 pb-6">
          <label className="mb-1.5 block font-medium" htmlFor={id}>
            Commit message
          </label>
          <Textarea
            id={id}
            className="h-21 resize-none field-sizing-fixed md:text-base"
            disabled={disabled}
            maxLength={500}
            value={draft.message}
            placeholder="Describe the selected changes"
            onChange={(e) => update({ ...draft, message: e.target.value })}
            onKeyDown={(e) => {
              if (
                e.metaKey &&
                e.key === "Enter" &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">
              {selection.length > 5000
                ? "Select up to 5,000 files"
                : selection.length
                  ? "Commit on this iPad"
                  : "Select files to commit"}
            </span>
            <Button disabled={!eligible} onClick={submit}>
              <GitCommitHorizontal />
              Commit
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export function Commits({
  pending,
  unpublished,
  history,
  open,
  error,
  retry,
}: {
  pending: number | null;
  unpublished: boolean;
  history?: Awaited<ReturnType<Repository["history"]>>;
  open: (path: string) => void;
  error?: string;
  retry: () => void;
}) {
  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-3 border-b px-3">
        <h2 className="font-medium">Commits</h2>
        <span className="text-xs text-muted-foreground">
          {pending === null
            ? "Push count unavailable"
            : pending > 0
              ? `${pending} to push`
              : unpublished
                ? "Local branch"
                : null}
        </span>
      </div>
      {error ? (
        <p
          role="alert"
          className="flex items-center justify-between gap-2 py-2"
        >
          {error}
          <Button variant="outline" onClick={retry}>
            Try again
          </Button>
        </p>
      ) : !history ? (
        <p role="status" className="p-3 text-muted-foreground">
          Loading commits…
        </p>
      ) : !history.commits.length ? (
        <p className="px-3 py-5 text-xs text-muted-foreground">
          No commits yet
        </p>
      ) : (
        history.commits.map((c) => (
          <details key={c.sha} className="group border-b px-3">
            <summary className="flex cursor-pointer list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden">
              <GitCommitHorizontal className="size-4 shrink-0" />
              <div className="min-w-0 flex-1 wrap-anywhere">
                {c.message}
                <p className="mt-1 text-xs text-muted-foreground">
                  {c.author} · {c.paths.length}{" "}
                  {c.paths.length === 1 ? "file" : "files"}
                </p>
              </div>
              {c.local && <Badge variant="secondary">Local</Badge>}
              <ChevronDown className="size-4 shrink-0 group-open:rotate-180" />
            </summary>
            {c.paths.map((path) => (
              <button
                type="button"
                key={path}
                className="flex min-h-11 w-full items-center gap-2 text-left wrap-anywhere"
                onClick={() => open(path)}
              >
                <FileIcon path={path} />
                {path}
              </button>
            ))}
          </details>
        ))
      )}
    </>
  );
}

export function Diff({
  p,
  repo,
  status,
  item,
  back,
  open,
  keys,
}: {
  p: ScreenProps;
  repo: Repository;
  status: Snapshot;
  item: Change;
  back: () => void;
  open: () => void;
  keys: string[];
}) {
  const { path } = item;
  const query = useQuery({
    queryKey: [...keys, "diff", status.branch, status.headSha, path],
    queryFn: ({ signal }) => repo.diff(status, path, signal),
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
  const header = (
    <FrameHeader>
      <TabHeader
        layout={frameLayouts(p.placement ?? "main").header}
        path={[
          { label: repo.project.name, onSelect: back },
          { label: "Local changes", onSelect: back },
        ]}
        current={{ label: path.split("/").at(-1) ?? path, icon: <FileDiff /> }}
        actions={
          item.status !== "deleted" ? (
            <Button variant="ghost" onClick={open}>
              Open file
            </Button>
          ) : undefined
        }
      />
    </FrameHeader>
  );
  if (!query.isSuccess)
    return (
      <>
        {header}
        {query.isError ? (
          <p role="alert" className="p-4">
            {msg(query.error)}{" "}
            <Button variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </p>
        ) : (
          <p role="status" className="p-4">
            Loading changes…
          </p>
        )}
      </>
    );
  return (
    <LocalDiffContent
      connection={p}
      data={{ change: item, files: [query.data] }}
      header={header}
    />
  );
}
