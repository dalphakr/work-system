import { Popover } from "@base-ui/react/popover";
import {
  Command,
  CommandEmpty,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import type { NewMessagePerson } from "@work-system/ui/patterns/dm/new-message-dialog";
import { fileNameOf } from "@work-system/ui/patterns/files/file-format";
import {
  FilePickerMenu,
  type FilePickerMenuProps,
} from "@work-system/ui/patterns/files/file-picker";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppMenu, type AppMenuProps } from "./app-menu";

/** CSS pixels in the plugin viewport, as reported by the focused screen. */
export type PluginInputRect = Pick<
  DOMRectReadOnly,
  "x" | "y" | "width" | "height"
>;

export function pluginViewportRect(
  iframe: HTMLIFrameElement,
  rect: PluginInputRect,
) {
  const bounds = iframe.getBoundingClientRect();
  const scaleX = iframe.offsetWidth ? bounds.width / iframe.offsetWidth : 1;
  const scaleY = iframe.offsetHeight ? bounds.height / iframe.offsetHeight : 1;
  return new DOMRect(
    bounds.left + (iframe.clientLeft + rect.x) * scaleX,
    bounds.top + (iframe.clientTop + rect.y) * scaleY,
    rect.width * scaleX,
    rect.height * scaleY,
  );
}

type MemberMenu = {
  kind: "member";
  state: "ready" | "loading";
  members: readonly NewMessagePerson[];
  onSelect: (member: NewMessagePerson) => void;
};

/** The host supplies only the results in this frame's read scope (PB-07). */
export type PluginPickerMenu =
  | MemberMenu
  | ({ kind: "file" } & Pick<
      FilePickerMenuProps,
      "files" | "state" | "onSelect"
    >)
  | ({ kind: "app"; query: string } & Pick<
      AppMenuProps,
      "content" | "onSelectApp" | "onSelectItem" | "onEnterApp" | "onBack"
    >);

type PickerKey = Pick<KeyboardEvent, "key"> &
  Partial<
    Pick<
      KeyboardEvent,
      "isComposing" | "keyCode" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey"
    >
  >;

export type PluginPickerHandle = {
  /** Host input observer only. Keep the receipt in the host, never in a plugin message. */
  observeHostKey: (
    requestId: string,
    event: KeyboardEvent,
  ) => symbol | undefined;
  /** The bridge supplies the private receipt for the corresponding input, if observed. */
  handleKey: (requestId: string, event: PickerKey, receipt?: symbol) => boolean;
};

export type PluginPickerSession = Readonly<{
  /** Unique for each picker.open. */
  requestId: string;
  iframe: HTMLIFrameElement;
  frameKey: string;
  documentKey: string;
  /** Identity of the trigger range, stable as the query grows. Null after leaving it. */
  inputRangeKey: string | null;
  kind: PluginPickerMenu["kind"];
}>;

export type PluginPickerTarget =
  | { kind: "member"; id: string }
  | { kind: "file"; project?: string; path: string }
  | { kind: "app"; name: string }
  | { kind: "app-item"; app: string; id: string };

export type PluginPickerHost = {
  /** Consult the current focused frame, document, trigger range and request, including before a React update. */
  isFocusedSession?: (session: PluginPickerSession) => boolean;
  /** Synchronous PB-07 check for this exact target immediately before returning the result. */
  canReadItem?: (
    session: PluginPickerSession,
    target: PluginPickerTarget,
  ) => boolean;
  /** A host with its own native input observer can attest to this exact event. Defaults to browser-trusted events. */
  witnessedInput?: (
    session: PluginPickerSession,
    event: KeyboardEvent | MouseEvent,
  ) => boolean;
};

export type PluginPickerProps = {
  ref?: Ref<PluginPickerHandle>;
  session: PluginPickerSession;
  host?: PluginPickerHost;
  rect: PluginInputRect;
  menu: PluginPickerMenu;
  /** End the request without a selection and discard its query and results. */
  onDismiss: (
    session: PluginPickerSession,
    reason: "cancel" | "empty" | "invalidated",
  ) => void;
};

type PickerRow = {
  id: string;
  name: string;
  target: PluginPickerTarget;
  select: () => void;
};

