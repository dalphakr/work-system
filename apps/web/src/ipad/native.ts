import { createUuid } from "../uuid.ts";
import { isIPad } from "./platform.ts";

type Bridge = { postMessage(input: object): Promise<unknown> };

export function padAction<T>(action: string, input: object = {}): Promise<T> {
  const { webkit } = window as Window & {
    webkit?: { messageHandlers?: { tablet?: Bridge } };
  };
  const native = webkit?.messageHandlers?.tablet;
  if (!isIPad() || !native)
    return Promise.reject(new Error("The iPad app is not connected."));
  return native.postMessage({ ...input, action }) as Promise<T>;
}

type EventSocket = Pick<
  WebSocket,
  "onopen" | "onmessage" | "onclose" | "close"
>;
type Frame = {
  id: string;
  type: "open" | "message" | "close";
  text: string;
  code: number;
};

export function workspaceSocket(url: URL): EventSocket {
  if (!isIPad()) return new WebSocket(url);
  const id = createUuid();
  let active = true;
  const socket: EventSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    close() {
      if (!active) return;
      cleanup();
      void padAction("unsubscribe", { id }).catch(() => {});
    },
  };
  function cleanup() {
    active = false;
    window.removeEventListener("work-system:ipad-event", receive);
    window.removeEventListener("work-system:ipad-resumed", resumed);
  }
  function closed(code: number) {
    if (!active) return;
    cleanup();
    socket.onclose?.call(
      socket as WebSocket,
      new CloseEvent("close", { code }),
    );
  }
  function receive(e: Event) {
    const item = (e as CustomEvent<Frame>).detail;
    if (!active || !item || item.id !== id) return;
    if (item.type === "open")
      socket.onopen?.call(socket as WebSocket, new Event("open"));
    if (item.type === "message")
      socket.onmessage?.call(
        socket as WebSocket,
        new MessageEvent("message", { data: item.text }),
      );
    if (item.type === "close") closed(item.code);
  }
  function resumed() {
    // Native sockets stop in the background. WebKit may be suspended before
    // receiving their close events. Reuse the normal event-cursor reconnect.
    if (!active) return;
    void padAction("unsubscribe", { id }).catch(() => {});
    closed(1001);
  }
  window.addEventListener("work-system:ipad-resumed", resumed);
  window.addEventListener("work-system:ipad-event", receive);
  void padAction("subscribe", {
    id,
    path: url.pathname,
    after: Number(url.searchParams.get("after")),
    latest: url.searchParams.get("from") === "latest",
  }).catch(() => closed(1006));
  return socket;
}

export async function exportBlob(
  file: Blob,
  name: string,
  mode: "export" | "preview" | "print" = "export",
) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read the file."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
  return padAction<boolean>(mode, { base64: data, name });
}
