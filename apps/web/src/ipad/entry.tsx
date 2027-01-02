import { Spinner } from "@work-system/ui/components/ui/spinner";
import { TooltipProvider } from "@work-system/ui/components/ui/tooltip";
import { DeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import { AuthScreen } from "@work-system/ui/screens/account/auth-layout";
import { WorkspaceChooserScreen } from "@work-system/ui/screens/account/workspace-chooser-screen";
import {
  type ReactNode,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DesktopAddWorkspace } from "../features/account/add-workspace";
import { UpdateServerAddressDialog } from "../features/account/update-server-address-dialog";
import { RemoveRegistrationDialog } from "../remove-registration-dialog";
import { readStorage, removeStorage, writeStorage } from "../storage";
import { sameRegistration } from "../unread";
import {
  type AddressSource,
  rememberRegistration,
  resolveTabletAddress,
  visitWorkspace,
} from "./address";
import { listenForWorkspaceAddresses } from "./address-events";
import { padAction } from "./native";
import { type EntryPhase, TabletRecovery } from "./recovery-context";
import { useRecoveryLayout } from "./recovery-layout";
import {
  installWorkspaceBridge,
  type Registrations,
  type Saved,
} from "./registrations";
import { installTabletServices } from "./services";
import { WorkspaceSaveBlocked } from "./workspace-save-blocked";
import "./entry.css";
import "./shell.css";
import "./chat.css";

const deviceFileLabels = { reveal: "Show in Files", preview: "Quick Look" };
type DialogTarget = { action: "remove" | "update-address"; row: Saved };
type Overlay =
  | "manage"
  | {
      address: string;
      fromChooser: boolean;
      path?: string;
      failed?: boolean;
      version?: number;
    };
const endedKey = (id: string) => `work-system:ipad:ended:${id}`;

function OpeningWorkspace() {
  return (
    <AuthScreen>
      <div
        data-ipad-opening=""
        role="status"
        className="flex items-center gap-2 text-muted-foreground"
      >
        <Spinner aria-hidden />
        Opening workspace…
      </div>
    </AuthScreen>
  );
}

export default function TabletEntry({ children }: { children: ReactNode }) {
  const bridge = useRef<ReturnType<typeof installWorkspaceBridge> | null>(null);
  const addressVersion = useRef(0);
  const processingAddress = useRef(false);
  const [current, setCurrent] = useState<Registrations>();
  const [listFailed, setListFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [phase, report] = useState<EntryPhase>("opening");
  const [overlay, show] = useState<Overlay>();
  const [opening, setOpening] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [dialog, setDialog] = useState<DialogTarget>();
  const [updated, setUpdated] = useState<string>();

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.platform = "ipad";
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    let revision = 0;
    function apply(dark: boolean) {
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
    }
    async function refresh() {
      const request = ++revision;
      const style = await padAction<unknown>("appearance").catch(() => null);
      if (request !== revision) return;
      apply(style === "dark" || (style !== "light" && scheme.matches));
    }
    apply(scheme.matches);
    void refresh();
    scheme.addEventListener("change", refresh);
    window.addEventListener("work-system:ipad-appearance", refresh);
    window.addEventListener("work-system:ipad-resumed", refresh);
    return () => {
      revision++;
      scheme.removeEventListener("change", refresh);
      window.removeEventListener("work-system:ipad-appearance", refresh);
      window.removeEventListener("work-system:ipad-resumed", refresh);
    };
  }, []);

  useEffect(() => {
    // Navigation can finish before this entry mounts. Prefer a painted frame,
    // but WebKit can suspend the frame clock beneath the native opening view.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(ready);
    });
    const fallback = window.setTimeout(ready, 500);
    let pending: MutationObserver | undefined;
    function cancel() {
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
      pending?.disconnect();
    }
    function ready() {
      cancel();
      // Only hand the opening cover to a mounted surface. A portal or
      // an empty root alone cannot render the account or the workspace.
      const entry = document.querySelector(
        "#root > .ipad-access, #root > .ipad-workspace:not([hidden])",
      );
      if (
        !entry?.firstElementChild ||
        entry.querySelector("[data-ipad-opening]")
      ) {
        pending ??= new MutationObserver(ready);
        pending.observe(document.body, {
          childList: true,
          subtree: true,
          attributeFilter: ["hidden"],
        });
        return;
      }
      void padAction("entryReady").catch(() => {});
    }
    return cancel;
  }, []);

  useEffect(() => {
    installTabletServices();
    const connection = installWorkspaceBridge({
      manage: () => show("manage"),
      add: (address, path) => {
        setDialog(undefined);
        show({
          address,
          path,
          fromChooser: false,
          version: ++addressVersion.current,
        });
      },
      changed(snapshot) {
        rememberRegistration(snapshot);
        setListFailed(false);
        setCurrent(snapshot);
      },
    });
    bridge.current = connection;
    void connection.refresh().catch(() => {
      if (bridge.current === connection) setListFailed(true);
    });
    return () => {
      bridge.current = null;
      connection.stop();
    };
  }, []);

  // me.get completes an enrollment. Sign-out and expired sessions also change
  // the saved row, independently of unread polling in the mounted shell.
  useEffect(() => {
    if (phase === "ready" || phase === "account") {
      void bridge.current?.refresh().catch(() => setListFailed(true));
    }
  }, [phase]);

  const rows = current?.registrations ?? [];
  const selected = rows.find((row) => row.id === current?.active);
  const active = phase === "ready" ? selected : undefined;
  const add = typeof overlay === "object" ? overlay : undefined;
  const canChoose = rows.length > 0 || listFailed;
  function entryScreen() {
    if (add) return "add";
    if (!current && !listFailed) return "opening";
    if (overlay === "manage" || !current?.origin)
      return canChoose ? "choose" : "add";
    // New addresses have no saved identity until the first successful me.get.
    if (phase === "failed") return selected || listFailed ? "choose" : "add";
    return phase === "opening" ? "opening" : "workspace";
  }
  const screen = entryScreen();
  const hidden = screen !== "workspace";
  const failedId = failed ?? (phase === "failed" ? selected?.id : undefined);
  const layout = useRecoveryLayout(
    screen,
    dialog?.action,
    rows.findIndex((row) => row.id === updated),
  );

  useEffect(() => {
    if (selected && (phase === "ready" || phase === "account")) {
      removeStorage(endedKey(selected.id), "session");
    }
  }, [phase, selected?.id]);

  async function reloadList() {
    if (!bridge.current || retrying) return;
    setRetrying(true);
    try {
      await bridge.current.refresh();
    } catch {
      setListFailed(true);
    } finally {
      setRetrying(false);
    }
  }

  function back() {
    setUpdated(undefined);
    show(undefined);
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(
          '.ipad-workspace [aria-label="Workspace menu"]',
        )
        ?.focus({ preventScroll: true });
    });
  }

  async function select(row: Saved) {
    if (opening || !window.workSystemWorkspaces) return;
    if (row.id === active?.id) {
      back();
      return;
    }
    setOpening(row.id);
    try {
      await window.workSystemWorkspaces.select(row);
    } catch (error) {
      setOpening(undefined);
      if (error instanceof WorkspaceSaveBlocked) {
        if (active && hidden) back();
        return;
      }
      show("manage");
      setFailed(row.id);
    }
  }

  async function openAddress(value: string, source: AddressSource) {
    const connection = bridge.current;
    if (!connection || processingAddress.current || opening) return false;
    processingAddress.current = true;
    try {
      // The host can pin a server identity after the initial sign-in snapshot.
      const snapshot =
        source === "link" || !current ? await connection.refresh() : current;
      const plan = await resolveTabletAddress(
        value,
        source,
        snapshot,
        connection.prove,
      );
      if (plan.kind === "add") {
        await connection.presentAdd(plan.server, plan.path);
        return false;
      }
      const selecting = plan.kind === "select";
      const origin = selecting ? plan.registration.origin : plan.server;
      const trustedLAN = origin.startsWith("http:");
      if (trustedLAN || (!selecting && plan.confirm)) {
        const confirmed = await padAction<boolean>("confirmAddress", {
          origin,
          unencrypted: trustedLAN,
        });
        if (confirmed !== true) return false;
      }
      if (connection !== bridge.current) return false;
      if (selecting) setOpening(plan.registration.id);
      try {
        const next = await connection.choose(
          selecting
            ? { id: plan.registration.id }
            : { address: origin, trustedLAN },
          selecting ? plan.registration : undefined,
        );
        if (
          next.origin !== origin ||
          (selecting && next.active !== plan.registration.id)
        ) {
          // An unexpected native selection cannot inherit this destination.
          visitWorkspace("/");
          return true;
        }
        visitWorkspace(plan.path);
        return true;
      } catch (error) {
        setOpening(undefined);
        if (error instanceof WorkspaceSaveBlocked || source === "typed")
          throw error;
        if (selecting) {
          setFailed(plan.registration.id);
          show("manage");
        } else {
          // Keep account-link tokens out of the address field and diagnostics.
          show({
            address: origin,
            fromChooser: false,
            failed: true,
            version: ++addressVersion.current,
          });
        }
        return false;
      }
    } catch (error) {
      if (!(error instanceof WorkspaceSaveBlocked)) throw error;
      if (active && hidden) back();
      return false;
    } finally {
      processingAddress.current = false;
    }
  }

  const received = useEffectEvent((value: string) =>
    openAddress(value, "link"),
  );
  const registered = current !== undefined;
  useEffect(() => {
    if (!registered) return;
    return listenForWorkspaceAddresses((value) => received(value));
  }, [registered]);

  async function connect(value: string) {
    // A suggested destination belongs only to the untouched address. Pasting a
    // different location or editing the server always starts a fresh plan.
    const input = add?.path && value === add.address ? value + add.path : value;
    await openAddress(input, "typed");
  }

  function action(key: string, kind: "switch" | DialogTarget["action"]) {
    const row = rows.find((r) => r.id === key);
    if (!row || opening || retrying) return;
    setUpdated(undefined);
    if (kind === "switch") void select(row);
    else setDialog({ action: kind, row });
  }

  const target = dialog?.row;
  return (
    <TabletRecovery.Provider
      value={{
        report,
        hidden,
        chooseServer: () => show("manage"),
        email: selected?.memberEmail,
        resuming:
          !!selected &&
          (selected.signedIn ||
            !!readStorage(endedKey(selected.id), "session")),
        onRegistrationAction(identity, kind) {
          const row = rows.find((r) => sameRegistration(r, identity));
          if (row) action(row.id, kind);
          else show("manage");
        },
      }}
    >
      {current?.origin && (
        <div hidden={hidden} inert={hidden} className="ipad-workspace">
          <DeviceFileLabels value={deviceFileLabels}>
            <Suspense fallback={<OpeningWorkspace />}>{children}</Suspense>
          </DeviceFileLabels>
        </div>
      )}
      {hidden && (
        <div className="ipad-access" ref={layout} key={screen}>
          {screen === "opening" && <OpeningWorkspace />}
          {screen === "add" && (
            <DesktopAddWorkspace
              key={add?.version}
              onAddressEdit={() => {
                if (add?.path) show({ ...add, path: undefined });
              }}
              initialAddress={
                add?.address ?? (phase === "failed" ? current?.origin : "")
              }
              initialError={
                add?.failed || (!add && phase === "failed")
                  ? "unreachable"
                  : undefined
              }
              onBack={
                canChoose
                  ? () =>
                      active && !add?.fromChooser ? back() : show("manage")
                  : undefined
              }
              connect={connect}
            />
          )}
          {screen === "choose" && (
            <TooltipProvider>
              <WorkspaceChooserScreen
                rows={
                  listFailed
                    ? []
                    : rows.map((row) => ({
                        key: row.id,
                        workspaceName: row.workspaceName,
                        email: row.memberEmail,
                        serverAddress: row.origin,
                        signedIn: row.signedIn,
                        current: row.id === active?.id,
                        opening: row.id === opening,
                        failure:
                          row.id === failedId
                            ? "Couldn't reach this server."
                            : undefined,
                        retryable: true,
                      }))
                }
                listFailed={listFailed}
                onRetryList={reloadList}
                retrying={retrying ? "list" : undefined}
                busy={!!opening}
                onSelect={(key) => action(key, "switch")}
                onUpdateAddress={(key) => action(key, "update-address")}
                onRemove={(key) => action(key, "remove")}
                onAdd={() => show({ address: "", fromChooser: true })}
                onBack={active ? back : undefined}
              />
            </TooltipProvider>
          )}
        </div>
      )}
      {target && dialog.action === "remove" && (
        <div data-ipad-registration-removal="">
          <RemoveRegistrationDialog
            registration={target}
            close={() => setDialog(undefined)}
            showEditor={() => {
              setDialog(undefined);
              if (active && hidden) back();
            }}
          />
        </div>
      )}
      {target && dialog.action === "update-address" && (
        <UpdateServerAddressDialog
          open
          target={target}
          onOpenChange={(open) => {
            if (!open) setDialog(undefined);
          }}
          onVerify={async (address) => {
            const update = window.workSystemWorkspaces?.updateAddress;
            if (!update) throw Error("Couldn't verify this workspace.");
            const result = await update(target, address);
            if (result.ok && !result.sessionValid && target.signedIn) {
              writeStorage(endedKey(target.id), "1", "session");
            }
            return result;
          }}
          onSuccess={() => {
            setFailed((key) => (key === target.id ? undefined : key));
            if (screen === "choose") setUpdated(target.id);
          }}
          onAddWorkspace={(address) =>
            show({ address, fromChooser: screen === "choose" })
          }
        />
      )}
    </TabletRecovery.Provider>
  );
}
