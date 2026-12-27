import { useEffect, useState } from "react";
import type { Session } from "./feature";
import type { RegistrationRemovalBridge } from "./registration-removal";
import { snapshotRegistrations } from "./unread.ts";
/** Desktop registrations in stored order, including the current one when the snapshot lists it. */
export function useRegistrations(session: Session) {
  const { id: workspaceId } = session.workspace,
    { id: memberId } = session.member;
  const origin = workspaceOrigin();
  const scope = JSON.stringify([origin, workspaceId, memberId]);
  const [snapshot, setSnapshot] = useState(() => {
    const active = { origin, workspaceId, memberId };
    const initial = window.workSystemWorkspaces?.initialRegistrations?.(active);
    const rows = snapshotRegistrations(initial, active);
    return rows ? { scope, rows } : undefined;
  });
  useEffect(() => {
    if (
      !window.workSystemWorkspaces &&
      !("workSystemLocal" in window) &&
      !window.workSystemNotifications
    )
      return;
    const active = { origin, workspaceId, memberId };
    const receive = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      if (event.detail === null) {
        setSnapshot(undefined);
        return;
      }
      const rows = snapshotRegistrations(event.detail, active);
      if (rows) setSnapshot({ scope, rows });
    };
    window.addEventListener("work-system:workspace-unread", receive);
    window.dispatchEvent(
      new CustomEvent("work-system:workspace-unread-ready", { detail: active }),
    );
    return () => {
      window.removeEventListener("work-system:workspace-unread", receive);
      window.dispatchEvent(new Event("work-system:workspace-unread-stop"));
    };
  }, [scope, origin, workspaceId, memberId]);
  return snapshot?.scope === scope ? snapshot.rows : [];
}

export interface RegistrationIdentity {
  origin: string;
  workspaceId: string;
  memberId: string;
}

export type UpdateServerAddressResult =
  | { ok: true; origin: string; sessionValid: boolean }
  | { ok: false; code: string; reason: string };

declare global {
  interface Window {
    workSystemWorkspaces?: RegistrationRemovalBridge & {
      origin: string;
      initialRegistrations?(active: RegistrationIdentity): unknown;
      verifiedOrigins?: readonly string[];
      isIntegratedServer?: boolean;
      hostRequestHeaders?(command: string): Promise<Record<string, string>>;
      manage(): Promise<void>;
      select(registration: RegistrationIdentity): Promise<void>;
      remove?(registration: RegistrationIdentity): Promise<void>;
      updateAddress?(
        registration: RegistrationIdentity,
        newAddress: string,
      ): Promise<UpdateServerAddressResult>;
      verifyOrigin?(
        candidateOrigin: string,
      ): Promise<{ verified: boolean; origins?: string[] }>;
      openAddWorkspace?(address: string): Promise<void>;
    };
  }
}
export function workspaceOrigin() {
  return window.workSystemWorkspaces?.origin ?? window.location.origin;
}

/**
 * Current primary workspace origin plus any A-63 1 cryptographically verified
 * additional origins for the same Work System server.
 */
export function workspaceOrigins(): string[] {
  const primary = workspaceOrigin();
  const extra = window.workSystemWorkspaces?.verifiedOrigins ?? [];
  const seen = new Set<string>([primary]);
  for (const item of extra) {
    if (typeof item === "string" && /^https?:\/\//.test(item)) {
      try {
        seen.add(new URL(item).origin);
      } catch {
        /* ignore malformed origin */
      }
    }
  }
  return [...seen];
}

export function isWorkspaceOrigin(candidate: string): boolean {
  try {
    const normalized = new URL(candidate).origin;
    return workspaceOrigins().includes(normalized);
  } catch {
    return false;
  }
}

export function useWorkspaceOrigins(): readonly string[] {
  const [origins, setOrigins] = useState<string[]>(() => workspaceOrigins());
  useEffect(() => {
    const sync = () => setOrigins(workspaceOrigins());
    window.addEventListener("work-system:verified-origins-changed", sync);
    sync();
    return () =>
      window.removeEventListener("work-system:verified-origins-changed", sync);
  }, []);
  return origins;
}

export function canManageIntegratedServer(session: Session) {
  return (
    session.member.role === "owner" &&
    window.workSystemWorkspaces?.isIntegratedServer === true
  );
}
