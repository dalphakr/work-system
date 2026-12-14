import { useQuery } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { conversationCommands } from "@work-system/protocol/conversations";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  SearchFilters as FilterView,
  type SearchScopeOption,
} from "@work-system/ui/patterns/search/search-filters";
import { SidebarItemsError } from "@work-system/ui/shell/sidebar-menu";
import type { ScreenProps } from "../../feature";
import { dmView } from "../conversations/direct";
import { checkedSearchData, searchReadPending } from "./access";
import { checkSearchOnMount, searchScope, useSearchProjects } from "./queries";
import type { SearchState } from "./state";

export function SearchFilters({
  state,
  access,
  update,
}: {
  state: SearchState;
  access: Pick<ScreenProps, "session" | "command">;
  update: (changed: Partial<SearchState>) => void;
}) {
  const channels = useQuery({
    ...checkSearchOnMount,
    queryKey: [...searchScope(access), "filter-channels"],
    queryFn: ({ signal }) =>
      access.command(conversationCommands.listChannels, {}, signal),
  });
  const direct = useQuery({
    ...checkSearchOnMount,
    queryKey: [...searchScope(access), "filter-direct"],
    queryFn: ({ signal }) =>
      access.command(conversationCommands.listDirect, {}, signal),
  });
  const members = useQuery({
    ...checkSearchOnMount,
    queryKey: [...searchScope(access), "filter-members"],
    queryFn: ({ signal }) =>
      access.command(
        accountCommands.listMembers,
        { includeDeactivated: true },
        signal,
      ),
  });
  const projects = useSearchProjects(access, true);
  const visibleProjects = checkedSearchData(projects)?.projects ?? [];
  const scopeOptions: SearchScopeOption[] = [
    ...visibleProjects.map(({ id, name }) => ({
      id: `project:${id}`,
      label: name,
      kind: "project" as const,
    })),
    ...(checkedSearchData(channels) ?? []).map((channel) => ({
      id: `channel:${channel.id}`,
      label: [
        visibleProjects.find(({ id }) => id === channel.projectId)?.name,
        channel.folderPath,
        channel.name,
      ]
        .filter(Boolean)
        .join(" > "),
      kind: "channel" as const,
    })),
    ...(checkedSearchData(direct) ?? []).map((room) => {
      const { id, name, kind, person } = dmView(room, access.session.member.id);
      return { id: `channel:${id}`, label: name, kind, person };
    }),
  ];

  const scopeQueries = [channels, direct, projects];
  const failedScopes = scopeQueries.filter(
    (query) => query.isError && !searchReadPending(query),
  );
  const scopePending = scopeQueries.some((query) => searchReadPending(query));
  const loading = (
    <Skeleton
      className="m-2 h-4 w-32"
      role="status"
      aria-label="Loading options"
    />
  );
  return (
    <FilterView
      scopeOptions={scopeOptions}
      scopeStatus={
        failedScopes.length > 0 ? (
          <SidebarItemsError
            message="Couldn't load all places."
            className="text-destructive"
            onRetry={() => {
              for (const query of failedScopes) void query.refetch();
            }}
          />
        ) : scopePending ? (
          loading
        ) : undefined
      }
      scopeId={
        state.project
          ? `project:${state.project}`
          : state.channel
            ? `channel:${state.channel}`
            : undefined
      }
      onScopeChange={(value) =>
        update({
          project: value?.startsWith("project:") ? value.slice(8) : undefined,
          channel: value?.startsWith("channel:") ? value.slice(8) : undefined,
        })
      }
      authorOptions={
        checkedSearchData(members)?.members.map(({ id, name, avatar }) => ({
          id,
          name,
          avatarSrc: avatar ?? undefined,
        })) ?? []
      }
      authorStatus={
        searchReadPending(members) ? (
          loading
        ) : members.isError ? (
          <SidebarItemsError
            message="Couldn't load people."
            className="text-destructive"
            onRetry={() => void members.refetch()}
          />
        ) : undefined
      }
      authorId={state.author}
      onAuthorChange={(author) => update({ author })}
      type={state.type}
      onTypeChange={(type) => update({ type })}
      date={state.date}
      onDateChange={(date) => update({ date })}
      sort={state.sort}
      onSortChange={(sort) => update({ sort })}
    />
  );
}
