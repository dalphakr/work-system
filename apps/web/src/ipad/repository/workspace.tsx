import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { issueCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem as Item,
  DropdownMenuSeparator as Rule,
} from "@work-system/ui/components/ui/dropdown-menu";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  CloudOff,
  FolderOpen,
  GitBranch,
  GitBranchPlus,
  GitPullRequest,
  ListTodo,
  RotateCw,
  Undo2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import {
  canWriteProjectFiles,
  LocalCommandError,
  msg,
  type Project,
} from "../../features/local/client";
import {
  fileLoc,
  fileProjectQuery,
  locationOf,
} from "../../features/local/file-data";
import { useRemoteFileEvents } from "../../features/local/file-events";
import {
  newFileLocation,
  projectResource,
} from "../../features/local/file-opening";
import {
  localFileSourceChange,
  localFileSourceChanged,
} from "../../features/local/project-events";
import { useData } from "../../features/projects/data";
import { withGitHubConnection } from "../../features/projects/github-gate";
import { ProjectPullComposer } from "../../features/projects/pull-composer";
import { FrameHeader, frameLayouts } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { readStorage, removeStorage, writeStorage } from "../../storage";
import { Changes, type CommitDraft, Commits, Diff, More } from "./changes";
import {
  AbortDialog,
  BranchDialog,
  DiscardDialog,
  type Prompt,
  ResolveDialog,
} from "./dialogs";
import { useBranchPull, useLinkRepository } from "./links";
import {
  type Change,
  type Repository,
  repository,
  type Snapshot,
} from "./state";
import "./workspace.css";

type PushRecovery =
  | { action: "pushing" }
  | { action: "check"; failed?: boolean }
  | { action: "retry"; head: string | null }
  | null;

// Share the recovery step across workspace panes. A reload while waiting for
// the server must not turn an uncertain result into an invitation to push.
function usePushRecovery(keys: string[], repository: string, branch: string) {
  const cache = useQueryClient();
  const key = [...keys, "push-recovery", repository, branch];
  const storageKey = JSON.stringify(key);
  const { data } = useQuery<PushRecovery>({
    queryKey: key,
    queryFn: skipToken,
    initialData: (): PushRecovery =>
      readStorage(storageKey, "session") === "check"
        ? { action: "check" }
        : null,
  });
  function set(next: PushRecovery) {
    if (next?.action === "check" || next?.action === "pushing")
      writeStorage(storageKey, "check", "session");
    else removeStorage(storageKey, "session");
    cache.setQueryData<PushRecovery>(key, next);
  }
  return [data, set] as const;
}

function watchNetwork(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}
function offline() {
  return navigator.onLine === false;
}
function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div
      role="alert"
      className="flex min-w-0 items-center justify-between gap-3 p-4 text-sm"
    >
      <p className="min-w-0 wrap-anywhere">{msg(error)}</p>
      <Button variant="outline" onClick={retry}>
        <RotateCw />
        Try again
      </Button>
    </div>
  );
}

function RepositoryPage(p: ScreenProps) {
  const { projectId } = locationOf(p.location);
  useRemoteFileEvents(p.session);
  const access = useQuery({
    ...fileProjectQuery(p.session, projectId),
    retry: false,
  });
  if (!z.uuid().safeParse(projectId).success)
    return (
      <p role="alert" className="p-4">
        Choose a project in Files.
      </p>
    );
  if (access.isError)
    return <Failure error={access.error} retry={() => void access.refetch()} />;
  if (!access.isSuccess || access.data.id !== projectId)
    return (
      <p role="status" className="p-4">
        Loading project…
      </p>
    );
  return <Checkout p={p} project={access.data} key={access.data.repository} />;
}

