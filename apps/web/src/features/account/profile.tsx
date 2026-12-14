import { Button } from "@work-system/ui/components/ui/button";
import { useEffect } from "react";
import type { ScreenProps } from "../../feature";
import { canManageIntegratedServer } from "../../registered-workspaces";
import { type AccountSection, isAccountSection } from "./settings-sections";

function openSettings(section: AccountSection) {
  window.dispatchEvent(
    new CustomEvent("work-system:open-settings", { detail: { section } }),
  );
}

export function ProfileScreen({
  location,
  session,
  focused = true,
}: ScreenProps) {
  const requested = isAccountSection(location.id) ? location.id : "profile";
  const section =
    requested === "workspace-general" && session.member.role === "member"
      ? "workspace-github"
      : requested;
  const denied =
    section === "workspace-server" && !canManageIntegratedServer(session);
  useEffect(() => {
    if (!focused || denied) return;
    let active = true;
    // On session restore the enclosing workspace installs its listener after this effect.
    queueMicrotask(() => {
      if (active) openSettings(section);
    });
    return () => {
      active = false;
    };
  }, [focused, section, denied]);
  if (denied) return <p>This page doesn't exist or you don't have access.</p>;
  return (
    <div className="grid h-full place-items-center">
      <Button variant="outline" onClick={() => openSettings(section)}>
        Open settings
      </Button>
    </div>
  );
}
