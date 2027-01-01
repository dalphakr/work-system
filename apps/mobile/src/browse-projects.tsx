import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  managementCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import {
  ArchiveIcon,
  CheckIcon,
  FolderClosedIcon,
  LoaderCircleIcon,
  LockKeyholeIcon,
  SearchIcon,
  UserRoundIcon,
} from "lucide-react";
import { useLayoutEffect } from "react";
import { RequestError } from "./api";
import { EmptyList, LoadError, Skeleton } from "./foundation-list";
import {
  canBrowseProjects,
  type DirectoryProject,
  directoryChannel,
  directoryKey,
  directoryRows,
  joinDirectoryProject,
  projectJoinFailure,
} from "./project-directory";
import { BrowsePage } from "./ui";
import { useApp, useScreenState } from "./workspace";

export function DirectoryRow({
  project,
  pending,
  onOpen,
  onJoin,
}: {
  project: DirectoryProject;
  pending: boolean;
  onOpen: (channelId: string) => void;
  onJoin: () => void;
}) {
  const { name, identifier, repository, memberCount, role, archived } = project;
  const channelId = directoryChannel(project);
  const locked = project.visibility === "private";
  const Icon = locked
    ? LockKeyholeIcon
    : archived
      ? ArchiveIcon
      : FolderClosedIcon;
  const members = memberCount === 1 ? "member" : "members";
  const count = memberCount.toLocaleString("en-US");
  const details = (
    <>
      <span className="slot">
        <Icon size={20} strokeWidth={1.75} aria-hidden />
        {locked && <span className="f-sr">Private</span>}
      </span>
      <span className="text">
        <span className="l1">
          <b>{name}</b>
        </span>
        <span className="l2">
          <span className="project-key">{identifier}</span>
          <span className="dot" aria-hidden>
            ·
          </span>
          <span className="repo">{repository}</span>
        </span>
      </span>
    </>
  );
  return (
    <div className="directory-item" data-project={project.id}>
      <div className={archived ? "browse-row archived" : "browse-row"}>
        {channelId ? (
          <button
            type="button"
            className="f-row2"
            aria-label={`${name}, ${identifier}, ${locked ? "private, " : ""}${repository}, ${count} ${members}${role ? ", joined" : ""}`}
            onClick={() => onOpen(channelId)}
          >
            {details}
          </button>
        ) : (
          <div className="f-row2">{details}</div>
        )}
        <div className="right-group">
          <span className="people" aria-hidden={channelId ? true : undefined}>
            <UserRoundIcon size={14} aria-hidden />
            {count}
            <span className="f-sr"> {members}</span>
          </span>
          {!archived && (
            <div className="state">
              {role ? (
                <span
                  className="joined"
                  aria-hidden={channelId ? true : undefined}
                >
                  <CheckIcon size={16} aria-hidden />
                  Joined
                </span>
              ) : (
                <button
                  type="button"
                  className="f-btn outlined sm join"
                  disabled={pending}
                  aria-busy={pending}
                  aria-label={`${pending ? "Joining" : "Join"} ${name}`}
                  onClick={onJoin}
                >
                  {pending ? (
                    <LoaderCircleIcon size={16} className="spin" aria-hidden />
                  ) : (
                    "Join"
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function BrowseProjects() {
  const { me } = useApp();
  return canBrowseProjects(me.member) ? <OwnerDirectory /> : null;
}

function OwnerDirectory() {
  const { api, me, go, toast } = useApp();
  const cache = useQueryClient();
  const [archived, archive] = useScreenState("archived", false);
  const [filter, setFilter] = useScreenState("project-filter", "");
  const query = useQuery({
    queryKey: directoryKey(me, archived),
    queryFn: ({ signal }) =>
      api.call(projectCommands.directory, { archived }, signal),
    gcTime: 0,
    retry: false,
  });
  const rows = directoryRows(query.data?.projects ?? [], archived, filter);
  const mutationKey = [
    managementCommands.join.name,
    me.workspace.id,
    me.member.id,
  ];
  // Track all pending rows. Only the latest observed attempt can notify.
  const pending = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: ({ state }) => state.variables,
  });
  const join = useMutation({
    mutationKey,
    gcTime: 0,
    mutationFn: (id: string) => joinDirectoryProject(api, cache, me, id),
  });
  useLayoutEffect(() => () => toast("", undefined, "warning"), [toast]);
  function clearWarning() {
    // Detach the observer so a late failure cannot follow a filter change.
    join.reset();
    toast("", undefined, "warning");
  }
  function requestJoin(project: DirectoryProject) {
    if (archived || project.archived || project.role) return;
    if (
      cache.isMutating({
        mutationKey,
        predicate: ({ state }) => state.variables === project.id,
      })
    )
      return;
    clearWarning();
    join.mutate(project.id, {
      onError(error) {
        if (!api.lifetime.signal.aborted)
          toast(projectJoinFailure(error), undefined, "warning");
      },
    });
  }
  return (
    <BrowsePage
      kind="project"
      filter={filter}
      onFilter={(value) => {
        clearWarning();
        setFilter(value);
      }}
      archived={archived}
      onArchive={(value) => {
        if (value !== archived) clearWarning();
        archive(value);
      }}
    >
      {query.isPending ? (
        <Skeleton label="Loading projects" widths={[130, 90, 160, 110]} />
      ) : query.isError ? (
        <LoadError
          fill
          title="Couldn’t load projects."
          error={
            query.error instanceof RequestError
              ? query.error
              : new Error("Can’t reach the server.")
          }
          retry={() => query.refetch({ cancelRefetch: false })}
        />
      ) : rows.length ? (
        rows.map((project) => (
          <DirectoryRow
            key={project.id}
            project={project}
            pending={pending.includes(project.id)}
            onOpen={(id) => go({ kind: "channel", id })}
            onJoin={() => requestJoin(project)}
          />
        ))
      ) : (
        <EmptyList
          fill
          title={
            filter.trim()
              ? `No projects match “${filter.trim()}”`
              : archived
                ? "No archived projects"
                : "No active projects"
          }
          icon={
            filter.trim()
              ? SearchIcon
              : archived
                ? ArchiveIcon
                : FolderClosedIcon
          }
        />
      )}
    </BrowsePage>
  );
}