function Checkout({ p, project }: { p: ScreenProps; project: Project }) {
  const { session } = p;
  const cache = useQueryClient();
  const repo = useMemo(() => repository(session, project), [session, project]);
  const keys = useMemo(
    () => [
      "ipad-repository",
      session.workspace.id,
      session.member.id,
      project.id,
    ],
    [session.workspace.id, session.member.id, project.id],
  );
  const status = useQuery({
    queryKey: [...keys, "status"],
    retry: false,
    networkMode: "always",
    queryFn: ({ signal }) => repo.read(signal),
    refetchOnMount: "always",
    refetchInterval: p.focused ? 15000 : false,
  });
  const link = useLinkRepository(session, project, status.isSuccess);
  const refresh = useCallback(
    () => cache.invalidateQueries({ queryKey: keys }),
    [cache, keys],
  );
  useEffect(() => {
    const changed = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail = localFileSourceChange.safeParse(event.detail).data;
      if (
        detail &&
        detail.workspaceId === session.workspace.id &&
        detail.memberId === session.member.id &&
        (detail.reset || detail.projectIds.has(project.id))
      )
        void refresh();
    };
    window.addEventListener(localFileSourceChanged, changed);
    return () => window.removeEventListener(localFileSourceChanged, changed);
  }, [project.id, session.member.id, session.workspace.id, refresh]);
  if (status.isError) {
    const error = status.error;
    if (
      error instanceof LocalCommandError &&
      [
        "folder_missing",
        "not_connected",
        "wrong_repository",
        "repository_mismatch",
      ].includes(error.code)
    )
      return (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-4 text-sm">
          <p>{error.message}</p>
          <Button onClick={() => void link()}>
            <FolderOpen />
            Link local folder…
          </Button>
        </div>
      );
    return <Failure error={error} retry={() => void status.refetch()} />;
  }
  if (!status.isSuccess || !status.isFetchedAfterMount)
    return (
      <p role="status" className="p-4">
        Reading working copy…
      </p>
    );
  return (
    <Workspace
      key={status.data.branch}
      p={p}
      repo={repo}
      keys={keys}
      status={status.data}
      refresh={refresh}
      link={link}
    />
  );
}

