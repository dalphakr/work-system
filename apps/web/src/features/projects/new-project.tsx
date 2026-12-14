import { useQuery } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  githubCommands,
  managementCommands as m,
  projectIdentifier,
  suggestProjectIdentifier,
} from "@work-system/protocol/projects";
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
  const [form, setForm] = useState<NewProjectValues>({
    source: "existing",
    repository: null,
    owner: null,
    repositoryName: "",
    name: "",
    identifier: "",
    visibility: "private",
    memberIds: [p.session.member.id],
  });
  const [edited, setEdited] = useState(false),
    [nameEdited, setNameEdited] = useState(false),
    [step, setStep] = useState<NewProjectStep>("save-default-branch");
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
  const repo = form.repository ?? form.repositoryName;
  const check = useData(
    p,
    m.identifier,
    {
      name: form.name,
      repository: repo,
      candidate: edited ? form.identifier : undefined,
    },
    !!form.name,
  );
  const identifier = edited
    ? form.identifier
    : form.name
      ? (check.data?.suggestion ?? suggestProjectIdentifier(form.name, repo))
      : "";
  const values = {
    ...form,
    identifier,
    owner: form.owner ?? who.data?.owner ?? null,
  };
  const repos = useQuery({
    queryKey: [...projectKey(p), "selectable-repositories"],
    enabled: ready && form.source === "existing",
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
    connection = repos.data?.find(
      (r) => r.fullName === form.repository,
    )?.connected;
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
  function update(next: NewProjectValues) {
    action.reset();
    if (next.source !== values.source) {
      setForm({
        ...form,
        source: next.source,
        visibility: next.source === "new" ? "public" : "private",
        repository: null,
        name: "",
        identifier: "",
      });
      setNameEdited(false);
      setEdited(false);
      return;
    }
    if (next.identifier !== identifier) setEdited(true);
    if (next.name !== form.name) setNameEdited(true);
    const selected = next.repository !== form.repository;
    setForm({
      ...next,
      identifier: next.identifier.toUpperCase(),
      name:
        selected && !nameEdited
          ? (next.repository?.split("/")[1] ?? "")
          : next.name,
    });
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
  const reason = action.error ?? repos.error ?? status.error;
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
      repositories={repos.data ?? null}
      owners={
        who.data?.owners.map((owner) => ({
          login: owner.login,
          avatarSrc:
            owner.avatarSrc ??
            status.data?.management?.installations.find(
              (i) => i.account.login === owner.login,
            )?.account.avatarSrc,
        })) ?? []
      }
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
        repositoryConnected:
          connection ||
          (action.error instanceof CommandError &&
            action.error.code === "project_conflict" &&
            action.error.message.includes("repository")),
        identifier: invalid ? "invalid" : taken ? "taken" : undefined,
      }}
      creating={action.isPending}
      failure={
        reason
          ? {
              step:
                reason instanceof CommandError &&
                reason.code === "invalid_project_member"
                  ? "add-members"
                  : (failedStage ?? step),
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
        if (invalid || taken || connection) return;
        setStep(
          form.source === "new" ? "create-repository" : "save-default-branch",
        );
        action.mutate(async () => {
          const repository =
            form.source === "new"
              ? `${values.owner ?? (await p.command(githubCommands.owner, {})).owner}/${form.repositoryName || form.name.trim().replace(/[^a-zA-Z0-9_.-]/g, "-")}`
              : (form.repository ?? "");
          const result = await p.command(m.create, {
            repository,
            createRepository: form.source === "new",
            identifier,
            name: form.name,
            visibility: form.visibility,
            memberIds: form.memberIds,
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
            form.source === "new" ? "clone" : "existing",
            true,
            connected,
          );
        });
      }}
    />
  );
}
