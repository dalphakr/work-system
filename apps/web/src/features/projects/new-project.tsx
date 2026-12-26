import { useQuery } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  managementCommands as m,
  projectIdentifier,
  repositoryName,
  suggestProjectIdentifier,
} from "@work-system/protocol/projects";
import { suggestRepositoryName } from "@work-system/ui/patterns/project/new-project-defaults";
import {
  NewProjectDialog,
  type NewProjectStep,
  type NewProjectValues,
} from "@work-system/ui/patterns/project/new-project-dialog";
import { useState } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { connectProjectFolder } from "../local/client";
import { isRereading, projectKey, useAction, useData } from "./data";
import { useGitHubConnected } from "./github-gate";

export function NewProject(p: ScreenProps) {
  const connected = useGitHubConnected();
  // Only explicit edits belong in state. Each untouched field can then follow
  // its own default, including a late identifier suggestion from the server.
  const [edits, setEdits] = useState<Partial<NewProjectValues>>({});
  const status = useData(p, githubCommands.status, {}),
    ready =
      !!status.data?.configured &&
      !!status.data.login &&
      !status.data.needsReconnect;
  // Only Owner and Admin receive the installation link (03 github.getStatus).
  const configureUrl = status.data?.management?.installations[0]?.configureUrl;
  const who = useData(p, githubCommands.owner, {}, ready),
    linked = useData(p, m.accounts, {}, ready),
    members = useData(p, accountCommands.listMembers, {});
  // The legacy owner field can name an installation this member cannot use.
  const owners = who.isError ? [] : (who.data?.owners ?? []);
  const source =
    edits.source ?? (who.isSuccess && !owners.length ? "existing" : "new");
  const owner =
    edits.owner === undefined
      ? (owners[0]?.login ?? null)
      : (owners.find((item) => item.login === edits.owner)?.login ?? null);
  const selected = source === "existing" ? (edits.repository ?? null) : null;
  const name = edits.name ?? selected?.split("/")[1]?.slice(0, 50) ?? "";
  const defaultSlug = suggestRepositoryName(name);
  // PJ-04 allows clearing the optional name. Use the same fallback for the
  // identifier check and for creation, ignoring edits from the inactive tab.
  const slug = edits.repositoryName || defaultSlug;
  const identifierSource = source === "new" ? slug : (selected ?? defaultSlug);
  const repository = source === "new" && owner ? `${owner}/${slug}` : selected;
  const invalidRepository =
    source === "new" &&
    !!owner &&
    !!slug &&
    !repositoryName.safeParse(repository).success;
  const check = useData(
    p,
    m.identifier,
    {
      name: name.trim(),
      repository: identifierSource,
      candidate: edits.identifier?.trim(),
    },
    ready && !!name.trim(),
  );
  const identifier =
    edits.identifier ??
    (name.trim()
      ? (check.data?.suggestion ??
        suggestProjectIdentifier(name, identifierSource))
      : "");
  const values: NewProjectValues = {
    source,
    owner,
    repository: selected,
    repositoryName: edits.repositoryName ?? defaultSlug,
    name,
    identifier,
    visibility: edits.visibility ?? (source === "new" ? "public" : "private"),
    memberIds: edits.memberIds ?? [p.session.member.id],
  };
  const repos = useQuery({
    queryKey: [...projectKey(p), "selectable-repositories"],
    enabled: ready && source === "existing",
    retry: false,
    queryFn: async ({ signal }) => {
      const result: { fullName: string; connected: boolean }[] = [];
      for (let page = 1; ; page++) {
        const data = await p.command(
          githubCommands.repositories,
          { page },
          signal,
        );
        for (const name of data.repositories) {
          const connected = data.connections.some(
            (c) => c.repository.toLowerCase() === name.toLowerCase(),
          );
          result.push({
            fullName: name,
            connected,
          });
        }
        if (!data.hasMore) return result;
      }
    },
  });
  const action = useAction(p),
    connection = repos.data?.find((r) => r.fullName === selected)?.connected;
  const invalid =
    !!identifier && !projectIdentifier.safeParse(identifier).success;
  const taken =
    check.data?.taken ||
    (action.error instanceof CommandError &&
      action.error.code === "project_conflict" &&
      action.error.message.includes("identifier"));
  function cancel() {
    if (p.dismissDialog) p.dismissDialog();
    else p.navigate({ kind: "projects", title: "Browse projects" });
  }
  function update(changes: Partial<NewProjectValues>) {
    action.reset();
    setEdits((previous) => ({ ...previous, ...changes }));
  }
  const stages: NewProjectStep[] = [
    "create-repository",
    "save-default-branch",
    "create-channel",
    "add-members",
  ];
  const failedStage =
    action.error instanceof CommandError
      ? stages.find(
          (s) =>
            action.error instanceof CommandError && action.error.code === s,
        )
      : undefined;
  const reason =
    action.error ??
    (source === "existing" ? repos.error : who.error) ??
    status.error;
  return (
    <NewProjectDialog
      open
      onOpenChange={(open) => {
        if (!open && !action.isPending) cancel();
      }}
      onCancel={cancel}
      github={
        status.isPending ||
        isRereading(status) ||
        (ready && (linked.isPending || isRereading(linked)))
          ? "loading"
          : !status.data?.configured
            ? "no-app"
            : ready
              ? "ready"
              : "not-connected"
      }
      workspaceName={p.session.workspace.name}
      canManageWorkspace={p.session.member.role !== "member"}
      values={values}
      onValuesChange={update}
      repositories={repos.isError ? [] : (repos.data ?? null)}
      owners={owners.map((owner) => ({
        login: owner.login,
        avatarSrc:
          owner.avatarSrc ??
          status.data?.management?.installations.find(
            (i) => i.account.login === owner.login,
          )?.account.avatarSrc,
      }))}
      creatorId={p.session.member.id}
      memberOptions={
        members.data?.members
          .filter((u) => u.active)
          .map((u) => ({
            id: u.id,
            person: { name: u.name, avatarSrc: u.avatar ?? undefined },
            unavailable: linked.data?.memberIds.includes(u.id)
              ? undefined
              : "GitHub not connected",
          })) ?? []
      }
      errors={{
        repositoryName: invalidRepository ? "invalid" : undefined,
        repositoryConnected:
          connection ||
          (action.error instanceof CommandError &&
            action.error.code === "project_conflict" &&
            action.error.message.includes("repository")),
        identifier: invalid ? "invalid" : taken ? "taken" : undefined,
      }}
      checkingIdentifier={check.isFetching}
      creating={action.isPending}
      failure={
        reason
          ? {
              step:
                reason instanceof CommandError &&
                reason.code === "invalid_project_member"
                  ? "add-members"
                  : (failedStage ??
                    (source === "new"
                      ? "create-repository"
                      : "save-default-branch")),
              reason: reason.message,
            }
          : undefined
      }
      onConnectGitHub={() =>
        action.mutate(() => p.command(githubCommands.repositories, { page: 1 }))
      }
      onOpenWorkspaceSettings={() =>
        window.dispatchEvent(
          new CustomEvent("work-system:open-settings", {
            detail: { section: "workspace-github" },
          }),
        )
      }
      onConfigureRepositories={
        configureUrl
          ? () => window.open(configureUrl, "_blank", "noopener,noreferrer")
          : undefined
      }
      onCreate={() => {
        if (
          !repository ||
          invalidRepository ||
          invalid ||
          taken ||
          connection ||
          check.isFetching
        )
          return;
        action.mutate(async () => {
          const result = await p.command(m.create, {
            repository,
            createRepository: source === "new",
            identifier,
            name,
            visibility: values.visibility,
            memberIds: values.memberIds,
          });
          p.navigate({
            kind: "channel",
            id: result.channelId,
            title: `${result.name} | general`,
          });
          // LF-09: the creator links a local copy right away. Skipping or a
          // failed clone leaves the project as it is.
          void connectProjectFolder(
            result,
            source === "new" ? "clone" : "existing",
            true,
            connected,
          );
        });
      }}
    />
  );
}
