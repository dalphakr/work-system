import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./ui";
import { useApp } from "./workspace";

const monthName = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayName = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
});
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
type DateChoice = {
  value: string | null;
  change: (value: string | null) => void;
};

// The protocol stores a calendar day. Only "today" depends on the time zone.
function asDate(day: string) {
  return new Date(`${day}T00:00:00Z`);
}

function localToday() {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
    .toISOString()
    .slice(0, 10);
}

function DateSheet({ value, change }: DateChoice) {
  const ui = useApp();
  const today = localToday();
  const [cursor, setCursor] = useState(value ?? today);
  const date = asDate(cursor);
  const title = monthName.format(date);
  const first = asDate(cursor);
  first.setUTCDate(1);
  const last = asDate(cursor);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const focusDay = useRef(false);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focusDay.current && active.current?.value === cursor) {
      active.current.focus();
      focusDay.current = false;
    }
  }, [cursor]);

  function move(months: number, days = 0, focus = false) {
    const next = asDate(cursor);
    if (months) {
      next.setUTCMonth(next.getUTCMonth() + months + 1, 0);
      next.setUTCDate(Math.min(date.getUTCDate(), next.getUTCDate()));
    }
    next.setUTCDate(next.getUTCDate() + days);
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
    const day = next.toISOString().slice(0, 10);
    if (day === cursor) return;
    focusDay.current = focus;
    setCursor(day);
  }

  function pick(day: string | null) {
    change(day);
    ui.back();
  }

  return (
    <div className="m-issue-calendar">
      <div className="m-issue-month">
        <b aria-live="polite">{title}</b>
        <IconButton
          label="Previous month"
          icon={ChevronLeftIcon}
          onClick={() => move(-1)}
        />
        <IconButton
          label="Next month"
          icon={ChevronRightIcon}
          onClick={() => move(1)}
        />
      </div>
      <fieldset className="m-issue-days" aria-label={title}>
        {weekdays.map((day) => (
          <span key={day} aria-hidden>
            {day[0]}
          </span>
        ))}
        {Array.from({ length: last.getUTCDate() }, (_, index) => {
          const day = cursor.slice(0, 8) + String(index + 1).padStart(2, "0");
          return (
            <button
              type="button"
              key={day}
              ref={day === cursor ? active : undefined}
              value={day}
              style={
                index ? undefined : { gridColumnStart: first.getUTCDay() + 1 }
              }
              tabIndex={day === cursor ? 0 : -1}
              aria-label={dayName.format(asDate(day))}
              aria-current={day === today ? "date" : undefined}
              aria-pressed={day === value}
              onClick={() => pick(day)}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                const step = event.shiftKey ? 12 : 1;
                switch (event.key) {
                  case "ArrowLeft":
                    move(0, -1, true);
                    break;
                  case "ArrowRight":
                    move(0, 1, true);
                    break;
                  case "ArrowUp":
                    move(0, -7, true);
                    break;
                  case "ArrowDown":
                    move(0, 7, true);
                    break;
                  case "Home":
                    move(0, -date.getUTCDay(), true);
                    break;
                  case "End":
                    move(0, 6 - date.getUTCDay(), true);
                    break;
                  case "PageUp":
                    move(-step, 0, true);
                    break;
                  case "PageDown":
                    move(step, 0, true);
                    break;
                  default:
                    return;
                }
                event.preventDefault();
              }}
            >
              {index + 1}
            </button>
          );
        })}
      </fieldset>
      {value && (
        <button
          type="button"
          className="m-issue-clear"
          onClick={() => pick(null)}
        >
          Clear due date
        </button>
      )}
    </div>
  );
}

export function IssueDueDate({
  disabled,
  value,
  change,
}: DateChoice & { disabled: boolean }) {
  const ui = useApp();
  const name = value && dayName.format(asDate(value));
  return (
    <label>
      Due date
      <button
        type="button"
        className="m-field m-issue-choice"
        aria-label={name ? `Due date: ${name}` : "Set due date"}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() =>
          ui.show("Due date", <DateSheet value={value} change={change} />, {
            nested: true,
          })
        }
      >
        <CalendarIcon size={16} aria-hidden />
        {name || "Due date"}
      </button>
    </label>
  );
}
