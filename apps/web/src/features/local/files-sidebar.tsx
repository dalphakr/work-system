import {
  type UseQueryResult,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  groupProjectChanges,
  type Project,
  projectCommands,
} from "@work-system/protocol/projects";
import {
  type FileTreeAction,
  type FileTreeTarget,
  ProjectFilesMenu,
} from "@work-system/ui/patterns/files/index";
import {
  type ComponentProps,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import type {
  NavigateOptions,
  ScreenLocation,
  Session,
  SidebarProps,
} from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { account } from "../../ipad/repository/identity";
import {
  RepositoryLinks,
  repositoryLocation,
  useLinkRepository,
} from "../../ipad/repository/links";
import { readStorage, readStorageJson, writeStorage } from "../../storage.ts";
import { defaultFileIcons } from "../plugins/file-tab-icon";
import { FileTypeIcon } from "../plugins/installed-app-icon";
import { projectKey } from "../projects/data";
import { withGitHubConnection } from "../projects/github-gate";
import { useProjectEvents } from "../projects/live";
import { projectSettingsTitle } from "../projects/project-destination";
import { useBranchSwitch } from "../projects/switch-branch";
import {
  canWriteProjectFiles,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  msg,
} from "./client";
import { useCurrentFileIssue } from "./current-file-issue";
import { showNewCustomFile } from "./custom-file-dialog";
import type { FileTypeChoice } from "./dev-file-types";
import { useFileActions } from "./file-actions";
import {
  fileLoc,
  fileProjectQuery,
  fileTreeChanges,
  fileTreeQuery,
  locationOf,
} from "./file-data";
import { useRemoteFileEvents } from "./file-events";
import { fileIssueOptions } from "./file-issue-options";
import { fileTargets } from "./file-navigation";
import {
  currentFilePlugin,
  newFileLocation,
  projectResource,
} from "./file-opening";
import { templateChoices } from "./file-templates";
import { FileOpenWith, useFileTypes } from "./file-view-choice";

const dialogActions = new Set<FileTreeAction>([
  "new-file",
  "new-folder",
  "delete",
  "discard-changes",
]);

function SidebarFileDialog({
  action,
  target,
  projectId,
  local,
  branch,
  session,
  navigate,
  close,
}: Pick<SidebarProps, "session" | "navigate"> & {
  action: FileTreeAction;
  target: FileTreeTarget;
  projectId: string;
  local: boolean;
  branch: string;
  close: () => void;
}) {
  // Share the menu's already-checked project. Live access invalidations keep
  // this dialog scoped to that project even after the tree is gone.
  const access = useQuery({
    ...fileProjectQuery(session, projectId),
    refetchOnMount: false,
  });
  const actions = useFileActions(
    access.isError ? undefined : access.data,
    local,
    branch,
    session,
    navigate,
    true,
    close,
  );
  const start = useEffectEvent(() => actions.act(action, target));
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) start();
    });
    return () => controller.abort();
  }, []);
  return actions.dialogs;
}

function pref(s: Session, key: string) {
  return JSON.stringify(["project-files", s.workspace.id, s.member.id, key]);
}
function expanded(key: string) {
  return z.array(z.string()).safeParse(readStorageJson(key)).data ?? [];
}
export const FilesSidebar = withGitHubConnection(function FilesSidebar(
  p: SidebarProps,
) {
  useRemoteFileEvents(p.session);
  useProjectEvents(p.session);
  const projects = useQuery({
    queryKey: ["local-projects", p.session.workspace.id, p.session.member.id],
    queryFn: async ({ signal }) =>
      (await p.command(projectCommands.list, {}, signal)).projects,
  });
  const [selected, setSelected] = useState(
    () => readStorage(pref(p.session, "project")) ?? "",
  );
  const loc = locationOf(p.location);
  const current =
    projects.data?.find((v) => v.id === loc.projectId) ??
    projects.data?.find((v) => v.id === selected) ??
    projects.data?.toSorted((a, b) => a.name.localeCompare(b.name))[0];
  return (
    <Menu
      key={current?.id ?? ""}
      {...p}
      projects={projects}
      current={current}
      choose={(id) => {
        setSelected(id);
        writeStorage(pref(p.session, "project"), id);
        p.navigate(fileLoc(id, ""));
      }}
    />
  );
});

