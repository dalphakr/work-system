import {
  BellIcon,
  DatabaseIcon,
  FolderClosedIcon,
  HouseIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { tabMarks, useAppleTabs } from "./ios";
import { type Tab, tabs } from "./navigation";
import { useApp, useChannels, useSummary } from "./workspace";

const icons = {
  home: HouseIcon,
  dm: MessagesSquareIcon,
  notes: BellIcon,
  files: FolderClosedIcon,
  data: DatabaseIcon,
};
const titles = {
  home: "Home",
  dm: "DMs",
  notes: "Activity",
  files: "Files",
  data: "Data",
};

function useSignals() {
  const summary = useSummary().data;
  const channels = useChannels().data;
  const marks = tabMarks(
    summary,
    (channels ?? []).filter(
      (row) =>
        (row.type === "workspace" || row.type === "project") &&
        !row.archived &&
        row.notificationLevel !== "muted",
    ),
  );
  return {
    marks,
    home: marks.home.shown ? -1 : 0,
    dm: summary?.dm ?? 0,
    notes: summary?.notifications ?? 0,
    files: 0,
    data: 0,
  };
}

export function SystemTabs({
  root,
  overlay,
}: {
  root: boolean;
  overlay: boolean;
}) {
  const { tab, choose, entryId } = useApp();
  const [searchEntry, setSearchEntry] = useState<number>();
  // Only an active catalog filter takes over compact iPhone navigation.
  useLayoutEffect(() => {
    const catalog = document.querySelector(".m-shell .fr-browser");
    if (!catalog) {
      setSearchEntry(undefined);
      return;
    }
    function sync() {
      const filtering = catalog?.querySelector(
        ".dr-find[data-compact] .f-searchrow:is(:focus-within, [data-active])",
      );
      setSearchEntry(filtering ? entryId : undefined);
    }
    const activeFilter = new MutationObserver(sync);
    activeFilter.observe(catalog, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-active", "data-compact"],
    });
    sync();
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      activeFilter.disconnect();
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, [entryId]);
  useAppleTabs(
    tab,
    root,
    useSignals().marks,
    choose,
    overlay || searchEntry === entryId,
  );
  return null;
}

// These are the filled counterparts of the five Lucide outlines from the approved Android bar.
const front =
  "M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z";
const filled = {
  home: (
    <>
      <path
        fill="currentColor"
        d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
      />
      <rect
        x="10.2"
        y="13.6"
        width="3.6"
        height="6.8"
        rx="0.6"
        stroke="none"
        fill="var(--tb-gap)"
      />
    </>
  ),
  dm: (
    <>
      <path
        fill="currentColor"
        d="M10 9h10a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z"
      />
      <path strokeWidth={4.15} stroke="var(--tb-gap)" d={front} />
      <path fill="currentColor" d={front} />
    </>
  ),
  notes: (
    <>
      <path
        fill="currentColor"
        d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"
      />
      <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    </>
  ),
  files: (
    <path
      fill="currentColor"
      d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
    />
  ),
  data: (
    <>
      <path fill="currentColor" d="M3 5V19A9 3 0 0 0 21 19V5A9 3 0 0 0 3 5z" />
      <path
        stroke="var(--tb-gap)"
        d="M3 5A9 3 0 0 0 21 5M3 12A9 3 0 0 0 21 12"
      />
    </>
  ),
};

export function TabBar() {
  const { tab, choose } = useApp();
  const badges = useSignals();
  const [focused, focus] = useState<Tab>();
  return (
    <div
      className="m-tabbar"
      role="tablist"
      aria-label="Navigation"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          focus(undefined);
      }}
    >
      {tabs.map((key, index) => {
        const selected = tab === key;
        const count = badges[key];
        const Icon = icons[key];
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-current={selected ? "page" : undefined}
            tabIndex={(focused ?? tab) === key ? 0 : -1}
            onFocus={() => focus(key)}
            aria-label={titles[key]}
            aria-description={
              key === "files" || key === "data"
                ? undefined
                : badges.marks[key].spoken
            }
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowLeft"
                  ? (index + tabs.length - 1) % tabs.length
                  : event.key === "ArrowRight"
                    ? (index + 1) % tabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : null;
              if (next === null) return;
              event.preventDefault();
              event.currentTarget.parentElement
                ?.querySelectorAll("button")
                [next]?.focus({ preventScroll: true });
            }}
            onClick={() => choose(key)}
          >
            <i aria-hidden>
              {selected ? (
                <svg
                  aria-hidden="true"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {filled[key]}
                </svg>
              ) : (
                <Icon size={22} strokeWidth={1.75} />
              )}
              {count < 0 ? (
                <span className="tb-dot" />
              ) : count > 0 ? (
                <span className="tb-count" data-wide={count > 99 || undefined}>
                  {count > 99 ? "99+" : count}
                </span>
              ) : null}
            </i>
            <span aria-hidden>{titles[key]}</span>
          </button>
        );
      })}
    </div>
  );
}
