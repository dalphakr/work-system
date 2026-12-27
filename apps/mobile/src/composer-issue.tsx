import type { Issue, IssueStatus } from "@work-system/protocol/projects";
import {
  CalendarIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  GitPullRequestIcon,
  InfoIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { Draft } from "./drafts";
import { useAppleContext } from "./ios";
import { useApp } from "./workspace";
import "./composer-issue.css";

type Priority = Issue["priority"];
type NewIssue = NonNullable<Draft["issue"]>;
const priorities: readonly Priority[] = ["none", "high", "medium", "low"];
const priorityNames = {
  none: "No priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};
export const statusNames = {
  backlog: "Backlog",
  todo: "To-do",
  in_progress: "In progress",
  need_review: "Need review",
  completed: "Completed",
  closed: "Closed",
} satisfies Record<IssueStatus, string>;
export const statusIcons = {
  backlog: CircleDashedIcon,
  todo: CircleIcon,
  in_progress: CircleDotIcon,
  need_review: GitPullRequestIcon,
  completed: CircleCheckIcon,
  closed: CircleXIcon,
};

// The centered signal glyphs share a 24-unit view box with the status icons.
const signals = {
  none: ["M2 12h.01M7 12h.01M12 12h.01M17 12h.01M22 12h.01", ""],
  high: ["M2 20h.01", "M8.67 20v-5.33M15.33 20v-10.67M22 20V4"],
  medium: ["M5.33 17.33h.01", "M12 17.33v-5.33M18.67 17.33v-10.67"],
  low: ["M8.67 14.67h.01", "M15.33 14.67v-5.33"],
} as const;

function Signal({ value, size }: { value: Priority; size: number }) {
  const [dots, bars] = signals[value];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
    >
      <path d={dots} strokeWidth={3} />
      {bars && <path d={bars} strokeWidth={2} />}
    </svg>
  );
}

function PriorityOptions({
  value,
  change,
}: {
  value: Priority;
  change: (value: Priority) => void;
}) {
  const ui = useApp();
  return (
    <div className="m-issue-choices">
      {priorities.map((priority) => (
        <button
          type="button"
          key={priority}
          aria-pressed={value === priority}
          onClick={() => {
            ui.back();
            change(priority);
          }}
        >
          <Signal value={priority} size={24} />
          <span>{priorityNames[priority]}</span>
          {value === priority && <CheckIcon size={20} aria-hidden />}
        </button>
      ))}
    </div>
  );
}

export function PriorityPicker({
  id,
  value,
  change,
  disabled,
  composer = false,
  showPriority,
}: {
  id?: string;
  value: Priority;
  change: (value: Priority) => void;
  disabled?: boolean;
  composer?: boolean;
  showPriority?: (choices: ReactNode) => void;
}) {
  const ui = useApp();
  const menu = useAppleContext("Priority", [
    priorities.map((priority) => ({
      title: priorityNames[priority],
      image: composer
        ? undefined
        : priority === "none"
          ? "ellipsis"
          : "cellularbars",
      symbolValue:
        composer || priority === "none"
          ? undefined
          : { low: 0.25, medium: 0.5, high: 1 }[priority],
      selected: priority === value,
      run: () => change(priority),
    })),
  ]);
  const name = priorityNames[value];
  return (
    <button
      type="button"
      id={id}
      className={composer ? "m-issue-field" : "m-field m-issue-choice"}
      data-apple-trigger={menu.token}
      data-unset={value === "none" || undefined}
      aria-label={`Priority: ${name}`}
      disabled={disabled}
      aria-haspopup={menu.token ? "menu" : "dialog"}
      onClick={(event) => {
        if (menu.token) {
          menu.present(event.currentTarget);
          return;
        }
        const choices = <PriorityOptions value={value} change={change} />;
        if (showPriority) showPriority(choices);
        else ui.show("Priority", choices, { nested: true });
      }}
    >
      <Signal value={value} size={16} />
      {composer ? (
        <>
          <span className="m-issue-value">{name}</span>
          {value === "none" && (
            <span className="m-short-priority">Priority</span>
          )}
        </>
      ) : (
        name
      )}
    </button>
  );
}

export function ComposerIssueFields({
  value,
  update,
  details,
  held,
  showPriority,
}: {
  value: NewIssue;
  update: (patch: Partial<NewIssue>) => void;
  details: () => void;
  held?: { id: string; destination: string };
  showPriority: (choices: ReactNode) => void;
}) {
  const Status = statusIcons[value.status];
  const day =
    value.dueDate &&
    new Date(`${value.dueDate}T00:00:00`).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  return (
    <fieldset className="m-compose-issue-group" aria-label="Issue fields">
      <div className="m-issue-fields">
        <PriorityPicker
          composer
          showPriority={showPriority}
          value={value.priority}
          change={(priority) => update({ priority })}
        />
        <button
          type="button"
          className="m-issue-field"
          aria-label={`Status: ${statusNames[value.status]}`}
          aria-haspopup="dialog"
          onClick={details}
        >
          <Status size={16} aria-hidden />
          <span className="m-issue-value">{statusNames[value.status]}</span>
        </button>
        <label className="m-issue-field" data-unset={!day || undefined}>
          <CalendarIcon size={16} aria-hidden />
          <span className="m-issue-value">{day || "Due date"}</span>
          <input
            type="date"
            aria-label={day ? `Due ${day}` : "Set due date"}
            value={value.dueDate ?? ""}
            onChange={(event) =>
              update({ dueDate: event.target.value || null })
            }
          />
        </label>
        {held && (
          <div className="m-mirror-held" role="status" id={held.id}>
            <InfoIcon size={16} aria-hidden />
            <span>Not sent to {held.destination} while Issue is on</span>
            <span aria-hidden>Thread only</span>
          </div>
        )}
      </div>
    </fieldset>
  );
}