function pickerRows(menu: PluginPickerMenu): PickerRow[] {
  if (menu.kind === "member") {
    return menu.state === "ready"
      ? menu.members.map((member) => ({
          id: member.id,
          name: member.name,
          target: { kind: "member", id: member.id },
          select: () => menu.onSelect(member),
        }))
      : [];
  }
  if (menu.kind === "file") {
    return menu.state === "ready"
      ? menu.files.map((file) => ({
          id: `${file.project ?? ""}:${file.path}`,
          name: fileNameOf(file.path),
          target: { kind: "file", project: file.project, path: file.path },
          select: () => menu.onSelect?.(file),
        }))
      : [];
  }
  if (menu.content.state !== "ready") return [];
  if (menu.content.kind === "items") {
    const app = menu.content.app.name;
    return menu.content.items.map((item) => ({
      id: item.id,
      name: item.title,
      target: { kind: "app-item", app, id: item.id },
      select: () => menu.onSelectItem?.(item),
    }));
  }
  return menu.content.apps.map((app) => ({
    id: app.name,
    name: app.displayName,
    target: { kind: "app", name: app.name },
    select: () => menu.onSelectApp?.(app),
  }));
}

const menuSize = "w-full max-h-(--available-height)";

function sameSession(
  opened: PluginPickerSession,
  current: PluginPickerSession,
) {
  return (
    opened.requestId === current.requestId &&
    opened.iframe === current.iframe &&
    opened.frameKey === current.frameKey &&
    opened.documentKey === current.documentKey &&
    opened.kind === current.kind &&
    opened.inputRangeKey !== null &&
    opened.inputRangeKey === current.inputRangeKey
  );
}

function hasFrameFocus(iframe: HTMLIFrameElement) {
  return (
    iframe.isConnected &&
    iframe.ownerDocument.activeElement === iframe &&
    iframe.ownerDocument.hasFocus()
  );
}

