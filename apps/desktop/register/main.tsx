import { invoke } from "@tauri-apps/api/core";
import "@work-system/ui/styles/globals.css";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RemoveWorkspaceDialogContent } from "@work-system/ui/patterns/account/workspace-menu";
import type { AddWorkspaceError } from "@work-system/ui/screens/account/add-workspace-screen";
import { AuthScreen } from "@work-system/ui/screens/account/auth-layout";
import {
  RegistrationAlerts,
  WorkspaceChooserScreen,
} from "@work-system/ui/screens/account/workspace-chooser-screen";
import {
  addWorkspaceError,
  DesktopAddWorkspace,
} from "@work-system/web/src/features/account/add-workspace";
import {
  type AddressPlan,
  planAddress,
} from "@work-system/web/src/features/account/open-address";
import { UpdateServerAddressDialog } from "@work-system/web/src/features/account/update-server-address-dialog";
import type { UpdateServerAddressResult } from "@work-system/web/src/registered-workspaces";
import {
  type RemovalState,
  registrationRemoval,
} from "@work-system/web/src/registration-removal";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import productMark from "../src-tauri/icons/icon.png?no-inline";

// The native commands return fixed public reasons. Never render a raw IPC error.
function failureCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? error.code
    : error;
}

const savedAccountUnavailable =
  "This Mac can't access the saved account. Try again when keychain access is available.";

function openFailure(error: unknown, title = "Couldn't open the workspace.") {
  if (failureCode(error) === "registration_locked")
    return savedAccountUnavailable;
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    "reason" in error &&
    typeof error.reason === "string" &&
    error.reason
  )
    return `${title} ${error.reason}`;
  return failureCode(error) === "workspace_save_failed"
    ? "Couldn't save your current tabs. Return to the workspace to check them."
    : title;
}

function addressFieldError(error: unknown) {
  const code = failureCode(error);
  return code === "unreachable" || code === "not_work_system";
}

interface Row {
  origin: string;
  workspaceId: string;
  memberId: string;
  workspaceName: string;
  memberEmail: string;
  signedIn?: boolean;
  verifiedOrigins?: string[];
  hasServerIdentity?: boolean;
  current?: boolean;
  lastUsedAt?: number;
}

function rowKey(row: Row) {
  return JSON.stringify([row.origin, row.workspaceId, row.memberId]);
}

interface ResolvedAddressLink {
  matched: boolean;
  registration?: {
    origin: string;
    workspaceId: string;
    memberId: string;
  };
  path?: string;
}

declare global {
  interface Window {
    /** Desktop entry for a Work System address the app received (A-56, A-58). */
    __workSystemOpenAddress?: (address: string) => void;
    /** Prefills Add a workspace after a failed server address verification (A-63). */
    __workSystemFillAddWorkspace?: (address: string) => void;
  }
}

// An address can arrive before the registration window has mounted.
type Entry = { kind: "link" | "add"; address: string } | { kind: "choose" };
const received: Entry[] = [];
let receive = (entry: Entry) => {
  received.push(entry);
};
window.__workSystemOpenAddress = (address) =>
  receive({ kind: "link", address });
window.__workSystemFillAddWorkspace = (address) =>
  receive({ kind: "add", address });

window.addEventListener("work-system:choose-workspace", () =>
  receive({ kind: "choose" }),
);

interface AddForm {
  address: string;
  error?: AddWorkspaceError;
  /** Location to open after Continue on the filled server (A-58 3). */
  path?: string;
  version: number;
}
type Fill = (next: Omit<AddForm, "version">) => void;

/** The built-in server's start in the integrated app; null in the client app (02 A-64). */
type ServerStart =
  | { state: "starting" }
  | { state: "ready" }
  | { state: "failed"; reason: string }
  | null;

