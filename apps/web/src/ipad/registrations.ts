import { saveBeforeWorkspaceChange } from "../features/projects/branch-save.ts";
import type {
  RegistrationIdentity,
  UpdateServerAddressResult,
} from "../registered-workspaces.ts";
import { layoutKey, removeStorage } from "../storage.ts";
import { sameRegistration } from "../unread.ts";
import { tabletRequest } from "./git/disk.ts";
import { padAction } from "./native.ts";
import {
  readForStartup,
  retireTabletDocument,
  stopVisibleReads,
  trackTabletNavigation,
} from "./session-requests.ts";
import { WorkspaceSaveBlocked } from "./workspace-save-blocked.ts";

export type Saved = RegistrationIdentity & {
  id: string;
  memberName: string;
  workspaceName: string;
  memberEmail: string;
  signedIn: boolean;
  notifications: number;
  hasServerIdentity: boolean;
  lastUsedAt?: number;
  verifiedOrigins: string[];
};
export type Registrations = {
  origin: string;
  active: string;
  registrations: Saved[];
};
type Bridge = NonNullable<Window["workSystemWorkspaces"]>;
type Work = {
  dataChanges: number;
  agentThreads: number;
  version: string | null;
};
type Removal = { removed: true } | { removed: false; counts: Work };
type Choice =
  | { id: string }
  | { address: string; trustedLAN: boolean }
  | { add: true };

export function parseWorkspace(value: string) {
  if (
    !value ||
    value.includes("\\") ||
    Array.from(value).some((char) => char.charCodeAt(0) < 32)
  )
    throw Error("Enter a workspace address.");
  const url = new URL(value.includes("://") ? value : `https://${value}`);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" &&
      !/^\/(?:invite|reset)\/[^/]+\/?$/.test(url.pathname))
  )
    throw Error("Invalid workspace link.");
  return url;
}

