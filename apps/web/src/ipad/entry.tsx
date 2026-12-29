import { Spinner } from "@work-system/ui/components/ui/spinner";
import { TooltipProvider } from "@work-system/ui/components/ui/tooltip";
import { DeviceFileLabels } from "@work-system/ui/patterns/files/device-labels";
import { AuthScreen } from "@work-system/ui/screens/account/auth-layout";
import { WorkspaceChooserScreen } from "@work-system/ui/screens/account/workspace-chooser-screen";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { DesktopAddWorkspace } from "../features/account/add-workspace";
import { UpdateServerAddressDialog } from "../features/account/update-server-address-dialog";
import { RemoveRegistrationDialog } from "../remove-registration-dialog";
import { readStorage, removeStorage, writeStorage } from "../storage";
import { sameRegistration } from "../unread";
import { padAction } from "./native";
import { type EntryPhase, TabletRecovery } from "./recovery-context";
import { useRecoveryLayout } from "./recovery-layout";
import {
  installWorkspaceBridge,
  parseWorkspace,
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
type Overlay = "manage" | { address: string; fromChooser: boolean };
const endedKey = (id: string) => `work-system:ipad:ended:${id}`;

export default function TabletEntry({ children }: { children: ReactNode }) {
  const bridge = useRef<ReturnType<typeof installWorkspaceBridge> | null>(null);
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
    const apply = () => root.classList.toggle("dark", scheme.matches);
    function changed() {
      void padAction("appearance", {
        dark: root.classList.contains("dark"),
      }).catch(() => {});
    }
    apply();
    scheme.addEventListener("change", apply);
    const observer = new MutationObserver(changed);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    changed();
    return () => {
      scheme.removeEventListener("change", apply);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    installTabletServices();
    const connection = installWorkspaceBridge({
      manage: () => show("manage"),
      add: (address) => show({ address, fromChooser: false }),
      changed(snapshot) {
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

  async function connect(value: string) {
    const connection = bridge.current;
    if (!connection) throw Error("Couldn't reach this server.");
    const url = parseWorkspace(value);
    const trustedLAN = url.protocol === "http:";
    const unknown = !rows.some((row) => row.origin === url.origin);
    if (
      (trustedLAN || (url.pathname !== "/" && unknown)) &&
      !(await padAction<boolean>("confirmAddress", {
        origin: url.origin,
        unencrypted: trustedLAN,
      }))
    )
      return;
    await connection.choose({ address: url.origin, trustedLAN });
    history.replaceState(null, "", url.pathname);
    location.reload();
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
            {children}
          </DeviceFileLabels>
        </div>
      )}
      {hidden && (
        <div className="ipad-access" ref={layout} key={screen}>
          {screen === "opening" && (
            <AuthScreen>
              <div
                role="status"
                className="flex items-center gap-2 text-muted-foreground"
              >
                <Spinner aria-hidden />
                Opening workspace…
              </div>
            </AuthScreen>
          )}
          {screen === "add" && (
            <DesktopAddWorkspace
              initialAddress={
                add?.address ?? (phase === "failed" ? current?.origin : "")
              }
              initialError={
                !add && phase === "failed" ? "unreachable" : undefined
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
