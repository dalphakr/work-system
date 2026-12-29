import { useQueryClient } from "@tanstack/react-query";
import {
  type IssueStatus,
  issueCommands,
  issueStatus,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { CheckIcon, UserRoundXIcon } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type CommandOutput,
  RequestError,
  refreshChat,
  unavailable,
} from "./api";
import { PriorityPicker, statusIcons, statusNames } from "./composer-issue";
import {
  desktopEffect,
  desktopNotice,
  desktopSubtitle,
  type IssueEdit,
  issueIdText,
  type Links,
  type Refusal,
  recoverIssueEdit,
  refusalNotice,
  syncStoredStatus,
} from "./composer-issue-impact";
import { useAppleContext } from "./ios";
import { issueChanges, issueValues, saveIssueChanges } from "./issue-changes";
import { consequences } from "./post-effects";
import { IssueDueDate } from "./post-issue-date";
import {
  canSaveIssue,
  issueAccess,
  publicDiscussions,
} from "./post-issue-links";
import { Avatar, Filter, Problem, State } from "./ui";
import {
  useApp,
  useCommand,
  usePeople,
  useProjects,
  useRead,
  useScreenState,
  useTask,
} from "./workspace";

type Detail = CommandOutput<typeof issueCommands.get>;
type PullList = CommandOutput<typeof pullCommands.list>;