function Workspace({
  p,
  repo,
  keys,
  status: s,
  refresh,
  link,
}: {
  p: ScreenProps;
  repo: Repository;
  keys: string[];
  status: Snapshot;
  refresh: () => Promise<void>;
  link: () => Promise<void>;
}) {
  const { project } = repo;
  const { branch, headSha, active } = s;
  const offlineNow = useSyncExternalStore(watchNetwork, offline);
  const history = useQuery({
    queryKey: [...keys, "history", branch, headSha, s.unpushed, s.unpublished],
    networkMode: "always",
    retry: false,
    queryFn: ({ signal }) => repo.history(s, signal),
  });
  const pending = history.isSuccess ? history.data.unpushed : s.pending;
  const issueQuery = useData(
    p,
    issueCommands.forBranch,
    { projectId: project.id, branch },
    branch !== project.defaultBranch,
  );
  const issue =
    issueQuery.isSuccess &&
    issueQuery.data?.branch === branch &&
    issueQuery.data.projectId === project.id
      ? issueQuery.data
      : undefined;
  const { pull, label, query: pulls } = useBranchPull(p, issue);
  const pullId = pull && "number" in pull ? pull.threadId : undefined;
  const prMerge = useQuery({
    queryKey: [...keys, "pr-merge", branch, headSha, pullId],
    enabled: !!pullId && !active,
    networkMode: "always",
    retry: false,
    queryFn: ({ signal }) => repo.readMerge(s, signal, pullId),
  });
  const toast = useFrameToastManager();
  const [draft, setDraft] = useState<CommitDraft>({ message: "", paths: [] });
  const [prompt, setPrompt] = useState<Prompt>();
  const [failure, setFailure] = useState<string>();
  const [recovery, setRecovery] = usePushRecovery(
    keys,
    project.repository,
    branch,
  );
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const [diff, setDiff] = useState<string>();
  const writable = canWriteProjectFiles(project);
  const merge = active ?? (prMerge.isSuccess ? prMerge.data : null);
  const blocked =
    working ||
    !writable ||
    !!merge ||
    s.conflicted ||
    (!!pullId && (prMerge.isError || prMerge.isPending));
  const networkBlocked =
    blocked || offlineNow || recovery?.action === "pushing";
  const checking = recovery?.action === "check" && s.canPush;
  const needPull = !!s.behind && !merge && !checking;
  const retryPush =
    recovery?.action === "retry" &&
    recovery.head === headSha &&
    s.canPush &&
    !needPull;
  const recovering = (checking || retryPush) && !merge && !s.conflicted;
  const pullLabel = pull
    ? "Open pull request"
    : issue
      ? "Create pull request"
      : "Open issues";
  const missing = !!issue && (pulls.isPending || pulls.isError);
  const unavailable =
    offlineNow ||
    missing ||
    (!pull &&
      !!issue &&
      (blocked || issue.status === "closed" || issue.status === "completed"));
  const close = () => {
    setPrompt(undefined);
    setFailure(undefined);
  };
  function ask(value: Prompt) {
    setFailure(undefined);
    setPrompt(value);
  }
  function notify(title: string) {
    toast?.add({ type: "success", title });
  }
  async function run(action: () => Promise<void>, write = true) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setFailure(undefined);
    try {
      await action();
    } catch (error) {
      setFailure(msg(error));
    } finally {
      if (write) await refresh();
      busy.current = false;
      setWorking(false);
    }
  }
  function branchChanged(
    target: string,
    create: boolean,
    choice?: "bring" | "leave",
    paths?: string[],
  ) {
    return repo.switchTo(s, target, create, choice, paths).then((result) => {
      close();
      notify(
        result.warning ??
          (result.diverged
            ? `Switched to ${target}. Pull to merge the remote changes.`
            : `Switched to ${target}`),
      );
    });
  }
  function choose(target: string, create = false) {
    if (blocked || target === branch) return;
    void run(async () => {
      const files = await repo.reviewSwitch(s);
      if (files.length) ask({ kind: "switch", target, create, files });
      else await branchChanged(target, create);
    });
  }
  function discard(changes: Change[]) {
    if (blocked || !changes.length) return;
    void run(
      async () =>
        ask({ kind: "discard", items: await repo.prepareDiscard(s, changes) }),
      false,
    );
  }
  function push() {
    if (networkBlocked || !s.canPush || checking || needPull) return;
    void run(async () => {
      setRecovery({ action: "pushing" });
      try {
        await repo.push(s);
        setRecovery(null);
        notify(`Pushed to ${branch}`);
      } catch (error) {
        // Keep the check step for an uncertain receipt or a remote rejection.
        // Permission and checkout failures must retain their actual reason.
        if (
          !(
            error instanceof LocalCommandError &&
            [
              "push_failed",
              "non_fast_forward",
              "git_failed",
              "runtime_unavailable",
            ].includes(error.code)
          )
        ) {
          setRecovery(null);
          throw error;
        }
        setRecovery({ action: "check" });
      }
    });
  }
  function fetchAndCheck() {
    if (networkBlocked || !checking) return;
    void run(async () => {
      try {
        const result = await repo.checkPush(s);
        await refresh();
        setRecovery(
          result === "retry" ? { action: "retry", head: headSha } : null,
        );
        if (result === "confirmed") notify(`Confirmed on ${branch}`);
      } catch {
        setRecovery({ action: "check", failed: true });
      }
    }, false);
  }
  function pullBranch() {
    if (networkBlocked || checking) return;
    void run(async () => {
      const result = await repo.pull(s);
      setRecovery(null);
      if (!("mergeId" in result))
        notify(
          result.alreadyMerged ? "Already up to date" : `Updated ${branch}`,
        );
    });
  }
  function open(path: string) {
    void run(async () => {
      const result = await newFileLocation(
        projectResource(project.id, path, true),
        fileLoc(project.id, path),
        undefined,
        undefined,
        p.session.member.id,
      );
      p.navigate(result, { element: "file" });
    }, false);
  }
  function openPull() {
    if (unavailable) return;
    if (pull) p.navigate({ kind: "pull-request", id: pull.threadId });
    else if (issue) ask({ kind: "pr" });
    else
      p.navigate({
        kind: "project-issues",
        id: project.id,
        title: `${project.name} | Issues`,
      });
  }
  const controls = { busy: working, error: failure, close };
  const conflicts = new Set(merge?.remaining ?? []);
  const item = diff && s.changes.find((change) => change.path === diff);
  if (item)
    return (
      <Diff
        p={p}
        keys={keys}
        repo={repo}
        item={item}
        status={s}
        open={() => open(item.path)}
        back={() => setDiff(undefined)}
      />
    );
  const remaining = merge?.remaining[0];
  return (
    <>
      <FrameHeader>
        <TabHeader
          layout={frameLayouts(p.placement ?? "main").header}
          path={[
            {
              label: project.name,
              onSelect: () => p.navigate(fileLoc(project.id, "")),
            },
          ]}
          current={{ label: "Git", icon: <GitBranch /> }}
          actions={
            <>
              <Button variant="ghost" disabled={unavailable} onClick={openPull}>
                {pull || issue ? <GitPullRequest /> : <ListTodo />}
                {pull ? label : pullLabel}
              </Button>
              <More label="Git actions">
                <Item
                  disabled={working || !!merge || s.conflicted}
                  onClick={() => void link()}
                >
                  <FolderOpen />
                  Link local folder…
                </Item>
                <Item onClick={() => void run(() => repo.show(s), false)}>
                  <FolderOpen />
                  Show in Files
                </Item>
                <Item
                  disabled={working}
                  onClick={() => void run(refresh, false)}
                >
                  <RotateCw />
                  Refresh
                </Item>
                {!checking && (
                  <Item
                    disabled={networkBlocked}
                    onClick={() =>
                      void run(async () => {
                        await repo.fetch(s);
                        notify("Fetched remote branches");
                      })
                    }
                  >
                    <ArrowDown />
                    Fetch
                  </Item>
                )}
                <Item
                  disabled={networkBlocked || checking}
                  onClick={pullBranch}
                >
                  <ArrowDown />
                  Pull
                </Item>
                <Item disabled={unavailable} onClick={openPull}>
                  <GitPullRequest />
                  {pullLabel}
                </Item>
                {issue && (
                  <Item
                    onClick={() =>
                      p.navigate({
                        kind: "issue",
                        id: issue.threadId,
                        title: issue.title,
                      })
                    }
                  >
                    <ListTodo />
                    {issue.identifier}
                  </Item>
                )}
                <Rule />
                {active ? (
                  <Item
                    variant="destructive"
                    disabled={working || !writable}
                    onClick={() => ask({ kind: "abort", merge: active })}
                  >
                    <Undo2 />
                    Abort merge…
                  </Item>
                ) : (
                  <Item
                    variant="destructive"
                    disabled={blocked || !s.changes.length}
                    onClick={() => discard(s.changes)}
                  >
                    <Undo2 />
                    Discard all changes…
                  </Item>
                )}
              </More>
            </>
          }
        />
      </FrameHeader>
      <div
        className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain text-sm"
        data-ipad-repository=""
        aria-busy={working}
      >
        <div className="px-4 pb-8 @lg:px-6">
          <div className="mb-3 flex min-h-17 items-center justify-between gap-3 border-b">
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    className="-ml-2 min-w-0"
                    aria-label={`Switch branch, ${branch}`}
                    disabled={working}
                  />
                }
              >
                <GitBranch />
                <span className="truncate">{branch}</span>
                <ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-68">
                {s.branches.map((b) => (
                  <Item
                    key={b}
                    disabled={blocked && b !== branch}
                    onClick={() => choose(b)}
                  >
                    <GitBranch />
                    <span className="min-w-0 flex-1 wrap-anywhere">{b}</span>
                    {b === branch && <Check />}
                  </Item>
                ))}
                <Rule />
                <Item
                  disabled={blocked || !headSha}
                  onClick={() => ask({ kind: "create" })}
                >
                  <GitBranchPlus />
                  Create branch…
                </Item>
                <Item
                  disabled={working || !!merge || s.conflicted}
                  onClick={() => void link()}
                >
                  <FolderOpen />
                  Link local folder…
                </Item>
              </DropdownMenuContent>
            </DropdownMenu>
            {!recovering && (
              <Button
                variant="outline"
                disabled={networkBlocked || !s.canPush || needPull}
                onClick={push}
              >
                <ArrowUp />
                Push{pending ? ` ${pending}` : ""}
              </Button>
            )}
          </div>
          {failure && !prompt && (
            <Failure error={failure} retry={() => void run(refresh, false)} />
          )}
          {recovering && recovery && (
            <div role="alert" className="ipad-git-notice">
              <CircleAlert className="text-destructive" />
              <div>
                <strong>
                  {checking
                    ? recovery.action === "check" && recovery.failed
                      ? "Couldn’t check GitHub."
                      : "Couldn’t confirm the push."
                    : "Couldn’t push to GitHub."}
                </strong>
                <p>
                  {checking
                    ? "Your work is saved on this iPad. Check whether GitHub received it."
                    : pending === 1
                      ? "Your commit is still on this iPad."
                      : "Your commits are still on this iPad."}
                </p>
              </div>
              <Button
                key={recovery.action}
                variant="outline"
                disabled={networkBlocked}
                onClick={checking ? fetchAndCheck : push}
              >
                <RotateCw />
                {checking ? "Fetch and check" : "Retry push"}
              </Button>
            </div>
          )}
          {offlineNow && (
            <div className="ipad-git-notice">
              <CloudOff />
              <div>
                <strong>Offline</strong>
                <p>
                  You can edit and commit on this iPad. Push when you’re back
                  online.
                </p>
              </div>
              <Button
                variant="outline"
                disabled={working}
                onClick={() => void run(refresh, false)}
              >
                <RotateCw />
                Try again
              </Button>
            </div>
          )}
          {needPull && (
            <div className="ipad-git-notice">
              <ArrowDown />
              <div>
                <strong>
                  {s.behind} {s.behind === 1 ? "commit" : "commits"} to pull
                </strong>
                <p>Update {branch} from GitHub.</p>
              </div>
              <Button
                variant="outline"
                disabled={networkBlocked}
                onClick={pullBranch}
              >
                Pull
              </Button>
            </div>
          )}
          {prMerge.isError && !!pullId && (
            <Failure
              error={prMerge.error}
              retry={() => void prMerge.refetch()}
            />
          )}
          {(merge || s.conflicted) && (
            <div className="ipad-git-notice">
              <CircleAlert />
              <div>
                <strong>
                  {remaining
                    ? `Merge conflict in ${remaining}`
                    : merge
                      ? "Merge in progress"
                      : "Unresolved conflicts"}
                </strong>
                <p>
                  {remaining || !merge
                    ? "Resolve the competing edits before committing."
                    : active
                      ? "All conflicts are resolved. Complete the merge on this iPad."
                      : "Continue resolving this pull request."}
                </p>
              </div>
              {active ? (
                <Button
                  variant="outline"
                  disabled={working || !writable}
                  onClick={() => {
                    if (remaining)
                      ask({ kind: "resolve", path: remaining, merge: active });
                    else
                      void run(async () => {
                        await repo.finish(s, active.mergeId);
                        notify("Merged on this iPad");
                      });
                  }}
                >
                  {remaining ? "Resolve" : "Complete merge"}
                </Button>
              ) : (
                pullId && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      p.navigate(
                        { kind: "pull-conflicts", id: pullId },
                        { target: "drawer" },
                      )
                    }
                  >
                    Resolve
                  </Button>
                )
              )}
            </div>
          )}
          <Changes
            status={s}
            draft={draft}
            update={setDraft}
            conflicts={conflicts}
            disabled={blocked}
            discard={discard}
            show={(path) => void run(() => repo.show(s, path), false)}
            open={open}
            diff={(change) => setDiff(change.path)}
            commit={({ message, paths }) =>
              void run(async () => {
                await repo.commit(s, paths, message);
                setDraft({ paths: [], message: "" });
                notify("Committed on this iPad");
              })
            }
          />
          <Commits
            history={history.isSuccess ? history.data : undefined}
            error={history.error ? msg(history.error) : undefined}
            pending={pending}
            unpublished={s.unpublished}
            open={open}
            retry={() => void history.refetch()}
          />
        </div>
      </div>
      {(prompt?.kind === "create" || prompt?.kind === "switch") && (
        <BranchDialog
          {...controls}
          status={s}
          repo={repo}
          prompt={prompt}
          clearError={() => setFailure(undefined)}
          choose={(target) => choose(target, true)}
          apply={(target, create, choice, paths) =>
            void run(() => branchChanged(target, create, choice, paths))
          }
        />
      )}
      {prompt?.kind === "discard" && (
        <DiscardDialog
          {...controls}
          branch={branch}
          items={prompt.items}
          submit={() =>
            void run(async () => {
              await repo.discard(s, prompt.items);
              setDraft({
                ...draft,
                paths: draft.paths.filter(
                  (path) => !prompt.items.some((item) => item.path === path),
                ),
              });
              close();
              notify("Discarded local changes");
            })
          }
        />
      )}
      {prompt?.kind === "abort" && (
        <AbortDialog
          {...controls}
          merge={prompt.merge}
          branch={branch}
          submit={() =>
            void run(async () => {
              await repo.finish(s, prompt.merge.mergeId, true);
              close();
              notify("Merge aborted");
            })
          }
        />
      )}
      {prompt?.kind === "resolve" && (
        <ResolveDialog
          {...controls}
          repo={repo}
          status={s}
          merge={prompt.merge}
          path={prompt.path}
          keys={keys}
          save={(file, edit) =>
            void run(async () => {
              await repo.resolve(s, prompt.merge.mergeId, file, edit);
              close();
              notify(`Marked ${file.path} as resolved`);
            })
          }
        />
      )}
      {prompt?.kind === "pr" && issue && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) close();
          }}
        >
          <DialogContent className="sm:max-w-160" data-repository-dialog="">
            <DialogHeader>
              <DialogTitle>Create pull request</DialogTitle>
            </DialogHeader>
            <DialogBody className="min-h-0 overflow-y-auto">
              <ProjectPullComposer
                p={{
                  ...p,
                  navigate: (place, options) => {
                    close();
                    p.navigate(place, options);
                  },
                }}
                issue={issue}
                parentPrivate={!!issue.isPrivate}
                onMode={(mode) => {
                  if (mode !== "pr") close();
                }}
              />
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
export default withGitHubConnection(RepositoryPage);