// A keystroke changes only the search projection of the existing tree.
function FilterableMenu(
  props: Omit<
    ComponentProps<typeof ProjectFilesMenu>,
    "filter" | "onFilterChange"
  >,
) {
  const [filter, setFilter] = useState("");
  return (
    <ProjectFilesMenu
      {...props}
      filter={filter}
      onFilterChange={setFilter}
      onMove={filter ? undefined : props.onMove}
    />
  );
}

function Menu(
  p: SidebarProps & {
    projects: UseQueryResult<Project[]>;
    current?: Project;
    choose: (id: string) => void;
  },
) {
  const id = p.current?.id ?? "",
    key = pref(p.session, `expanded:${id}`);
  const [folders, setFolders] = useState(() => expanded(key));
  const at = locationOf(p.location);
  useEffect(() => {
    if (at.projectId !== id || !at.folder) return;
    const parts = at.folder.split("/");
    setFolders((prev) => {
      const next = [
        ...new Set([
          ...prev,
          ...parts.map((_, i) => parts.slice(0, i + 1).join("/")),
        ]),
      ];
      writeStorage(key, JSON.stringify(next));
      return next;
    });
  }, [at.folder, at.projectId, id, key]);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const [issuePickerOpen, setIssuePickerOpen] = useState(false);
  const projects = p.projects.data ?? [];
  const checkout = useQueries({
    queries: projects.map((project) => ({
      queryKey: [
        "project-checkout",
        p.session.workspace.id,
        p.session.member.id,
        project.id,
      ],
      enabled: projectPickerOpen && project.id !== id && hasProjectRuntime(),
      retry: false,
      queryFn: async () =>
        z.object({ branch: z.string() }).parse(
          await localCommand("local.getStatus", {
            projectId: project.id,
            ...(isIPad() && { ...account(p.session), checkoutOnly: true }),
          }),
        ),
    })),
  });
  const access = useQuery(fileProjectQuery(p.session, id));
  const current = access.isError ? undefined : access.data;
  const tree = useQuery({
    ...fileTreeQuery(p.session, id),
    refetchInterval: (q) => (q.state.data?.local ? 2000 : false),
  });
  const menuQuery = p.current ? tree : p.projects;
  const data = current && !tree.isError ? tree.data : undefined;
  const local = data?.local ?? false,
    branch = tree.data?.branch ?? p.current?.defaultBranch ?? "";
  const linkRepository = useLinkRepository(p.session, current, local);
  const issue = useCurrentFileIssue(
    p.session,
    id,
    branch,
    local && branch !== p.current?.defaultBranch,
  );
  const currentIssue =
    local && issue.isSuccess && issue.data?.issue.branch === branch
      ? issue.data
      : undefined;
  const writable =
    !!data && p.projects.isSuccess && canWriteProjectFiles(current);
  const options = useQuery({
    queryKey: [...projectKey(p), "file-issue-options", id],
    enabled: issuePickerOpen && writable && hasProjectRuntime(),
    retry: false,
    queryFn: ({ signal }) => fileIssueOptions(p.command, id, signal),
  });
  const cache = useQueryClient();
  const switching = useBranchSwitch(p, () =>
    Promise.all([
      tree.refetch(),
      cache.invalidateQueries({
        queryKey: [
          "file-contents",
          p.session.workspace.id,
          p.session.member.id,
          true,
          id,
        ],
      }),
    ]),
  );
  const notifications = useFrameToastManager();
  const fileTypes = useFileTypes(p.session, id);
  const types = fileTypes.data?.types ?? [];
  const installed = new Map(fileTypes.installed.map((item) => [item.id, item]));
  const templates = templateChoices(types);
  const defaultFile = defaultFileIcons(types);
  const typeIcon = (type: FileTypeChoice, path?: string) => {
    const plugin = type.dev ?? installed.get(type.pluginId);
    return (
      <FileTypeIcon
        session={p.session}
        plugin={plugin?.activeReleaseId === type.releaseId ? plugin : undefined}
        type={type}
        source={type.dev ? "dev" : "installed"}
        path={path}
      />
    );
  };
  const paths = data?.paths ?? [];
  const groups = groupProjectChanges(
    paths.map((path) => ({ path })),
    types,
    [],
    paths,
  );
  const foldersByPath = new Map<string, FileTypeChoice>();
  for (const group of groups) {
    if (group.type) foldersByPath.set(group.path, group.type);
  }
  const resource = (path: string) =>
    projectResource(
      id,
      path,
      local,
      {},
      foldersByPath.has(path) ? "folder" : "file",
    );
  const opening = useRef<{
    path: string;
    destination: Promise<ScreenLocation>;
  } | null>(null);
  const live = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const ctrl = new AbortController();
    live.current = ctrl;
    return () => ctrl.abort();
  }, []);
  const open = (path: string, options?: NavigateOptions) => {
    const controller = live.current;
    if (!controller) return;
    const request = {
      path,
      destination: newFileLocation(
        resource(path),
        fileLoc(id, path),
        controller.signal,
        paths,
        p.session.member.id,
      ),
    };
    opening.current = request;
    void request.destination
      .then((loc) => {
        if (
          !controller.signal.aborted &&
          (opening.current === request || options?.target === "background")
        )
          p.navigate(loc, options);
      })
      .catch(() => {});
  };
  const treeChanges = fileTreeChanges(data, types);
  const actions = useFileActions(
    current,
    local,
    branch,
    p.session,
    p.navigate,
    true,
  );
  return (
    <>
      <FilterableMenu
        tablet={isIPad()}
        onOpenRepository={
          isIPad() && current && p.projects.isSuccess
            ? () => p.navigate(repositoryLocation(current))
            : undefined
        }
        onSwitcherOpenChange={setProjectPickerOpen}
        projects={projects.map((v, i) => ({
          id: v.id,
          key: v.identifier,
          name: v.name,
          source: (
            v.id === id
              ? local
              : hasProjectRuntime() && checkout[i]?.isSuccess
          )
            ? "local"
            : "remote",
          branch:
            v.id === id
              ? branch
              : hasProjectRuntime() && checkout[i]?.isSuccess
                ? checkout[i].data.branch
                : v.defaultBranch,
        }))}
        onOpenSettings={() => {
          if (p.current)
            p.navigate({
              kind: "project",
              id,
              title: projectSettingsTitle(p.current.name),
            });
        }}
        currentIssue={currentIssue?.badge}
        currentIssueTitle={currentIssue?.issue.title}
        defaultBranch={p.current?.defaultBranch}
        writable={writable}
        switching={switching.pending}
        onIssuesOpenChange={setIssuePickerOpen}
        issues={
          options.isSuccess
            ? options.data.map((item) => ({
                id: item.threadId,
                issueKey: item.identifier,
                title: item.title,
              }))
            : []
        }
        issuesState={
          options.isError ? "error" : options.isPending ? "loading" : undefined
        }
        onIssuesRetry={() => void options.refetch({ cancelRefetch: false })}
        onOpenIssues={() =>
          p.navigate({
            kind: "project-issues",
            id,
            title: `${p.current?.name} | Issues`,
          })
        }
        onSelectIssue={(threadId) => {
          const next = options.data?.find((item) => item.threadId === threadId);
          if (
            p.current &&
            writable &&
            hasProjectRuntime() &&
            !switching.pending &&
            options.isSuccess &&
            next &&
            !(local && next.branch === branch)
          )
            switching.start(p.current, next, false);
        }}
        onSelectDefaultBranch={() => {
          if (
            p.current &&
            writable &&
            hasProjectRuntime() &&
            !switching.pending &&
            currentIssue
          )
            switching.start(p.current, currentIssue.issue, true);
        }}
        projectId={id}
        client={hasProjectRuntime() ? "desktop" : "runtime-disconnected"}
        state={
          menuQuery.isPending
            ? "loading"
            : menuQuery.error instanceof LocalCommandError &&
                menuQuery.error.code === "folder_missing"
              ? "folder-missing"
              : menuQuery.isError
                ? "error"
                : "ready"
        }
        errorDescription={menuQuery.error ? msg(menuQuery.error) : undefined}
        paths={groups.map((g) => g.path)}
        changes={treeChanges}
        renderFileIcon={(path) => {
          const type = foldersByPath.get(path) ?? defaultFile(path);
          return type && typeIcon(type, path);
        }}
        customFileTypes={templates
          .filter(() => !hasProjectRuntime() || canWriteProjectFiles(current))
          .map((t) => ({
            extension: t.extension,
            name: t.name,
            icon: typeIcon(t),
          }))}
        onNewCustomFile={(extension, target) => {
          const template = templates.find((t) => t.extension === extension);
          if (!template || !canWriteProjectFiles(current)) return;
          void showNewCustomFile({
            template,
            expectedBranch: local ? branch : undefined,
            session: p.session,
            navigate: p.navigate,
            extension,
            projectId: id,
            folder: target.kind === "folder" ? target.path : "",
            signal: live.current?.signal,
          })
            .then((result) => {
              if (result) void tree.refetch();
            })
            .catch((e) => notifications?.add({ type: "error", title: msg(e) }));
        }}
        renderOpenWith={(path) => (
          <FileOpenWith
            session={p.session}
            resource={resource(path)}
            currentViewId={currentFilePlugin(resource(path), p.location)}
            types={types}
            paths={paths}
            menu="context"
            navigate={p.navigate}
          />
        )}
        expandedPaths={folders}
        onExpandedPathsChange={(list) => {
          setFolders(list);
          writeStorage(key, JSON.stringify(list));
        }}
        activePath={at.projectId === id ? at.path : undefined}
        onSelectProject={p.choose}
        onBrowseProjects={() =>
          p.navigate({ kind: "projects", title: "Projects" })
        }
        onCreateProject={() =>
          p.navigate({ kind: "project-create", title: "New project" })
        }
        retrying={menuQuery.isFetching}
        onRetry={() => void menuQuery.refetch({ cancelRefetch: false })}
        onLinkFolder={
          isIPad()
            ? () => void linkRepository()
            : hasProjectRuntime()
              ? () => void actions.link()
              : undefined
        }
        onOpenFile={(path, target) =>
          open(
            path,
            target === "background"
              ? { target: "background", element: "file" }
              : { element: "file" },
          )
        }
        onKeepFile={(path) => {
          const req = opening.current;
          if (req?.path === path)
            void req.destination
              .then((loc) => {
                if (!live.current?.signal.aborted) p.keepOpen?.(loc);
              })
              .catch(() => {});
        }}
        renamingPath={actions.renaming || undefined}
        renamePending={actions.renamePending}
        renameError={actions.renameError || undefined}
        onRename={actions.onRename}
        onRenameCancel={actions.onRenameCancel}
        onMove={actions.onMove}
        onAction={(action, target) => {
          if (target.kind === "file" && fileTargets.has(action)) {
            open(target.path, {
              element: "file",
              target: fileTargets.get(action),
            });
            return;
          }
          const file: FileTreeTarget =
            target.kind === "file" && foldersByPath.has(target.path)
              ? { kind: "folder", path: target.path }
              : target;
          if (p.showDialog && actions.canWrite && dialogActions.has(action)) {
            p.showDialog((close, sidebar) => (
              <SidebarFileDialog
                action={action}
                target={file}
                projectId={id}
                local={local}
                branch={branch}
                session={p.session}
                navigate={sidebar.navigate}
                close={close}
              />
            ));
          } else actions.act(action, file);
        }}
      />
      {isIPad() && current && p.projects.isSuccess && (
        <RepositoryLinks
          p={p}
          project={current}
          issue={currentIssue?.issue}
          linked={local}
          link={linkRepository}
          branch={branch}
        />
      )}
      {actions.dialogs}
      {switching.dialog}
    </>
  );
}