function pickerKeyAllowed(event: PickerKey) {
  return (
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

// One native keydown can belong to only one request, even if delivered twice.
const observedKeys = new WeakSet<KeyboardEvent>();

/** Host-side one-shot evidence for one open picker. Receipts never cross into the iframe. */
export function createPluginPickerConfirmation() {
  let pending: { receipt: symbol; key: string; target: string } | undefined;
  return {
    clear() {
      pending = undefined;
    },
    observe(event: KeyboardEvent, target: string | undefined) {
      if (observedKeys.has(event) || event.type !== "keydown") return;
      observedKeys.add(event);
      pending = undefined;
      if (
        !target ||
        !pickerKeyAllowed(event) ||
        (event.key !== "Enter" && event.key !== "Tab")
      )
        return;
      const receipt = Symbol();
      pending = { receipt, key: event.key, target };
      return receipt;
    },
    consume(
      receipt: symbol | undefined,
      event: PickerKey,
      target: string | undefined,
    ) {
      if (!pending || pending.receipt !== receipt) return false;
      const observation = pending;
      pending = undefined;
      return (
        pickerKeyAllowed(event) &&
        observation.key === event.key &&
        observation.target === target
      );
    },
  };
}

function PickerAnnouncement({ text }: { text: string }) {
  const [announcement, setAnnouncement] = useState("");
  // Mount an empty live region before announcing the first option.
  useEffect(() => setAnnouncement(text), [text]);
  return (
    <span
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    >
      {announcement}
    </span>
  );
}

/** Inputless member rows of I-08, using the same people as the DM chooser. */
function MemberMenuBody({
  menu,
  highlighted,
  onHighlight,
}: {
  menu: MemberMenu;
  highlighted?: string;
  onHighlight: (id: string) => void;
}) {
  return (
    <Command
      shouldFilter={false}
      value={highlighted ?? ""}
      onValueChange={onHighlight}
      label="Mention someone"
      className="h-auto w-full max-h-(--available-height) shadow-md ring-1 ring-border"
    >
      <CommandList>
        {menu.state === "loading" ? (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        ) : (
          <>
            <CommandEmpty className="px-2 py-1.5 text-left text-sm text-muted-foreground">
              No people found
            </CommandEmpty>
            {menu.members.map((person) => (
              <CommandItem key={person.id} value={person.id}>
                <PersonAvatar person={person} size="sm" />
                <span className="shrink-0">{person.name}</span>
                <span className="min-w-0 truncate text-muted-foreground">
                  {person.email}
                </span>
              </CommandItem>
            ))}
          </>
        )}
      </CommandList>
    </Command>
  );
}

/** Key by the picker request, so a new request can replace an open one. */
export function PluginPicker({
  ref,
  session,
  host,
  rect,
  menu,
  onDismiss,
}: PluginPickerProps) {
  const { iframe } = session;
  const [opener] = useState(() => ({ ...session }));
  const [confirmation] = useState(createPluginPickerConfirmation);
  const liveHandle = useRef<PluginPickerHandle | null>(null);
  const settled = useRef(false);
  const [closed, setClosed] = useState(false);
  const [index, setIndex] = useState(0);
  const sameFrame = sameSession(opener, session) && menu.kind === opener.kind;
  const rows = pickerRows(menu);
  const active = Math.min(index, Math.max(0, rows.length - 1));
  const row = rows[active];
  const targetKey = row && JSON.stringify(row.target);

  const complete = useCallback((action: () => void) => {
    if (settled.current) return;
    settled.current = true;
    setClosed(true);
    action();
  }, []);
  const dismiss = useCallback(
    () => complete(() => onDismiss(opener, "invalidated")),
    [complete, onDismiss, opener],
  );
  const onRetire = useRef(onDismiss);
  useLayoutEffect(() => {
    if (sameFrame) onRetire.current = onDismiss;
  }, [onDismiss, sameFrame]);
  useLayoutEffect(
    () => () => {
      confirmation.clear();
      // Strict Mode can reconnect the same instance before this microtask.
      queueMicrotask(() => {
        if (liveHandle.current || settled.current) return;
        settled.current = true;
        onRetire.current(opener, "invalidated");
      });
    },
    [confirmation, opener],
  );

  function currentRequest(id: string) {
    return (
      !settled.current &&
      sameFrame &&
      id === opener.requestId &&
      hasFrameFocus(iframe)
    );
  }

  function witnessed(event: KeyboardEvent | MouseEvent) {
    try {
      return host?.witnessedInput
        ? host.witnessedInput(opener, event) === true
        : event.isTrusted &&
            (event.type === "click" || event.view === iframe.contentWindow);
    } catch {
      return false;
    }
  }

  function pick(choice: PickerRow) {
    if (settled.current) return;
    let allowed = false;
    try {
      allowed =
        currentRequest(opener.requestId) &&
        host?.canReadItem?.(opener, choice.target) === true &&
        host.isFocusedSession?.(opener) === true &&
        hasFrameFocus(iframe);
    } catch {
      // The host could not establish current access.
    }
    if (allowed) complete(choice.select);
    else dismiss();
  }

  function highlight(id: string) {
    const next = rows.findIndex((candidate) => candidate.id === id);
    if (next >= 0 && next !== active) {
      confirmation.clear();
      setIndex(next);
    }
  }

  const { x, y, width, height } = rect;
  const anchor = useMemo(
    () => ({
      contextElement: iframe,
      getBoundingClientRect: () =>
        pluginViewportRect(iframe, {
          x,
          y,
          width: Math.max(1, width),
          height: Math.max(1, height),
        }),
    }),
    [iframe, x, y, width, height],
  );

  useLayoutEffect(() => {
    if (closed) return;
    const doc = iframe.ownerDocument;
    if (!sameFrame || !hasFrameFocus(iframe)) {
      dismiss();
      return;
    }
    const checkFocus = () => {
      if (doc.activeElement !== iframe || !doc.hasFocus()) dismiss();
    };
    iframe.addEventListener("blur", dismiss);
    iframe.addEventListener("load", dismiss);
    doc.addEventListener("focusin", checkFocus);
    doc.defaultView?.addEventListener("blur", checkFocus);
    return () => {
      iframe.removeEventListener("blur", dismiss);
      iframe.removeEventListener("load", dismiss);
      doc.removeEventListener("focusin", checkFocus);
      doc.defaultView?.removeEventListener("blur", checkFocus);
    };
  }, [closed, iframe, sameFrame, dismiss]);

  // A previously highlighted option cannot receive a delayed confirmation.
  useLayoutEffect(() => {
    if (targetKey !== undefined) return confirmation.clear;
  }, [confirmation, targetKey]);

  const handle: PluginPickerHandle = {
    observeHostKey(id, event) {
      if (!currentRequest(id) || !witnessed(event)) return;
      return confirmation.observe(event, targetKey);
    },
    handleKey(id, event, receipt) {
      if (!currentRequest(id)) return false;
      if (!pickerKeyAllowed(event)) {
        confirmation.clear();
        return false;
      }
      if (event.key !== "Enter" && event.key !== "Tab") confirmation.clear();
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp": {
          if (!row) return false;
          const step = event.key === "ArrowUp" ? -1 : 1;
          setIndex(
            (current) =>
              (Math.min(current, rows.length - 1) + step + rows.length) %
              rows.length,
          );
          return true;
        }
        case "Enter":
        case "Tab":
          if (!row) {
            complete(() => onDismiss(opener, "empty"));
            return false;
          }
          if (!confirmation.consume(receipt, event, targetKey)) return false;
          pick(row);
          return true;
        case "Escape":
          complete(() => onDismiss(opener, "cancel"));
          return true;
        case "ArrowRight": {
          if (menu.kind !== "app" || menu.content.kind !== "apps") return false;
          if (menu.content.state !== "ready") return false;
          const app = menu.content.apps[active];
          if (!app?.searchable) return false;
          setIndex(0);
          menu.onEnterApp?.(app);
          return true;
        }
        case "ArrowLeft":
        case "Backspace":
          if (
            menu.kind !== "app" ||
            menu.content.kind !== "items" ||
            (event.key === "Backspace" && menu.query !== "")
          )
            return false;
          setIndex(0);
          menu.onBack?.();
          return true;
        default:
          return false;
      }
    },
  };
  useLayoutEffect(() => {
    liveHandle.current = handle;
    return () => {
      liveHandle.current = null;
    };
  });
  useImperativeHandle(
    ref,
    () => ({
      observeHostKey: (id, event) =>
        liveHandle.current?.observeHostKey(id, event),
      handleKey: (id, event, receipt) =>
        liveHandle.current?.handleKey(id, event, receipt) ?? false,
    }),
    [],
  );

  if (!sameFrame || closed) return null;
  return (
    <Popover.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <Popover.Portal container={iframe.ownerDocument.body}>
        <Popover.Positioner
          anchor={anchor}
          collisionBoundary={iframe}
          collisionAvoidance={{
            side: "flip",
            align: "shift",
            fallbackAxisSide: "none",
          }}
          side="bottom"
          align="start"
          positionMethod="fixed"
          sideOffset={4}
          data-slot="plugin-picker"
          className="z-50 data-[anchor-hidden]:invisible"
        >
          <Popover.Popup
            initialFocus={false}
            finalFocus={false}
            className="w-80 max-w-(--available-width) outline-none"
            onPointerDownCapture={(event) => {
              if (event.button === 0) event.preventDefault();
            }}
            onClick={(event) => {
              const target = event.target;
              if (
                !(target instanceof Element) ||
                target.closest("button") ||
                !witnessed(event.nativeEvent)
              )
                return;
              const option = target.closest('[role="option"]');
              if (!option || !event.currentTarget.contains(option)) return;
              const options = Array.from(
                event.currentTarget.querySelectorAll('[role="option"]'),
              );
              const choice = rows[options.indexOf(option)];
              if (
                choice &&
                choice.id.trim() === option.getAttribute("data-value")
              )
                pick(choice);
            }}
          >
            <PickerAnnouncement
              text={row ? `${row.name}, ${active + 1} of ${rows.length}` : ""}
            />
            {menu.kind === "member" && (
              <MemberMenuBody
                menu={menu}
                highlighted={row?.id}
                onHighlight={highlight}
              />
            )}
            {menu.kind === "file" && (
              <FilePickerMenu
                {...menu}
                className={menuSize}
                highlighted={menu.files[active]}
                onSelect={undefined}
                onHighlightedChange={(file) =>
                  setIndex(menu.files.indexOf(file))
                }
              />
            )}
            {menu.kind === "app" && (
              <AppMenu
                {...menu}
                className={menuSize}
                highlighted={row?.id}
                onHighlightedChange={highlight}
                onSelectApp={undefined}
                onSelectItem={undefined}
                onEnterApp={(app) => {
                  setIndex(0);
                  menu.onEnterApp?.(app);
                }}
                onBack={() => {
                  setIndex(0);
                  menu.onBack?.();
                }}
              />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
