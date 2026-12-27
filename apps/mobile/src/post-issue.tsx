import { useQueryClient } from "@tanstack/react-query";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  type IssueStatus,
  issueCommands,
  issueStatus,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { CheckIcon, UserRoundXIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  type CommandOutput,
  RequestError,
  refreshChat,
  unavailable,
} from "./api";
import { PriorityPicker, statusIcons, statusNames } from "./composer-issue";
import { activePull, desktopEffect } from "./composer-issue-impact";
import { useAppleContext } from "./ios";
import { issueChanges, issueValues, saveIssueChanges } from "./issue-changes";
import { consequences } from "./post-effects";
import { Avatar, Confirm, Filter, Problem, State } from "./ui";
import {
  useApp,
  useCommand,
  usePeople,
  useRead,
  useScreenState,
  useTask,
} from "./workspace";

type Detail = CommandOutput<typeof issueCommands.get>;

export function propertyName(value: string) {
  return value === "todo"
    ? "To do"
    : value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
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
  const ui = useApp();
  if (ui.api.platform === "android") {
    return (
      <div className="f-confirm">
        <p>The thread stays. The issue ID won't be reused.</p>
        <Problem error={task.error} />
        <div className="dlg-actions">
          <button type="button" disabled={task.pending} onClick={ui.back}>
            Cancel
          </button>
          <button
            type="button"
            data-danger
            disabled={task.pending}
            onClick={() => task.send(issueCommands.remove, { threadId })}
          >
            Remove
          </button>
        </div>
      </div>
    );
  }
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

type Assignee = Pick<
  ReturnType<typeof useApp>["me"]["member"],
  "id" | "name" | "avatar"
>;

function AssigneePicker({
  selected,
  members,
  choose,
}: {
  selected: string | null;
  members: Assignee[];
  choose: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const ui = useApp();
  const self = ui.me.member.id;
  const term = query.trim().toLocaleLowerCase();
  const results = members.filter((person) =>
    person.name.toLocaleLowerCase().includes(term),
  );
  results.sort(
    (a, b) =>
      Number(b.id === self) - Number(a.id === self) ||
      a.name.localeCompare(b.name),
  );
  function select(id: string | null) {
    choose(id);
    ui.back();
  }
  return (
    <div className="m-issue-choices">
      <Filter value={query} onChange={setQuery} placeholder="Search people" />
      {!term && (
        <button
          type="button"
          aria-pressed={selected === null}
          onClick={() => select(null)}
        >
          <span className="m-no-assignee">
            <UserRoundXIcon size={16} aria-hidden />
          </span>
          <span>No assignee</span>
          {selected === null && <CheckIcon size={20} aria-hidden />}
        </button>
      )}
      {results.map((member) => (
        <button
          key={member.id}
          type="button"
          aria-pressed={member.id === selected}
          onClick={() => select(member.id)}
        >
          <Avatar name={member.name} url={member.avatar} />
          <span>
            {member.name}
            {member.id === self && <small>You</small>}
          </span>
          {member.id === selected && <CheckIcon size={20} aria-hidden />}
        </button>
      ))}
    </div>
  );
}

type StatusControl = {
  id: string;
  value: IssueStatus;
  initial: IssueStatus;
  disabled: boolean;
  links?: CommandOutput<typeof pullCommands.list>;
  select: (value: IssueStatus) => void;
};

function IssueStatusPicker({
  id,
  value,
  initial,
  disabled,
  links,
  select,
}: StatusControl) {
  const ui = useApp();
  const android = ui.api.platform === "android";
  const pull = links && activePull(links);
  const plain =
    links &&
    !links.dataPull &&
    !links.pulls.some(
      (entry) => entry.state !== "closed" && entry.state !== "merged",
    );
  const file =
    pull &&
    "number" in pull &&
    pull.state === "open" &&
    !pull.dataVersion &&
    pull.checksState !== "pending" &&
    pull.checksState !== "failing";
  // Keep the native select when the current menu needs an unreviewed
  // blocked, mixed, or pending-check presentation.
  const choices = issueStatus.options.map((status) => {
    const effect = status !== initial && desktopEffect(status, links);
    return {
      status,
      title: statusNames[status],
      subtitle: effect ? `Desktop only · ${effect.label}` : undefined,
      selected: status === value,
      run: () => select(status),
    };
  });
  const menu = useAppleContext(
    "Status",
    !android && (file || plain) ? [choices] : undefined,
  );
  if (!menu.token && !(android && (file || plain))) {
    return (
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => select(issueStatus.parse(event.target.value))}
      >
        {choices.map((choice) => (
          <option value={choice.status} key={choice.status}>
            {choice.title}
          </option>
        ))}
      </select>
    );
  }
  const Current = statusIcons[value];
  return (
    <button
      type="button"
      id={id}
      disabled={disabled}
      className="m-field m-issue-choice"
      data-apple-trigger={menu.token}
      aria-haspopup={menu.token ? "menu" : "dialog"}
      aria-label={`Status: ${statusNames[value]}`}
      onClick={(event) => {
        if (menu.token) {
          menu.present(event.currentTarget);
          return;
        }
        ui.show(
          "Status",
          <div className="m-issue-choices">
            {choices.map((choice) => {
              const Icon = statusIcons[choice.status];
              return (
                <button
                  type="button"
                  key={choice.status}
                  aria-pressed={choice.selected}
                  onClick={() => {
                    ui.back();
                    choice.run();
                  }}
                >
                  <Icon size={24} strokeWidth={1.75} aria-hidden />
                  <span>
                    {choice.title}
                    {choice.subtitle && <small>{choice.subtitle}</small>}
                  </span>
                  {choice.selected && <CheckIcon size={20} aria-hidden />}
                </button>
              );
            })}
          </div>,
          { nested: true },
        );
      }}
    >
      <Current size={16} aria-hidden />
      {statusNames[value]}
    </button>
  );
}

type Recovery = {
  original: ReturnType<typeof issueValues> & { threadId: string };
  draft: ReturnType<typeof issueValues>;
  refused: boolean;
};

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
  reload: () => Promise<{ data?: Detail; isSuccess: boolean }>;
}) {
  const ui = useApp(),
    cache = useQueryClient(),
    task = useTask();
  // View pull request closes the overlay. Keep only the unsaved values and
  // their comparison snapshot on this navigation entry until Edit reopens.
  const recoveryKey = `issue-edit:${issue.threadId}`;
  const [saved, clearSaved] = useScreenState<Recovery | null>(
    recoveryKey,
    null,
  );
  const [original] = useState(
    () =>
      saved?.original ?? {
        ...issueValues(issue),
        threadId: issue.threadId,
      },
  );
  const [draft, set] = useState(() => saved?.draft ?? issueValues(original));
  const [restoredRefusal, setRestoredRefusal] = useState(
    saved?.refused ?? false,
  );
  const form = useRef<HTMLFormElement>(null);
  const priorityId = useId();
  const statusId = useId();
  useLayoutEffect(() => {
    if (saved) clearSaved(null);
  }, [saved, clearSaved]);
  const members = usePeople();
  const project = useRead(
    projectCommands.get,
    { projectId: issue.projectId },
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
  const refused = restoredRefusal || errorCode === "linked_pull_change";
  const impact = effects.length
    ? `This change would ${effects.join(" and ")}.`
    : refused
      ? "This status change affects a linked pull request."
      : "";
  const blocked = !!impact || unsupported;
  const projectMembers = new Set(project.data?.members.map((m) => m.userId));
  const eligible = Array.from(members.people.values()).filter(
    (person) => person.active && projectMembers.has(person.id),
  );
  const current = draft.assigneeId;
  const selected = current && members.people.get(current);
  const android = ui.api.platform === "android";
  function presentNotice(
    title: string,
    message: string,
    threadId?: string,
    refusal = false,
  ) {
    if (!form.current?.isConnected || ui.api.lifetime.signal.aborted) return;
    ui.show(
      title,
      <>
        <p role="alert">{message}</p>
        <div className="dlg-actions">
          <button type="button" onClick={ui.back}>
            {refusal ? "OK" : "Cancel"}
          </button>
          {threadId && (
            <button
              type="button"
              onClick={() => {
                if (
                  !form.current?.isConnected ||
                  ui.api.lifetime.signal.aborted
                )
                  return;
                const entry = ui.screens.get(ui.entryId);
                if (!entry) return;
                entry.set(recoveryKey, {
                  original,
                  draft,
                  refused: refusal || refused,
                } satisfies Recovery);
                ui.go({ kind: "thread", id: threadId });
              }}
            >
              View pull request
            </button>
          )}
        </div>
      </>,
      { nested: true, dialog: true },
    );
  }
  function selectStatus(status: IssueStatus) {
    if (status === draft.status || task.pending) return;
    const effect =
      status !== original.status &&
      links.isSuccess &&
      desktopEffect(status, links.data);
    // Unreviewed effects retain the form's existing inline guard.
    const pull = links.isSuccess && activePull(links.data);
    if (
      android &&
      effect &&
      pull &&
      effect.kind !== "mixed" &&
      (effect.kind === "apply" ? !("number" in pull) : "number" in pull)
    ) {
      const name =
        status === "need_review"
          ? `Move ${issue.identifier} to Need review`
          : status === "closed"
            ? `Close ${issue.identifier}`
            : `Complete ${issue.identifier}`;
      presentNotice(
        `${name} on desktop`,
        `${effect.message} To finish, open this thread in Work System on a computer.`,
        effect.threadId,
      );
      return;
    }
    setRestoredRefusal(false);
    task.reset();
    set((previous) => ({ ...previous, status }));
  }
  async function refreshRefusal(unsupportedServer: boolean) {
    const [fresh, detail] = await Promise.all([
      unsupportedServer ? undefined : links.refetch(),
      reload(),
    ]);
    if (
      !android ||
      change?.status !== "completed" ||
      !detail.isSuccess ||
      !detail.data ||
      detail.data.isPrivate ||
      detail.data.status !== original.status ||
      !form.current?.isConnected ||
      form.current.closest("[hidden]") ||
      ui.api.lifetime.signal.aborted
    )
      return;
    const latest = detail.data;
    const title = `Couldn't complete ${latest.identifier}`;
    const stored = `${latest.identifier} is still ${statusNames[latest.status]}.`;
    if (unsupportedServer) {
      presentNotice(
        title,
        `This workspace's server needs an update before the mobile app can change this status. ${stored} To finish now, open this thread in Work System on a computer.`,
        undefined,
        true,
      );
      return;
    }
    const effect = fresh?.isSuccess
      ? desktopEffect("completed", fresh.data)
      : undefined;
    if (
      effect?.kind !== "mixed" ||
      window.matchMedia("(max-width: 320px)").matches
    )
      return;
    presentNotice(
      title,
      `This issue's pull requests changed after you opened it. ${effect.message} ${stored} To finish, open this thread in Work System on a computer.`,
      effect.threadId,
      true,
    );
  }
  return (
    <form
      ref={form}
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
              (error.code === "linked_pull_change" ||
                error.code === "issue_guard_unsupported")
            ) {
              await refreshRefusal(error.code === "issue_guard_unsupported");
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
      <label htmlFor={priorityId}>
        Priority
        <PriorityPicker
          id={priorityId}
          value={draft.priority}
          disabled={task.pending}
          change={(priority) => set((previous) => ({ ...previous, priority }))}
        />
      </label>
      <label htmlFor={statusId}>
        Status
        <IssueStatusPicker
          id={statusId}
          value={draft.status}
          initial={original.status}
          disabled={task.pending}
          links={links.isSuccess ? links.data : undefined}
          select={selectStatus}
        />
      </label>
      {blocked && (
        <p role="alert">
          {unsupported
            ? "Update the workspace server to change this status on mobile."
            : impact}{" "}
          Open {issue.identifier} on desktop to change its status. To save other
          edits here, select {statusNames[original.status]} again.{" "}
          {refused || unsupported ? "Nothing was saved." : ""}
        </p>
      )}
      {android && members.isSuccess && project.isSuccess ? (
        <label>
          Assignee
          <button
            type="button"
            className="m-field m-issue-choice"
            aria-haspopup="dialog"
            disabled={task.pending}
            onClick={() =>
              ui.show(
                "Assignee",
                <AssigneePicker
                  members={eligible}
                  selected={current}
                  choose={(assigneeId) =>
                    set((previous) => ({ ...previous, assigneeId }))
                  }
                />,
                { nested: true },
              )
            }
          >
            {selected && (
              <Avatar size={20} name={selected.name} url={selected.avatar} />
            )}
            {selected
              ? selected.name
              : current
                ? "Current assignee"
                : "No assignee"}
          </button>
        </label>
      ) : (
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
      )}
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
                android ? `Remove issue ${issue.identifier}?` : "Remove issue?",
                <RemoveIssue threadId={issue.threadId} />,
                { nested: true, dialog: android },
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