export function installWorkspaceBridge(actions: {
  manage(): void;
  add(address: string, path?: string): void;
  changed(current: Registrations): void;
}) {
  const lifetime = new AbortController();
  const versions = new Map<string, string | null>();
  let current: Registrations | undefined;
  let reading = false;
  let generation = 0;
  let busy = false;
  let timer: number | undefined;

  function key(entry: RegistrationIdentity) {
    const saved = current?.registrations.find((row) =>
      sameRegistration(row, entry),
    );
    if (!saved) throw Error("This workspace is no longer available.");
    return {
      id: saved.id,
      origin: saved.origin,
      memberId: saved.memberId,
      workspaceId: saved.workspaceId,
    };
  }
  const saveLayout = () =>
    window.dispatchEvent(new Event("work-system:save-layout"));
  const activeRow = () =>
    current?.registrations.find((row) => row.id === current?.active);
  let transitioning = false;

  // Do not queue a second tap or shortcut behind a save. Its destination
  // and the state the user reviewed may already belong to a previous login.
  async function transition<T>(
    run: () => Promise<T>,
    target?: ReturnType<typeof key>,
    replacesDocument?: (result: T) => boolean,
  ): Promise<T> {
    if (transitioning) throw new WorkspaceSaveBlocked();
    transitioning = true;
    let restoreReads: (() => void) | undefined;
    try {
      const active = activeRow();
      const selected = current?.active;
      if (!target || target.id === selected) {
        const saved = await saveBeforeWorkspaceChange(active).catch(
          () => false,
        );
        const now = activeRow();
        if (
          !saved ||
          selected !== current?.active ||
          (active &&
            (!now ||
              !sameRegistration(active, now) ||
              active.signedIn !== now.signedIn))
        )
          throw new WorkspaceSaveBlocked();
      }
      lifetime.signal.throwIfAborted();
      if (target && key(target).id !== target.id)
        throw new WorkspaceSaveBlocked();
      if (replacesDocument && (!target || target.id === selected))
        restoreReads = stopVisibleReads();
      const result = await run();
      if (restoreReads && replacesDocument?.(result)) {
        restoreReads = undefined;
        retireTabletDocument();
      }
      return result;
    } finally {
      restoreReads?.();
      transitioning = false;
    }
  }
  function accept(result: Registrations) {
    if (lifetime.signal.aborted) return result;
    current = result;
    const active = result.registrations.find((row) => row.id === result.active);
    bridge.origin = result.origin;
    bridge.verifiedOrigins = active?.verifiedOrigins ?? [];
    actions.changed(result);
    if (active && reading)
      window.dispatchEvent(
        new CustomEvent("work-system:workspace-unread", {
          detail: { active, registrations: result.registrations },
        }),
      );
    return result;
  }
  async function refresh() {
    const request = ++generation;
    // This is a read from the local session, with no upstream request. A
    // stalled loopback connection must leave the chooser's Retry usable.
    const snapshot = await readForStartup(lifetime.signal, 10000, (signal) =>
      tabletRequest<Registrations>("registrations", {}, signal),
    );
    return request === generation ? accept(snapshot) : snapshot;
  }
  async function choose(input: Choice, expected?: Saved) {
    const target =
      "id" in input
        ? current?.registrations.find((row) => row.id === input.id)
        : undefined;
    return transition(
      async () => {
        if (
          "id" in input &&
          (!target ||
            (expected && !sameRegistration(expected, target)) ||
            !current?.registrations.some(
              (row) => row.id === input.id && sameRegistration(row, target),
            ))
        )
          throw new WorkspaceSaveBlocked();
        saveLayout();
        ++generation;
        return tabletRequest<Registrations>("choose", input, lifetime.signal);
      },
      undefined,
      () => true,
    );
  }
  // The shell is already showing the active account's live count. Only ask
  // the native session for inactive registrations while the app is visible.
  async function updateCounts() {
    if (!reading || document.hidden || busy || lifetime.signal.aborted) return;
    busy = true;
    const request = generation;
    try {
      const snapshot = await tabletRequest<Registrations>(
        "unread",
        {},
        lifetime.signal,
      );
      if (
        request === generation &&
        reading &&
        snapshot.active === current?.active
      )
        accept(snapshot);
    } catch {
      // Retain the last confirmed counts during offline work.
    } finally {
      busy = false;
      if (reading && !lifetime.signal.aborted) {
        window.clearTimeout(timer);
        timer = window.setTimeout(updateCounts, 60000);
      }
    }
  }
  function start() {
    reading = true;
    void updateCounts();
  }
  function pause() {
    reading = false;
    window.clearTimeout(timer);
  }
  function presentAdd(address: string, path?: string) {
    return transition(async () => actions.add(address, path));
  }

  async function verifyRegistration(row: Saved, candidate: string) {
    const url = parseWorkspace(candidate);
    if (
      !row.hasServerIdentity ||
      url.protocol !== "https:" ||
      url.pathname !== "/"
    )
      return { verified: false };
    const request = key(row);
    return transition(async () => {
      const reply = await tabletRequest<{
        verified?: boolean;
        origins?: string[];
      }>(
        "registration/address",
        { ...request, address: url.origin, verifyOnly: true },
        lifetime.signal,
      );
      if (!reply.verified) return { verified: false };
      if (request.id === current?.active)
        bridge.verifiedOrigins = reply.origins;
      return { verified: true, origins: reply.origins };
    }, request);
  }

  const bridge: Bridge = {
    origin: "",
    initialRegistrations(active) {
      return { active, registrations: current?.registrations ?? [] };
    },
    async manage() {
      actions.manage();
    },
    async openAddWorkspace(address) {
      await presentAdd(address);
    },
    async select(row) {
      await choose({ id: key(row).id });
      window.location.replace("/");
    },
    async countLocalWork(row) {
      const request = key(row);
      const work = await tabletRequest<Work>(
        "registration/work",
        request,
        lifetime.signal,
      );
      versions.set(request.id, work.version);
      return work;
    },
    async removeIfUnchanged(row, expected) {
      const request = key(row);
      if (!versions.has(request.id)) throw Error("Check the saved work again.");
      const version = versions.get(request.id);
      return transition(
        async () => {
          saveLayout();
          const response = await tabletRequest<Removal>(
            "registration/remove",
            {
              ...request,
              expected: { ...expected, version },
            },
            lifetime.signal,
          );
          if (!response.removed) {
            versions.set(request.id, response.counts.version);
            return response;
          }
          versions.delete(request.id);
          removeStorage(layoutKey(row.workspaceId, row.memberId));
          if (request.id === current?.active) {
            ++generation;
            window.location.replace("/");
          } else {
            await refresh();
          }
          return response;
        },
        request,
        (result) => result.removed,
      );
    },
    async updateAddress(row, newAddress) {
      const request = key(row);
      const url = parseWorkspace(newAddress.trim());
      if (url.pathname !== "/")
        throw Error("Enter the server address without a path.");
      const trustedLAN = url.protocol === "http:";
      if (
        trustedLAN &&
        !(await padAction<boolean>("confirmAddress", {
          origin: url.origin,
          unencrypted: true,
        }))
      )
        return {
          ok: false,
          code: "cancelled",
          reason: "The saved address hasn't changed.",
        };
      return transition(
        async () => {
          saveLayout();
          const result = await tabletRequest<UpdateServerAddressResult>(
            "registration/address",
            { ...request, address: url.origin, trustedLAN },
            lifetime.signal,
          );
          if (result.ok) {
            if (request.id === current?.active) {
              ++generation;
              window.location.replace("/");
            } else await refresh();
          }
          return result;
        },
        request,
        (result) => result.ok,
      );
    },
    async verifyOrigin(candidate) {
      const row = activeRow();
      if (!row?.signedIn || !row.hasServerIdentity) return { verified: false };
      return verifyRegistration(row, candidate);
    },
  };
  const stopNavigation = trackTabletNavigation();
  window.workSystemWorkspaces = bridge;
  window.addEventListener("work-system:workspace-unread-ready", start);
  window.addEventListener("work-system:workspace-unread-stop", pause);
  window.addEventListener("online", updateCounts);
  document.addEventListener("visibilitychange", updateCounts);
  return {
    refresh,
    choose,
    presentAdd,
    async prove(row: Saved, origin: string) {
      try {
        return (await verifyRegistration(row, origin)).verified;
      } catch (error) {
        if (error instanceof WorkspaceSaveBlocked || lifetime.signal.aborted)
          throw error;
        return false;
      }
    },
    stop() {
      stopNavigation();
      lifetime.abort();
      pause();
      window.removeEventListener("work-system:workspace-unread-ready", start);
      window.removeEventListener("work-system:workspace-unread-stop", pause);
      window.removeEventListener("online", updateCounts);
      document.removeEventListener("visibilitychange", updateCounts);
      if (window.workSystemWorkspaces === bridge)
        delete window.workSystemWorkspaces;
    },
  };
}