export function propertyName(value: string) {
  return value === "todo"
    ? "To do"
    : value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

function RemoveIssue({ threadId }: { threadId: string }) {
  const task = useCommand();
  const ui = useApp();
  return (
    <div className="m-delete-confirm">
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
    </div>
  );
}

function AssigneePicker({
  selected,
  projectId,
  choose,
}: {
  selected: string | null;
  projectId: string;
  choose: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const ui = useApp();
  const self = ui.me.member.id;
  const members = usePeople();
  const project = useRead(projectCommands.get, { projectId }, true, "files");
  const people = useMemo(() => {
    const eligible = new Set(project.data?.members.map((m) => m.userId));
    return Array.from(members.people.values())
      .filter((person) => person.active && eligible.has(person.id))
      .sort(
        (a, b) =>
          Number(b.id === self) - Number(a.id === self) ||
          a.name.localeCompare(b.name),
      );
  }, [members.people, project.data, self]);
  const term = query.trim().toLocaleLowerCase();
  const results = people.filter((person) =>
    person.name.toLocaleLowerCase().includes(term),
  );
  function select(id: string | null) {
    choose(id);
    ui.back();
  }
  return (
    <div className="m-issue-choices m-issue-people">
      <Filter value={query} onChange={setQuery} placeholder="Search people" />
      <State query={project}>
        <State query={members}>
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
          {!results.length && (
            <p className="m-issue-empty" role="status">
              No people found
            </p>
          )}
        </State>
      </State>
    </div>
  );
}

// Match the panel's public direct replies before exposing a name or a link.
// When the summary is missing, let the guarded request decide.
function visibleLinks(issue: Detail, list?: PullList): Links | undefined {
  if (!list) return;
  const ids = new Set(
    publicDiscussions(issue.threadId, issue.projectId, list).map(
      (row) => row.threadId,
    ),
  );
  return {
    pulls: list.pulls.filter((pull) => ids.has(pull.threadId)),
    dataPull:
      list.dataPull && ids.has(list.dataPull.threadId) ? list.dataPull : null,
  };
}

const statusSymbols = {
  backlog: "circle.dashed",
  todo: "circle",
  in_progress: "smallcircle.filled.circle",
  need_review: "arrow.triangle.branch",
  completed: "checkmark.circle",
  closed: "xmark.circle",
} satisfies Record<IssueStatus, string>;

type StatusControl = {
  issue: Detail;
  value: IssueStatus;
  select: (value: IssueStatus, links: Links | undefined) => void;
};

function statusChoices(
  { issue, value, select }: StatusControl,
  links: Links | undefined,
  apple: boolean,
) {
  return issueStatus.options.map((status) => {
    const effect = status !== issue.status && desktopEffect(status, links);
    return {
      status,
      title: statusNames[status],
      subtitle: effect ? desktopSubtitle(effect, apple) : undefined,
      image: statusSymbols[status],
      selected: status === value,
      run: () => select(status, links),
    };
  });
}

function StatusSheet(props: StatusControl) {
  const ui = useApp();
  // A nested sheet is mounted separately from its form. Observe the same
  // cache while it is open, without initiating another fetch.
  const links = useRead(
    pullCommands.list,
    {
      issueId: props.issue.threadId,
      includeDataPull: true,
    },
    false,
  );
  const issue = useRead(
    issueCommands.get,
    { threadId: props.issue.threadId },
    false,
  );
  if (unavailable(issue.error)) return null;
  const current = issue.data ?? props.issue;
  const choices = statusChoices(
    {
      ...props,
      issue: current,
      value: props.value === props.issue.status ? current.status : props.value,
    },
    visibleLinks(current, links.isSuccess ? links.data : undefined),
    false,
  );
  return (
    <div className="m-issue-choices m-issue-status">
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
            <Icon size={20} strokeWidth={1.75} aria-hidden />
            <span>
              {choice.title}
              {choice.subtitle && <small>{choice.subtitle}</small>}
            </span>
            {choice.selected && <CheckIcon size={20} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}

function IssueStatusPicker({
  id,
  disabled,
  links,
  description,
  ...control
}: StatusControl & {
  id: string;
  disabled: boolean;
  links?: Links;
  description?: string;
}) {
  const ui = useApp();
  const menu = useAppleContext(
    "Status",
    !disabled && ui.api.platform === "ios"
      ? [statusChoices(control, links, true)]
      : undefined,
  );
  const Current = statusIcons[control.value];
  return (
    <button
      type="button"
      id={id}
      disabled={disabled}
      className="m-field m-issue-choice"
      data-apple-trigger={menu.token}
      aria-haspopup={menu.token ? "menu" : "dialog"}
      aria-label={`Status: ${statusNames[control.value]}`}
      aria-describedby={description}
      onClick={(event) => {
        if (menu.token) menu.present(event.currentTarget);
        else ui.show("Status", <StatusSheet {...control} />, { nested: true });
      }}
    >
      <Current size={16} aria-hidden />
      {statusNames[control.value]}
    </button>
  );
}

export function EditIssue({ threadId }: { threadId: string }) {
  const current = useRead(issueCommands.get, { threadId });
  // Keep an authorized draft mounted through transient errors.
  if (!current.data || unavailable(current.error))
    return <State query={current} />;
  return (
    <IssueForm key={threadId} issue={current.data} reload={current.refetch} />
  );
}

function IssueForm({
  issue,
  reload,
}: {
  issue: Detail;
  reload: () => Promise<{ data?: Detail; isSuccess: boolean; error: unknown }>;
}) {
  const ui = useApp();
  const cache = useQueryClient();
  const task = useTask();
  const wasPrivate = useRef(!!issue.isPrivate);
  const recoveryKey = `issue-edit:${issue.threadId}:${issue.isPrivate ? "private" : "public"}`;
  useLayoutEffect(() => {
    if (wasPrivate.current && !issue.isPrivate) ui.close();
  }, [issue.isPrivate, ui.close]);
  const [saved, clearSaved] = useScreenState<IssueEdit | null>(
    recoveryKey,
    null,
  );
  const [edit, setEdit] = useState<IssueEdit>(
    () =>
      saved ?? {
        original: { ...issueValues(issue), threadId: issue.threadId },
        draft: issueValues(issue),
      },
  );
  const { original, draft, refused } = edit;
  useLayoutEffect(() => {
    setEdit((current) => syncStoredStatus(current, issue.status));
  }, [issue.status]);
  const form = useRef<HTMLFormElement>(null);
  // Backdrop and Close normally dismiss the whole sheet stack. Dismissing
  // an issue picker or refusal should return to the unsaved form instead.
  useLayoutEffect(() => {
    const dialog = form.current?.closest("dialog");
    if (!dialog) return;
    function dismiss(event: MouseEvent) {
      if (
        !(event.target instanceof Element) ||
        !form.current?.closest("[hidden]")
      )
        return;
      if (
        event.target !== dialog &&
        !event.target.closest('header button[aria-label="Close"]')
      )
        return;
      event.stopPropagation();
      ui.back();
    }
    dialog.addEventListener("click", dismiss, true);
    return () => dialog.removeEventListener("click", dismiss, true);
  }, [ui.back]);
  const priorityId = useId();
  const statusId = useId();
  const guidanceId = useId();
  useLayoutEffect(() => {
    if (saved) clearSaved(null);
  }, [saved, clearSaved]);
  const members = usePeople();
  const links = useRead(pullCommands.list, {
    issueId: original.threadId,
    includeDataPull: true,
  });
  const visible = useMemo(
    () => visibleLinks(issue, links.isSuccess ? links.data : undefined),
    [issue, links.isSuccess, links.data],
  );
  const projects = useProjects();
  const access = issueAccess(
    issue,
    projects.isSuccess ? projects.data.projects : undefined,
  );
  const change = issueChanges(original, draft);
  const maySave = canSaveIssue(access, change);
  const pendingEffect = change?.status && desktopEffect(change.status, visible);
  const extraEffects = pendingEffect
    ? []
    : consequences(change?.status, visible);
  const ambiguous = extraEffects.length > 0;
  const disabled = task.pending || !access.edit || !!issue.titlePending;
  const cannotSave =
    ambiguous ||
    !maySave ||
    task.pending ||
    !!issue.titlePending ||
    (access.edit && !draft.title.trim());
  const current = draft.assigneeId;
  const selected =
    current && members.isSuccess ? members.people.get(current) : undefined;
  const assigneeName = selected
    ? selected.name
    : current
      ? "Current assignee"
      : "No assignee";

  function update(fields: Partial<IssueEdit["draft"]>) {
    setEdit((previous) => ({
      ...previous,
      draft: { ...previous.draft, ...fields },
      refused: fields.status === undefined ? previous.refused : undefined,
    }));
  }

  function presentNotice(
    notice: ReturnType<typeof refusalNotice>,
    snapshot: IssueEdit,
  ) {
    if (!form.current?.isConnected || ui.api.lifetime.signal.aborted) return;
    const { threadId } = notice;
    const view = threadId && (
      <button
        type="button"
        className="m-issue-view"
        onClick={() => {
          if (!form.current?.isConnected || ui.api.lifetime.signal.aborted)
            return;
          const entry = ui.screens.get(ui.entryId);
          if (!entry) return;
          entry.set(recoveryKey, snapshot);
          ui.go({ kind: "thread", id: threadId });
        }}
      >
        View pull request
      </button>
    );
    const dismiss = (
      <button type="button" onClick={ui.back}>
        {notice.dismiss}
      </button>
    );
    const apple = ui.api.platform === "ios";
    ui.show(
      notice.title,
      <div className="m-delete-confirm m-issue-notice">
        <div className="f-confirm">
          <p role="alert">{notice.message}</p>
          <div className="dlg-actions">
            {apple && view}
            {dismiss}
            {!apple && view}
          </div>
        </div>
      </div>,
      { nested: true, dialog: true },
    );
  }

  function selectStatus(status: IssueStatus, currentLinks: Links | undefined) {
    if (!access.status || task.pending) return;
    const effect =
      status !== original.status && desktopEffect(status, currentLinks);
    if (effect) {
      presentNotice(desktopNotice(status, issue.identifier, effect), edit);
      return;
    }
    if (status === draft.status && !refused) return;
    task.reset();
    update({ status });
  }

  async function refreshRefusal(code: Refusal, attempted: IssueStatus) {
    const [fresh, detail] = await Promise.all([
      code === "linked_pull_change" ? links.refetch() : undefined,
      reload(),
    ]);
    if (
      !form.current?.isConnected ||
      form.current.closest("[hidden]") ||
      ui.api.lifetime.signal.aborted ||
      unavailable(detail.error)
    )
      return;
    const latest = detail.isSuccess ? detail.data : undefined;
    const snapshot = recoverIssueEdit(edit, latest?.status ?? original.status);
    setEdit(snapshot);
    presentNotice(
      refusalNotice(
        code,
        attempted,
        latest?.identifier ?? issue.identifier,
        latest && statusNames[latest.status],
        latest?.status === original.status,
        fresh?.isSuccess
          ? visibleLinks(latest ?? issue, fresh.data)
          : undefined,
      ),
      snapshot,
    );
  }

  function submit() {
    if (cannotSave) return;
    // A live update may have reached the form after a choice was made.
    // Do not submit any part of a known desktop-only operation.
    if (change?.status && pendingEffect) {
      const snapshot = recoverIssueEdit(edit, issue.status);
      setEdit(snapshot);
      presentNotice(
        desktopNotice(change.status, issue.identifier, pendingEffect),
        snapshot,
      );
      return;
    }
    task.run(async () => {
      try {
        if (wasPrivate.current) {
          const latest = await ui.api.call(issueCommands.get, {
            threadId: original.threadId,
          });
          if (!form.current?.isConnected || ui.api.lifetime.signal.aborted)
            return;
          if (!latest.isPrivate || latest.threadId !== original.threadId) {
            void refreshChat(cache);
            ui.close();
            return;
          }
        }
        await saveIssueChanges(ui.api, original, draft);
      } catch (error) {
        if (
          change?.status &&
          error instanceof RequestError &&
          (error.code === "linked_pull_change" ||
            error.code === "issue_guard_unsupported")
        ) {
          await refreshRefusal(error.code, change.status);
          return;
        }
        throw error;
      }
      void refreshChat(cache);
      if (form.current?.isConnected && !ui.api.lifetime.signal.aborted)
        ui.close();
    });
  }

  return (
    <form
      ref={form}
      className="m-form m-compose-form m-issue-editor"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label>
        Title
        <input
          required
          maxLength={200}
          disabled={disabled}
          value={draft.title}
          onChange={(e) => update({ title: e.target.value })}
        />
      </label>
      <label htmlFor={priorityId}>
        Priority
        <PriorityPicker
          id={priorityId}
          value={draft.priority}
          disabled={disabled}
          change={(priority) => update({ priority })}
        />
      </label>
      <label htmlFor={statusId}>
        Status
        <IssueStatusPicker
          id={statusId}
          issue={issue}
          value={draft.status}
          disabled={task.pending || !access.status || !!issue.titlePending}
          links={visible}
          select={selectStatus}
          description={refused || ambiguous ? guidanceId : undefined}
        />
        {(refused || ambiguous) && (
          <small id={guidanceId} className="m-issue-guidance" role="status">
            {ambiguous && `This change would ${extraEffects.join(" and ")}. `}
            Finish this change on a computer.
          </small>
        )}
      </label>
      <label>
        Assignee
        <button
          type="button"
          className="m-field m-issue-choice"
          aria-haspopup="dialog"
          disabled={disabled}
          aria-label={`Assignee: ${assigneeName}`}
          onClick={() =>
            ui.show(
              "Assignee",
              <AssigneePicker
                projectId={issue.projectId}
                selected={current}
                choose={(assigneeId) => update({ assigneeId })}
              />,
              { nested: true },
            )
          }
        >
          {selected && (
            <Avatar size={20} name={selected.name} url={selected.avatar} />
          )}
          {assigneeName}
        </button>
      </label>
      <IssueDueDate
        disabled={disabled}
        value={draft.dueDate}
        change={(dueDate) => update({ dueDate })}
      />
      {projects.isError && (
        <Problem error={projects.error} retry={() => void projects.refetch()} />
      )}
      {projects.isSuccess && (!access.status || (change && !maySave)) && (
        <p role="alert">
          Your project access changed. These edits haven't been saved.
        </p>
      )}
      <Problem error={task.error} />
      <div className="m-footer-actions">
        {access.remove && (
          <button
            type="button"
            className="m-ghost"
            disabled={disabled}
            onClick={() =>
              ui.show(
                `Remove issue ${issueIdText(issue.identifier)}?`,
                <RemoveIssue threadId={issue.threadId} />,
                { nested: true, dialog: true },
              )
            }
          >
            Remove issue
          </button>
        )}
        <button type="submit" className="m-primary" disabled={cannotSave}>
          Save
        </button>
      </div>
    </form>
  );
}
