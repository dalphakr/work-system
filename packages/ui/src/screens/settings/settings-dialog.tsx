import {
  DialogContent,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  ArchiveIcon,
  BellIcon,
  BuildingIcon,
  GitBranchIcon,
  InfoIcon,
  KeyRoundIcon,
  MonitorSmartphoneIcon,
  MousePointerClickIcon,
  PaletteIcon,
  ServerIcon,
  UserRoundIcon,
} from "lucide-react";
import { type ReactNode, useRef } from "react";

export type SettingsSection =
  | "profile"
  | "sign-in"
  | "sessions"
  | "github"
  | "navigation"
  | "appearance"
  | "notifications"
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
export function SettingsDialogContent({
  section,
  onSectionChange,
  canManageWorkspace,
  showArchivedDatabases = false,
  showWorkspaceServer = false,
  children,
}: SettingsDialogContentProps) {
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
  const items = groups.flatMap((group) =>
    group.sections.map((entry) => ({
      value: entry.value,
      label:
        entry.value === "github" || entry.value === "workspace-github"
          ? `${group.label} › GitHub`
          : entry.label,
    })),
  );
  const title =
    items.find((entry) => entry.value === section)?.label ?? "Settings";
  // Opening focuses the section, so no ring lands on the first nav item (Profile) while
  // another section shows. Tab moves on to the section's controls, Shift+Tab to the nav.
  const sectionRef = useRef<HTMLElement>(null);

  return (
    <DialogContent
      initialFocus={sectionRef}
      className="h-160 max-h-full gap-0 overflow-hidden p-0 sm:w-11/12 sm:max-w-220"
    >
      <DialogTitle className="sr-only">Settings</DialogTitle>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings"
          className="hidden w-52 shrink-0 flex-col overflow-y-auto border-r bg-sidebar pt-2 md:flex"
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
                  onSelect={() => onSectionChange?.(entry.value)}
                />
              ))}
            </SidebarItems>
          ))}
        </nav>
        <section
          ref={sectionRef}
          tabIndex={-1}
          aria-label={title}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-hidden"
        >
          <header className="flex h-14 shrink-0 items-center pr-12 pl-6">
            <h2 className="hidden text-base font-semibold md:block">{title}</h2>
            <Select
              items={items}
              value={section}
              onValueChange={(value) => {
                const next = groups
                  .flatMap((group) => group.sections)
                  .find((entry) => entry.value === value);
                if (next) onSectionChange?.(next.value);
              }}
            >
              <SelectTrigger
                aria-label="Section"
                className="w-56 max-w-full md:hidden"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groups.map((group) => (
                  <SelectGroup key={group.label}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {group.sections.map((entry) => (
                      <SelectItem key={entry.value} value={entry.value}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </header>
          <div
            data-slot="settings-body"
            className="min-h-0 flex-1 overflow-y-auto px-6 pb-6"
          >
            {children}
          </div>
        </section>
      </div>
    </DialogContent>
  );
}
