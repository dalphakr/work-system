import { useQueryClient } from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  type IssueStatus,
  issueCommands,
  issuePriority,
  issuePullEffect,
  issueStatus,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { useState } from "react";
import {
  type CommandOutput,
  RequestError,
  refreshChat,
  unavailable,
} from "./api";
import { issueChanges, issueValues, saveIssueChanges } from "./issue-changes";
import { Confirm, Problem, State } from "./ui";
import { useApp, useCommand, usePeople, useRead, useTask } from "./workspace";

type Detail = CommandOutput<typeof issueCommands.get>;
type Links = CommandOutput<typeof pullCommands.list>;

export function propertyName(value: string) {
  return value === "todo"
    ? "To do"
    : value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

function consequences(
  status: IssueStatus | undefined,
  links: Links | undefined,
) {
  if (!status || !links) return [];
  const { pulls, dataPull } = links;
  const unique =
    dataPull && !pulls.some((p) => p.threadId === dataPull.threadId)
      ? [...pulls, dataPull]
      : pulls;
  return unique.flatMap((pull) => {
    const effect = issuePullEffect(status, pull.state);
    if (!effect) return [];
    const file = "number" in pull;
    const name = file ? `PR #${pull.number}` : "the linked data pull request";
    if (effect === "close") return [`close ${name}`];
    if (effect === "ready") return [`mark ${name} ready for review`];
    if (!file || effect === "apply") return [`apply data changes from ${name}`];
    return [
      "merge " +
        name +
        ((pull.dataVersion ?? 0) > 0 ? " and apply its data changes" : ""),
    ];
  });
}

export function PullSummary({
  threadId,
  standalone,
}: {
  threadId: string;
  standalone: boolean;
}) {
  const file = useRead(pullCommands.get, { pullId: threadId }, !standalone);
  const hasData =
    standalone || (file.isSuccess && (file.data.dataVersion ?? 0) > 0);
  const changes = useRead(
    dataPullCommands.get,
    { pullRequestId: threadId },
    hasData,
    "data",
  );
  if (!standalone && !file.isSuccess) return <State query={file} />;
  return (
    <section className="m-form">
      {file.isSuccess && !standalone && (
        <h3>
          #{file.data.number} {file.data.title} ·{" "}
          {propertyName(file.data.state)}
        </h3>
      )}
      {hasData && (
        <State query={changes}>
          {changes.isSuccess &&
            changes.data.databases.map((db) =>
              db.access === "restricted" ? (
                <p key="restricted">Restricted data changes</p>
              ) : (
                <div key={db.rdbId}>
                  <strong>
                    {db.displayName} · {propertyName(db.state)}
                  </strong>
                  {db.targets.map((target) => {
                    const { added, modified, deleted } = target.rowCounts;
                    const counts = [
                      added && `${added} added`,
                      modified && `${modified} modified`,
                      deleted && `${deleted} deleted`,
                      target.structureChanged && "Structure changed",
                    ].filter(Boolean);
                    return (
                      <p key={target.targetId}>
                        {[target.schemaName, target.name]
                          .filter(Boolean)
                          .join(".")}
                        {counts.length ? ` · ${counts.join(", ")}` : ""}
                      </p>
                    );
                  })}
                </div>
              ),
            )}
        </State>
      )}
    </section>
  );
}

function RemoveIssue({ threadId }: { threadId: string }) {
  const task = useCommand();
  return (
    <Confirm
      action="Remove issue"
      danger
      pending={task.pending}
      error={task.error}
      description="Remove the issue details and keep this conversation?"
      onAccept={() => task.send(issueCommands.remove, { threadId })}
    />
  );
}

export function EditIssue({ threadId }: { threadId: string }) {
  const current = useRead(issueCommands.get, { threadId });
  // A background refresh can fail. Keep an authorized draft mounted through
  // transient errors, but never render a revoked or private issue.
  if (!current.data || unavailable(current.error))
    return <State query={current} />;
  if (current.data.isPrivate) return null;
  return (
    <IssueForm key={threadId} issue={current.data} reload={current.refetch} />
  );
}

function IssueForm({
  issue,
  reload,
}: {
  issue: Detail;
  reload: () => Promise<unknown>;
}) {
  const ui = useApp(),
    cache = useQueryClient(),
    task = useTask();
  const [original] = useState(issue);
  const [draft, set] = useState(() => issueValues(original));
  const members = usePeople();
  const project = useRead(
    projectCommands.get,
    { projectId: original.projectId },
    true,
    "files",
  );
  const links = useRead(pullCommands.list, {
    issueId: original.threadId,
    includeDataPull: true,
  });
  const change = issueChanges(original, draft);
  const effects = consequences(
    change?.status,
    links.isSuccess ? links.data : undefined,
  );
  const errorCode =
    task.error instanceof RequestError ? task.error.code : undefined;
  const unsupported = errorCode === "issue_guard_unsupported";
  const refused = errorCode === "linked_pull_change";
  const impact = effects.length
    ? `This change would ${effects.join(" and ")}.`
    : refused
      ? "This status change affects a linked pull request."
      : "";
  const blocked = !!impact || unsupported;
  const eligible = Array.from(members.people.values()).filter(
    (person) =>
      person.active &&
      project.data?.members.some((m) => m.userId === person.id),
  );
  const current = draft.assigneeId;
  return (
    <form
      className="m-form m-compose-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!change || blocked || !draft.title.trim()) return;
        task.run(async () => {
          try {
            await saveIssueChanges(ui.api, original, draft);
          } catch (error) {
            if (
              error instanceof RequestError &&
              error.code === "linked_pull_change"
            ) {
              void links.refetch();
              void reload();
            }
            throw error;
          }
          void refreshChat(cache);
          ui.close();
        });
      }}
    >
      <label>
        Title
        <input
          required
          maxLength={200}
          disabled={task.pending}
          value={draft.title}
          onChange={(e) => set({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        Status
        <select
          disabled={task.pending}
          value={draft.status}
          onChange={(e) => {
            task.reset();
            set({ ...draft, status: issueStatus.parse(e.target.value) });
          }}
        >
          {issueStatus.options.map((value) => (
            <option key={value} value={value}>
              {propertyName(value)}
            </option>
          ))}
        </select>
      </label>
      {blocked && (
        <p role="alert">
          {unsupported
            ? "Update the workspace server to change this status on mobile."
            : impact}{" "}
          Open {issue.identifier} on desktop to change its status. To save other
          edits here, select {propertyName(original.status)} again.{" "}
          {refused || unsupported ? "Nothing was saved." : ""}
        </p>
      )}
      <label>
        Priority
        <select
          disabled={task.pending}
          value={draft.priority}
          onChange={(e) =>
            set({ ...draft, priority: issuePriority.parse(e.target.value) })
          }
        >
          {issuePriority.options.map((value) => (
            <option key={value} value={value}>
              {propertyName(value)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Assignee
        <select
          disabled={task.pending}
          value={current ?? ""}
          onChange={(e) =>
            set({ ...draft, assigneeId: e.target.value || null })
          }
        >
          <option value="">Unassigned</option>
          {current && !eligible.some((m) => m.id === current) && (
            <option value={current} disabled>
              {members.people.get(current)?.name ?? "Current assignee"}
            </option>
          )}
          {eligible.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Due date
        <input
          type="date"
          disabled={task.pending}
          value={draft.dueDate ?? ""}
          onChange={(e) => set({ ...draft, dueDate: e.target.value || null })}
        />
      </label>
      {!blocked && <Problem error={task.error} />}
      <div className="m-footer-actions">
        {issue.canRemove && (
          <button
            type="button"
            className="m-ghost"
            disabled={task.pending}
            onClick={() =>
              ui.show(
                "Remove issue?",
                <RemoveIssue threadId={issue.threadId} />,
                { nested: true },
              )
            }
          >
            Remove issue
          </button>
        )}
        <button
          type="submit"
          className="m-primary"
          disabled={task.pending || !draft.title.trim() || !change || blocked}
        >
          Save
        </button>
      </div>
    </form>
  );
}