/** Reports the start as it changes and resolves once it is no longer starting. */
async function waitForServer(report: (start: ServerStart) => void) {
  for (;;) {
    const start = await invoke<ServerStart>("embedded_status");
    report(start);
    if (start?.state !== "starting") return start;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function showRegistration() {
  return invoke<void>("manage_registrations").catch(() => undefined);
}

async function openPlan(plan: AddressPlan<Row>, fill: Fill, wait = false) {
  if (plan.kind === "add") {
    fill({ address: plan.server, path: plan.path });
    await showRegistration();
    return;
  }
  if (plan.kind === "select")
    await invoke("select_registration", {
      key: plan.registration,
      path: plan.path,
      wait,
    });
  else await invoke("connect", { address: plan.address, wait });
}

function RemoveDialog({
  row,
  close,
  removed,
}: {
  row: Row;
  close: () => void;
  removed: () => void;
}) {
  const [state, update] = useState<RemovalState>({ state: "counting" });
  const [removal] = useState(() =>
    registrationRemoval(
      {
        countLocalWork: (key) => invoke("count_local_work", { key }),
        removeIfUnchanged: (key, expectedCounts) =>
          invoke("remove_if_unchanged", { key, expectedCounts }),
      },
      row,
      update,
    ),
  );
  useEffect(() => {
    void removal.count();
    return () => removal.cancel();
  }, [removal]);
  const pending = state.state === "counted" && !!state.pending;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <RemoveWorkspaceDialogContent
        workspaceName={row.workspaceName}
        email={row.memberEmail}
        serverAddress={row.origin}
        localWork={state}
        pending={pending}
        onRetryCount={() => void removal.count()}
        onRemove={() =>
          void removal.confirm().then((ok) => {
            if (ok) removed();
          })
        }
      />
    </AlertDialog>
  );
}

function Registration() {
  const [removing, setRemoving] = useState<Row>();
  const [updatingAddress, setUpdatingAddress] = useState<Row>();
  const [list, setList] = useState<{ rows: Row[]; active: boolean }>();
  const rows = list?.rows ?? [];
  const [form, setForm] = useState<AddForm>({ address: "", version: 0 });
  const [failure, setFailure] = useState<{ message: string; key?: string }>();
  const [retrying, setRetrying] = useState<"server" | "list">();
  const [openingMac, setOpeningMac] = useState(false);
  const [starting, setStarting] = useState(true);
  const [adding, setAdding] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [server, setServer] = useState<ServerStart>(null);
  /** The built-in server's address once it runs; undefined in the client app (02 A-60). */
  const [thisMacOrigin, setThisMacOrigin] = useState<string>();
  const latestRead = useRef(0);
  const selecting = useRef(false);
  const [openingKey, setOpeningKey] = useState<string>();
  const fill = useCallback<Fill>((next) => {
    setAdding(true);
    setForm((previous) => ({ ...next, version: previous.version + 1 }));
  }, []);
  // The native resume slot isn't exposed. An origin alone may name several accounts.
  const reportRestore = useCallback(
    (address: string, saved: Row[], error: unknown) => {
      const matches = saved.filter(
        (row) =>
          row.origin === address || row.verifiedOrigins?.includes(address),
      );
      const [only] = matches;
      setFailure({
        key: only && matches.length === 1 ? rowKey(only) : undefined,
        message: openFailure(error, "Couldn't reopen the last workspace."),
      });
      if (saved.length) setAdding(false);
    },
    [],
  );
  const restoreIntegrated = useCallback(
    async (address: string | null, saved: Row[]) => {
      if (!address) return;
      fill({ address });
      try {
        await invoke("connect", { address, resume: true });
      } catch (reason) {
        if (saved.length) reportRestore(address, saved, reason);
        else
          setFailure({
            message:
              failureCode(reason) === "registration_locked"
                ? savedAccountUnavailable
                : "Reconnect to this workspace or enter another address.",
          });
      }
    },
    [fill, reportRestore],
  );
  async function retryServer() {
    if (selecting.current || retrying) return;
    setRetrying("server");
    try {
      await invoke("embedded_retry");
      const start = await waitForServer((next) => {
        if (next?.state !== "starting") setServer(next);
      });
      if (start?.state === "ready") {
        setFailure(undefined);
        await restoreIntegrated(
          await invoke<string | null>("last_workspace"),
          rows,
        );
      }
    } finally {
      setRetrying(undefined);
    }
  }
  useEffect(() => {
    if (server?.state !== "ready") return;
    void invoke<string | null>("embedded_origin").then(
      (origin) => setThisMacOrigin(origin ?? undefined),
      () => undefined,
    );
  }, [server]);
  // After the built-in server's registration was removed, sign in to it again (02 A-60).
  const removedThisMacOrigin = rows.some(
    (row) =>
      row.origin === thisMacOrigin ||
      (thisMacOrigin !== undefined &&
        row.verifiedOrigins?.includes(thisMacOrigin)),
  )
    ? undefined
    : thisMacOrigin;
  async function openThisMac(origin: string) {
    if (selecting.current || retrying) return;
    selecting.current = true;
    setOpeningMac(true);
    setFailure(undefined);
    try {
      await invoke("connect", { address: origin });
    } catch (error) {
      if (addressFieldError(error))
        fill({ address: origin, error: addWorkspaceError(error) });
      else setFailure({ message: openFailure(error) });
    } finally {
      selecting.current = false;
      setOpeningMac(false);
    }
  }
  const reloadRows = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      const state = await invoke<{ rows: Row[]; active: boolean }>(
        "registration_list",
      );
      if (read === latestRead.current) {
        setList(state);
        setListFailed(false);
      }
      return state;
    } catch (error) {
      if (read === latestRead.current) setListFailed(true);
      throw error;
    }
  }, []);
  async function selectSaved(row: Row) {
    if (selecting.current || retrying) return;
    const key = rowKey(row);
    selecting.current = true;
    setOpeningKey(key);
    setFailure(undefined);
    try {
      await invoke("select_registration", { key: row });
    } catch (error) {
      setFailure({ message: openFailure(error), key });
      if (failureCode(error) === "registration_missing")
        void reloadRows().catch(() => undefined);
    } finally {
      selecting.current = false;
      setOpeningKey(undefined);
    }
  }
  useEffect(() => {
    const load = reloadRows;
    async function openReceived(address: string) {
      setFailure(undefined);
      let plan: AddressPlan<Row> | undefined;
      try {
        const { rows: loaded } = await load();
        plan = planAddress(address, "link", loaded);
        // 02 A-63 1: Verify whether an unrecognized link origin belongs to an existing registration
        // without moving the existing registration's primary address (0 credentials sent).
        if (plan.kind === "add" && loaded.length > 0) {
          const resolved = await invoke<ResolvedAddressLink>(
            "resolve_address_link",
            { address },
          ).catch((): ResolvedAddressLink => ({ matched: false }));
          if (resolved.matched && resolved.registration) {
            const matchedRow = loaded.find(
              (r) =>
                r.origin === resolved.registration?.origin &&
                r.workspaceId === resolved.registration?.workspaceId &&
                r.memberId === resolved.registration?.memberId,
            );
            if (matchedRow) {
              plan = {
                kind: "select",
                registration: matchedRow,
                path: resolved.path ?? plan.path,
              };
            }
          }
        }
        // A received address waits for a switch already running instead of failing (A-58 6).
        // At startup the restored page may still be loading, so its tabs cannot be read yet; retry
        // the save for a few seconds before reporting it.
        for (let attempt = 1; ; attempt++) {
          try {
            await openPlan(plan, fill, true);
            break;
          } catch (error) {
            if (failureCode(error) !== "workspace_save_failed" || attempt === 8)
              throw error;
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }
      } catch (error) {
        const failed = plan;
        if (failed?.kind === "connect" && addressFieldError(error))
          fill({ address: failed.address, error: addWorkspaceError(error) });
        else {
          if (failed?.kind === "select") setAdding(false);
          setFailure({
            message: openFailure(error),
            key:
              failed?.kind === "select"
                ? rowKey(failed.registration)
                : undefined,
          });
        }
        await showRegistration();
      }
    }
    let mounted = true;
    const queued = received.splice(0);
    async function handle(entry: Entry) {
      if (!mounted) return;
      setFailure(undefined);
      if (entry.kind === "link") await openReceived(entry.address);
      else {
        if (entry.kind === "add") fill({ address: entry.address });
        else setAdding(false);
        await showRegistration();
      }
    }
    // The chooser becomes interactive only after the one cold-start decision and any
    // launch links. Focus and registration changes only refresh the list.
    let opening = (async () => {
      const start = await waitForServer(setServer);
      if (!mounted) return;
      const [address, links, list] = await Promise.all([
        invoke<string | null>("last_workspace").catch(() => null),
        invoke<string[]>("take_received_addresses").catch(() => []),
        load().catch(() => undefined),
      ]);
      if (!mounted) return;
      queued.unshift(
        ...links.map((address): Entry => ({ kind: "link", address })),
      );
      if (start?.state === "ready") {
        await restoreIntegrated(address, list?.rows ?? []);
      } else if (
        start === null &&
        queued.length === 0 &&
        address &&
        !list?.active
      ) {
        try {
          await invoke("connect", { address, resume: true });
        } catch (reason) {
          if (list?.rows.length || !list)
            reportRestore(address, list?.rows ?? [], reason);
        }
      }
      while (queued.length && mounted) {
        const entry = queued.shift();
        if (entry) await handle(entry);
      }
      if (mounted) {
        receive = (entry) => {
          opening = opening.then(() => handle(entry));
        };
        setStarting(false);
      }
    })();
    receive = (entry) => {
      queued.push(entry);
    };
    const refresh = () => {
      void load().catch(() => undefined);
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("work-system:registrations-changed", refresh);
    return () => {
      mounted = false;
      receive = (entry) => {
        received.push(entry);
      };
      window.removeEventListener("focus", refresh);
      window.removeEventListener("work-system:registrations-changed", refresh);
    };
  }, [fill, reloadRows, reportRestore, restoreIntegrated]);
  if (starting || (!list && !listFailed))
    return (
      <AuthScreen>
        <div
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Spinner aria-hidden="true" />
          {server?.state === "starting"
            ? "Starting workspace server…"
            : "Opening workspace…"}
        </div>
      </AuthScreen>
    );
  const choose = !adding && (rows.length > 0 || listFailed || !!openingKey);
  const back = list?.active
    ? () => {
        void invoke("back_to_workspace");
      }
    : undefined;
  const byKey = new Map(rows.map((row) => [rowKey(row), row]));
  const alerts = {
    busy: !!openingKey || openingMac || !!retrying,
    problem:
      choose && failure?.key && byKey.has(failure.key)
        ? undefined
        : failure?.message,
    listFailed: choose && listFailed,
    retrying,
    server: server?.state === "failed" ? server : undefined,
    onRetryList: () => {
      setRetrying("list");
      void reloadRows()
        .catch(() => undefined)
        .finally(() => setRetrying(undefined));
    },
    onRetryServer: () => void retryServer().catch(() => undefined),
    onOpenServerLog: () =>
      void invoke("embedded_open_log").catch(() => undefined),
  };
  const onOpenThisMac = removedThisMacOrigin
    ? () => void openThisMac(removedThisMacOrigin)
    : undefined;
  return (
    <>
      {choose && (
        <WorkspaceChooserScreen
          {...alerts}
          rows={rows.map((row) => {
            const key = rowKey(row);
            return {
              key,
              workspaceName: row.workspaceName,
              email: row.memberEmail,
              serverAddress: row.origin,
              signedIn: row.signedIn !== false,
              current: row.current,
              opening: openingKey === key,
              failure: failure?.key === key ? failure.message : undefined,
            };
          })}
          onSelect={(key) => {
            const row = byKey.get(key);
            if (row) void selectSaved(row);
          }}
          onUpdateAddress={(key) => setUpdatingAddress(byKey.get(key))}
          onRemove={(key) => setRemoving(byKey.get(key))}
          onAdd={() => {
            setFailure(undefined);
            fill({ address: "" });
          }}
          onBack={back}
          onOpenThisMac={onOpenThisMac}
        />
      )}
      {updatingAddress && (
        <UpdateServerAddressDialog
          key={rowKey(updatingAddress)}
          open
          target={{
            origin: updatingAddress.origin,
            workspaceId: updatingAddress.workspaceId,
            memberId: updatingAddress.memberId,
            workspaceName: updatingAddress.workspaceName,
            memberEmail: updatingAddress.memberEmail,
          }}
          onOpenChange={(open) => {
            if (!open) setUpdatingAddress(undefined);
          }}
          onVerify={(newAddress) =>
            invoke<UpdateServerAddressResult>("update_server_address", {
              key: {
                origin: updatingAddress.origin,
                workspaceId: updatingAddress.workspaceId,
                memberId: updatingAddress.memberId,
              },
              newAddress,
            })
          }
          onAddWorkspace={(address) => {
            setFailure(undefined);
            fill({ address });
          }}
          onSuccess={() => {
            setFailure(undefined);
            void reloadRows().catch(() => undefined);
          }}
        />
      )}
      {removing && (
        <RemoveDialog
          row={removing}
          close={() => setRemoving(undefined)}
          removed={() => {
            setList((previous) => {
              if (!previous) return previous;
              const remaining = previous.rows.filter(
                (r) =>
                  r.origin !== removing.origin ||
                  r.workspaceId !== removing.workspaceId ||
                  r.memberId !== removing.memberId,
              );
              return {
                rows: remaining,
                active: previous.active && remaining.length > 0,
              };
            });
            setFailure(undefined);
            void reloadRows().catch(() => undefined);
            setRemoving(undefined);
          }}
        />
      )}
      {!choose && (
        <DesktopAddWorkspace
          productMark={
            <img
              src={productMark}
              alt="Work System"
              width={32}
              height={32}
              className="pointer-events-none size-8"
            />
          }
          onOpenThisMac={onOpenThisMac}
          onAddressEdit={() => setFailure(undefined)}
          busy={alerts.busy}
          alerts={(pending) => (
            <RegistrationAlerts {...alerts} busy={alerts.busy || pending} />
          )}
          key={form.version}
          initialAddress={form.address}
          initialError={form.error}
          connect={async (typed) => {
            setFailure(undefined);
            try {
              const trimmed = typed.trim();
              // Pasting a worksystem:// or full location URL belonging to an existing server
              // verifies its identity and opens in the existing registration without moving it (A-63 1).
              if (
                rows.length > 0 &&
                (/^worksystem:/i.test(trimmed) ||
                  /^https?:\/\/[^/\s]+(?:\/(?:threads|projects|data|attachments)\/|\/#\/)/i.test(
                    trimmed,
                  ))
              ) {
                const linkPlan = planAddress(trimmed, "link", rows);
                if (linkPlan.kind === "select") {
                  await openPlan(linkPlan, fill);
                  setAdding(false);
                  setForm((previous) => ({ ...previous, path: undefined }));
                  return;
                }
                const resolved = await invoke<ResolvedAddressLink>(
                  "resolve_address_link",
                  { address: trimmed },
                ).catch((): ResolvedAddressLink => ({ matched: false }));
                if (resolved.matched && resolved.registration) {
                  const matchedRow = rows.find(
                    (r) =>
                      r.origin === resolved.registration?.origin &&
                      r.workspaceId === resolved.registration?.workspaceId &&
                      r.memberId === resolved.registration?.memberId,
                  );
                  if (matchedRow) {
                    await openPlan(
                      {
                        kind: "select",
                        registration: matchedRow,
                        path: resolved.path ?? "/",
                      },
                      fill,
                    );
                    setAdding(false);
                    setForm((previous) => ({ ...previous, path: undefined }));
                    return;
                  }
                }
              }
              const plan: AddressPlan<Row> =
                form.path && typed === form.address
                  ? { kind: "connect", address: typed + form.path }
                  : planAddress(typed, "typed", rows);
              await openPlan(plan, fill);
              if (plan.kind !== "add") setAdding(false);
              setForm((previous) => ({ ...previous, path: undefined }));
            } catch (error) {
              if (addressFieldError(error)) throw error;
              setFailure({ message: openFailure(error) });
            }
          }}
          onBack={
            list?.active
              ? back
              : rows.length || listFailed
                ? () => {
                    setFailure(undefined);
                    setAdding(false);
                  }
                : undefined
          }
        />
      )}
    </>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Registration />);
