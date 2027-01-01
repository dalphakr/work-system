import { Button } from "@work-system/ui/components/ui/button";
import {
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  ArchiveIcon,
  AudioLinesIcon,
  BellIcon,
  BuildingIcon,
  ChevronLeftIcon,
  GitBranchIcon,
  InfoIcon,
  KeyRoundIcon,
  MonitorSmartphoneIcon,
  MousePointerClickIcon,
  PaletteIcon,
  ServerIcon,
  UserRoundIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type SettingsSection =
  | "profile"
  | "sign-in"
  | "sessions"
  | "github"
  | "navigation"
  | "appearance"
  | "notifications"
  | "recordings"
  | "workspace-general"
  | "workspace-server"
  | "workspace-github"
  | "archived-databases"
  | "about";

interface SectionEntry {
  value: SettingsSection;
  label: string;
  icon: ReactNode;
}

const accountSections: SectionEntry[] = [
  { value: "profile", label: "Profile", icon: <UserRoundIcon /> },
  { value: "sign-in", label: "Sign-in", icon: <KeyRoundIcon /> },
  { value: "sessions", label: "Sessions", icon: <MonitorSmartphoneIcon /> },
  { value: "github", label: "GitHub", icon: <GitBranchIcon /> },
];
const preferenceSections: SectionEntry[] = [
  {
    value: "navigation",
    label: "Navigation",
    icon: <MousePointerClickIcon />,
  },
  { value: "appearance", label: "Appearance", icon: <PaletteIcon /> },
  { value: "notifications", label: "Notifications", icon: <BellIcon /> },
  { value: "recordings", label: "Recordings", icon: <AudioLinesIcon /> },
];
const generalSection: SectionEntry = {
  value: "workspace-general",
  label: "General",
  icon: <BuildingIcon />,
};
const workspaceServerSection: SectionEntry = {
  value: "workspace-server",
  label: "Server",
  icon: <ServerIcon />,
};
const workspaceGitHubSection: SectionEntry = {
  value: "workspace-github",
  label: "GitHub",
  icon: <GitBranchIcon />,
};
const archivedDatabasesSection: SectionEntry = {
  value: "archived-databases",
  label: "Archived databases",
  icon: <ArchiveIcon />,
};
const aboutSections: SectionEntry[] = [
  { value: "about", label: "About", icon: <InfoIcon /> },
];

export interface SettingsDialogContentProps {
  section: SettingsSection;
  onSectionChange?: (section: SettingsSection) => void;
  /** Workspace › General is for Owner and Admin. Workspace › GitHub is for every member. */
  canManageWorkspace: boolean;
  /** Workspace › Archived databases, when the member can see an archived database (flow 5). */
  showArchivedDatabases?: boolean;
  showWorkspaceServer?: boolean;
  /** Content of the section, such as ProfileSettings. GitHub and Notifications come from their own screens. */
  children: ReactNode;
}

/** Settings Dialog of 880 by 640. Opens from the account menu and ⌘,. */
export function SettingsDialogContent(props: SettingsDialogContentProps) {
  const sectionRef = useRef<HTMLElement>(null);
  return (
    <DialogContent
      initialFocus={sectionRef}
      className="h-160 max-h-full gap-0 overflow-hidden p-0 sm:w-11/12 sm:max-w-220"
    >
      <SettingsPanels {...props} sectionRef={sectionRef} />
    </DialogContent>
  );
}

const wideSettings = "(min-width: 48rem)";

const SettingsSubpage = createContext<{
  active: boolean;
  open: (title: string, trigger: RefObject<HTMLButtonElement | null>) => void;
} | null>(null);

export function useSettingsSubpage() {
  return useContext(SettingsSubpage);
}

// Keep the narrow view inside the portal so each opening starts on the requested detail.
function SettingsPanels({
  sectionRef,
  section,
  onSectionChange,
  canManageWorkspace,
  showArchivedDatabases = false,
  showWorkspaceServer = false,
  children,
}: SettingsDialogContentProps & { sectionRef: RefObject<HTMLElement | null> }) {
  const workspaceSections = [
    ...(canManageWorkspace ? [generalSection] : []),
    ...(showWorkspaceServer ? [workspaceServerSection] : []),
    workspaceGitHubSection,
    ...(showArchivedDatabases ? [archivedDatabasesSection] : []),
  ];
  const groups = [
    { label: "Account", sections: accountSections },
    { label: "Preferences", sections: preferenceSections },
    { label: "Workspace", sections: workspaceSections },
    { label: "Work System", sections: aboutSections },
  ];
  const currentGroup = groups.find((group) =>
    group.sections.some((entry) => entry.value === section),
  );
  const title =
    currentGroup?.sections.find((entry) => entry.value === section)?.label ??
    "Settings";
  const sectionName =
    currentGroup && (section === "github" || section === "workspace-github")
      ? `${currentGroup.label} › ${title}`
      : title;
  const [view, setView] = useState<"detail" | "list">("detail");
  const navRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const savedScroll = useRef<number | null>(null);
  const [subpage, setSubpage] = useState<string>();
  const parent = useRef<{
    section: SettingsSection;
    trigger: RefObject<HTMLButtonElement | null>;
    scroll: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (parent.current && parent.current.section !== section) {
      parent.current = null;
      setSubpage(undefined);
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    } else if (subpage) {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    } else if (parent.current) {
      if (bodyRef.current) bodyRef.current.scrollTop = parent.current.scroll;
      parent.current.trigger.current?.focus({ preventScroll: true });
      parent.current = null;
    }
  }, [section, subpage]);

  useEffect(() => {
    const wide = window.matchMedia(wideSettings);
    function resize() {
      if (wide.matches) setView("detail");
      else if (navRef.current?.contains(document.activeElement))
        sectionRef.current?.focus({ preventScroll: true });
    }
    wide.addEventListener("change", resize);
    return () => wide.removeEventListener("change", resize);
  }, [sectionRef]);

  useLayoutEffect(() => {
    if (view === "list") {
      navRef.current
        ?.querySelector<HTMLElement>('[aria-current="page"]')
        ?.focus();
    } else if (savedScroll.current !== null) {
      if (!window.matchMedia(wideSettings).matches)
        sectionRef.current?.focus({ preventScroll: true });
      if (bodyRef.current) bodyRef.current.scrollTop = savedScroll.current;
      savedScroll.current = null;
    }
  }, [sectionRef, view]);

  function selectSection(next: SettingsSection) {
    if (subpage && next === section) setSubpage(undefined);
    if (view === "list") {
      setView("detail");
      if (next === section) return;
      savedScroll.current = 0;
    }
    onSectionChange?.(next);
  }

  return (
    <div
      data-view={view}
      className="group/settings flex min-h-0 flex-1 max-md:flex-col"
    >
      <DialogTitle
        className={
          view === "list"
            ? "sticky top-0 flex h-12 shrink-0 items-center bg-popover pr-12 pb-1 pl-6 leading-6 font-semibold md:sr-only"
            : "sr-only"
        }
      >
        Settings
      </DialogTitle>
      {/* Keep a focused row visible until the media query moves focus to the
          section. Otherwise display: none can blur it before the change event. */}
      <nav
        ref={navRef}
        aria-label="Settings"
        className="hidden min-h-0 flex-col overflow-y-auto focus-within:flex group-data-[view=list]/settings:max-md:flex max-md:flex-1 max-md:bg-popover max-md:px-3 md:flex md:w-52 md:shrink-0 md:border-r md:bg-sidebar md:pt-2"
      >
        {groups.map((group) => (
          <SidebarItems key={group.label}>
            <SidebarGroupLabel type="base" label={group.label} />
            {group.sections.map((entry) => (
              <SidebarMenuItem
                key={entry.value}
                label={entry.label}
                icon={entry.icon}
                active={entry.value === section}
                // macOS WebKit skips native buttons without an explicit tab stop.
                tabIndex={view === "list" ? 0 : undefined}
                onSelect={() => selectSection(entry.value)}
              />
            ))}
          </SidebarItems>
        ))}
      </nav>
      <section
        ref={sectionRef}
        tabIndex={-1}
        aria-label={subpage ?? sectionName}
        className="flex min-h-0 min-w-0 flex-1 flex-col outline-hidden group-data-[view=list]/settings:max-md:hidden"
      >
        <header
          className={
            subpage
              ? "flex shrink-0 flex-col pr-12 pb-3 pl-6 max-md:pr-6"
              : "flex h-14 shrink-0 items-center pr-12 pl-6 max-md:h-auto max-md:flex-col max-md:items-stretch max-md:pr-6 max-md:pb-3"
          }
        >
          <div
            className={
              subpage
                ? "flex h-12 items-start pt-2 pr-6"
                : "flex h-12 items-start pt-2 pr-6 md:hidden"
            }
          >
            <Button
              variant="ghost"
              size="sm"
              aria-label={subpage ? `Back to ${title}` : "Back to Settings"}
              className="-ml-2.5 text-sidebar-foreground"
              onClick={() => {
                if (subpage) {
                  setSubpage(undefined);
                  return;
                }
                savedScroll.current = bodyRef.current?.scrollTop ?? 0;
                setView("list");
              }}
            >
              <ChevronLeftIcon data-icon="inline-start" />
              {subpage ? title : "Settings"}
            </Button>
            {!subpage && currentGroup && (
              <span className="ml-1 flex h-7 items-center gap-3 text-xs text-muted-foreground before:h-3 before:w-px before:bg-input">
                {currentGroup.label}
              </span>
            )}
          </div>
          <h2 className="text-lg font-semibold max-md:text-base max-md:wrap-anywhere">
            {subpage ?? title}
          </h2>
        </header>
        <div
          ref={bodyRef}
          data-slot="settings-body"
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"
        >
          <SettingsSubpage.Provider
            value={{
              active: !!subpage,
              open: (name, trigger) => {
                parent.current = {
                  section,
                  trigger,
                  scroll: bodyRef.current?.scrollTop ?? 0,
                };
                setSubpage(name);
              },
            }}
          >
            {section === "recordings" && view === "list" ? null : children}
          </SettingsSubpage.Provider>
        </div>
      </section>
    </div>
  );
}
