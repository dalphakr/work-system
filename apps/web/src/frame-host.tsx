import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import {
  OverlayFooter,
  OverlayHeader,
  OverlayHeaderAction,
} from "./frame-header";
import { FrameToast } from "./frame-toast";

type FrameHost = {
  element: HTMLDivElement;
  content: ReactNode;
  documentRevision: number;
};

export const FrameDocumentRevision = createContext(0);

// React keeps the screen and its undo stack at the same portal. The shell moves
// the connected DOM host so a plugin's iframe keeps its browsing context too.
function moveHost(parent: HTMLElement, frame: FrameHost) {
  const host = frame.element;
  if (host.parentElement === parent) return;
  if (
    host.isConnected &&
    parent.isConnected &&
    typeof parent.moveBefore === "function"
  ) {
    parent.moveBefore(host, null);
    return;
  }
  // An ordinary move destroys descendant browsing contexts.
  if (host.parentElement) frame.documentRevision += 1;
  parent.appendChild(host);
}

export function frameHosts() {
  const hosts = new Map<string, FrameHost>();
  const listeners = new Set<() => void>();
  let snapshot: [string, FrameHost][] = [];
  let parking: HTMLDivElement | null = null;
  function publish() {
    snapshot = Array.from(hosts.entries()).filter(
      ([, host]) => host.content !== null,
    );
    for (const listener of listeners) listener();
  }
  return {
    parkAt: (element: HTMLDivElement | null) => {
      parking = element;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    place(id: string, parent: HTMLElement, content: ReactNode) {
      const host = hosts.get(id) ?? {
        element: document.createElement("div"),
        content: null,
        documentRevision: 0,
      };
      host.element.className = "contents";
      moveHost(parent, host);
      host.content = content;
      hosts.set(id, host);
      publish();
    },
    release(id: string, parent: HTMLElement) {
      const host = hosts.get(id);
      if (!host || host.element.parentElement !== parent) return;
      if (parking) moveHost(parking, host);
      host.content = null;
      // A frame moved between two shell areas is claimed again in this commit.
      queueMicrotask(() => {
        if (host.content !== null) return;
        host.element.remove();
        hosts.delete(id);
        publish();
      });
    },
  };
}

export const FrameHosts = createContext<ReturnType<typeof frameHosts> | null>(
  null,
);

export function FrameSlot({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  const hosts = useContext(FrameHosts);
  const header = useContext(OverlayHeader);
  const action = useContext(OverlayHeaderAction);
  const footer = useContext(OverlayFooter);
  const toast = useContext(FrameToast);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const parent = slot.current;
    if (!hosts || !parent) return;
    return () => hosts.release(id, parent);
  }, [hosts, id]);
  useLayoutEffect(() => {
    if (!hosts || !slot.current) return;
    hosts.place(
      id,
      slot.current,
      <OverlayHeader.Provider value={header}>
        <OverlayHeaderAction.Provider value={action}>
          <OverlayFooter.Provider value={footer}>
            <FrameToast.Provider value={toast}>{children}</FrameToast.Provider>
          </OverlayFooter.Provider>
        </OverlayHeaderAction.Provider>
      </OverlayHeader.Provider>,
    );
  }, [hosts, id, children, header, action, footer, toast]);
  return <div ref={slot} className="contents" />;
}

export function MountedFrames({
  hosts,
}: {
  hosts: ReturnType<typeof frameHosts>;
}) {
  const frames = useSyncExternalStore(
    hosts.subscribe,
    hosts.snapshot,
    hosts.snapshot,
  );
  return (
    <>
      <div hidden inert ref={hosts.parkAt} />
      {frames.map(([id, host]) =>
        createPortal(
          <FrameDocumentRevision.Provider value={host.documentRevision}>
            {host.content}
          </FrameDocumentRevision.Provider>,
          host.element,
          id,
        ),
      )}
    </>
  );
}
