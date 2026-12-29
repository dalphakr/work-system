import {
  issuePriority,
  issueStatus,
  type Project,
  projectCommands,
} from "@work-system/protocol/projects";
import { FolderClosedIcon } from "lucide-react";
import { useState } from "react";
import { ProjectFiles } from "./composer-files";
import { statusNames } from "./composer-issue";
import type { Draft } from "./drafts";
import { Group, Row, State } from "./ui";
import { usePeople, useProjects, useRead } from "./workspace";

export function FilePicker({
  projectId,
  term = "",
  select,
}: {
  projectId?: string;
  term?: string;
  select: (p: Project, path: string) => void;
}) {
  const projects = useProjects();
  const [id, pick] = useState(projectId);
  const joined = projects.isSuccess ? projects.data.projects : [];
  const project = joined.find((p) => p.id === id);
  return (
    <div className="m-file-picker">
      {project ? (
        <ProjectFiles
          key={project.id}
          project={project}
          term={term}
          changeProject={joined.length > 1 ? () => pick(undefined) : undefined}
          select={select}
        />
      ) : (
        <Group>
          <State
            query={projects}
            empty={!joined.length && "No joined projects yet."}
          >
            {joined.map((p) => (
              <Row
                key={p.id}
                label={p.name}
                icon={FolderClosedIcon}
                onClick={() => pick(p.id)}
                arrow
              />
            ))}
          </State>
        </Group>
      )}
    </div>
  );
}

export function IssueSettings({
  privatePost = false,
  initial,
  apply,
  action = "Done",
  projectId,
}: {
  action?: string;
  projectId?: string;
  initial?: Draft["issue"];
  privatePost?: boolean;
  apply: (issue: Draft["issue"]) => void;
}) {
  const project = useRead(
    projectCommands.get,
    { projectId: projectId ?? "" },
    !!projectId,
    "files",
  );
  const members = usePeople();
  const [value, set] = useState<NonNullable<Draft["issue"]>>(
    initial ?? { status: "todo", priority: "none", dueDate: null },
  );
  return (
    <div className="m-form m-compose-form">
      <label>
        Issue title (optional)
        <input
          className="m-focus-field"
          value={value.title ?? ""}
          placeholder="Use the first line"
          maxLength={200}
          onChange={(e) =>
            set({ ...value, title: e.target.value || undefined })
          }
        />
      </label>
      <label>
        Assignee
        <select
          className="m-focus-field"
          value={value.assigneeId === null ? "none" : (value.assigneeId ?? "")}
          onChange={(e) =>
            set({
              ...value,
              assigneeId:
                e.target.value === "none" ? null : e.target.value || undefined,
            })
          }
        >
          <option value="">{privatePost ? "Default (you)" : "Default"}</option>
          <option value="none">Unassigned</option>
          {Array.from(members.people.values())
            .filter(
              (person) =>
                person.active &&
                (!projectId ||
                  project.data?.members.some((m) => m.userId === person.id)),
            )
            .map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
        </select>
      </label>
      {privatePost && (
        <p className="private-assignment">
          Only you can see this issue. Other assignees won’t be notified until
          you make it public.
        </p>
      )}
      <label>
        Status
        <select
          className="m-focus-field"
          value={value.status}
          onChange={(e) =>
            set({ ...value, status: issueStatus.parse(e.target.value) })
          }
        >
          {issueStatus.options.map((s) => (
            <option key={s} value={s}>
              {privatePost ? statusNames[s] : s.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </label>
      <label>
        Priority
        <select
          className="m-focus-field"
          value={value.priority}
          onChange={(e) =>
            set({ ...value, priority: issuePriority.parse(e.target.value) })
          }
        >
          {issuePriority.options.map((p) => (
            <option key={p} value={p}>
              {privatePost
                ? p === "none"
                  ? "No priority"
                  : p.charAt(0).toUpperCase() + p.slice(1)
                : p}
            </option>
          ))}
        </select>
      </label>
      <label>
        Due date
        <input
          className="m-focus-field"
          type="date"
          value={value.dueDate ?? ""}
          onChange={(e) => set({ ...value, dueDate: e.target.value || null })}
        />
      </label>
      <div className="m-footer-actions">
        {initial && (
          <button
            type="button"
            className="m-ghost"
            onClick={() => apply(undefined)}
          >
            Remove issue
          </button>
        )}
        <button
          type="button"
          className="m-primary"
          onClick={() => apply(value)}
        >
          {action}
        </button>
      </div>
    </div>
  );
}

export function LinkPrompt({
  text,
  insert,
}: {
  text: string;
  insert: (label: string, url: string) => void;
}) {
  const [label, setLabel] = useState(text);
  const [url, setUrl] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <form
      className="m-form m-compose-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!/^https?:\/\//i.test(url)) return;
        let address: URL;
        try {
          address = new URL(url);
        } catch {
          setInvalid(true);
          return;
        }
        insert(label.trim() || url, address.href);
      }}
    >
      <label>
        Text
        <input
          className="m-focus-field"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label>
        URL
        <input
          className="m-focus-field"
          required
          type="url"
          value={url}
          pattern="https?://.+"
          aria-invalid={invalid}
          onChange={(e) => {
            setInvalid(false);
            setUrl(e.target.value);
          }}
        />
      </label>
      {invalid && (
        <div className="m-problem" role="alert">
          Enter a valid URL.
        </div>
      )}
      <button type="submit" className="m-primary">
        Insert link
      </button>
    </form>
  );
}
