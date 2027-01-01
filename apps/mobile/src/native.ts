type Recipient = { postMessage: (data: string) => void };
type Android = Recipient & {
  onmessage?: (event: MessageEvent<string>) => void;
};
type NativeWindow = Window & {
  WorkSystemMobile?: Android;
  webkit?: { messageHandlers?: { workSystemMobile?: Recipient } };
  workSystemReceive?: (message: string) => void;
};

export type Platform = "ios" | "android";
export type StoredSession = {
  platform: Platform;
  origin: string | null;
  hasCamera?: boolean;
  appVersion?: string;
};

// Android builds its chooser in the web view. UIKit filters its own menu.
// This is a hardware capability, independent of camera permission.
export let hasCamera = true;
export let appVersion: string | undefined;
export async function restoreDevice() {
  const session = await native<StoredSession>("restore");
  hasCamera = session.hasCamera !== false;
  appVersion = session.appVersion;
  return session;
}
export type NativeEvent = {
  event:
    | "resume"
    | "pause"
    | "back"
    | "online"
    | "offline"
    | "push"
    | "pushChanged"
    | "select"
    | "control"
    | "appearance"
    | "mediaProgress"
    | "insets";
  transferred?: number;
  total?: number;
  key?: string;
  token?: string;
  dark?: boolean;
  keyboard?: number;
  fontScale?: number;
  captionScale?: number;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  stream?: string;
  data?: unknown;
};
type Call = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};
const host = window as NativeWindow;
const receiver =
  host.WorkSystemMobile ?? host.webkit?.messageHandlers?.workSystemMobile;
export const appleUI = !!host.webkit?.messageHandlers?.workSystemMobile;
const pending = new Map<string, Call>();
const listeners = new Set<(event: NativeEvent) => void>();
let counter = 0;
const session = randomId();
// Android can report a visible document while a different activity owns the
// display. Retain this independently from any one query or route effect.
let foreground = true;
export function isForeground() {
  return foreground && !document.hidden;
}

export function randomId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // WKWebView may use a custom scheme. Use its CSPRNG for the same v4 shape.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

type PickerSource = "photos" | "camera" | "files";

/** Keep the original input as the owner of the selected FileList and change/cancel events. */
export function pickFiles(input: HTMLInputElement, source: PickerSource) {
  if (input.type !== "file" || input.disabled || !input.isConnected) return;
  input.accept =
    source === "files"
      ? "*/*"
      : source === "camera"
        ? "image/*"
        : input.multiple
          ? "image/*,video/*"
          : "image/*";
  if (source === "camera") input.setAttribute("capture", "environment");
  else input.removeAttribute("capture");
  input.click();
}

if (appleUI && typeof document !== "undefined") {
  // WKOpenPanelParameters doesn't carry the accept list or capture mode. Read only
  // the intent of the input which initiated WebKit's upload panel, once.
  let opener: HTMLInputElement | undefined;
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === "file")
        opener = target;
    },
    true,
  );
  Object.assign(window, {
    workSystemPicker: () => {
      const input = opener;
      opener = undefined;
      if (!input?.isConnected || input.disabled) return null;
      if (input.hasAttribute("capture")) return "camera";
      if (/image\//i.test(input.accept))
        return /video\//i.test(input.accept) ? "photos" : "images";
      return "files";
    },
  });
}

function receive(text: string) {
  if (typeof text !== "string") return;
  let packet: NativeEvent | { id: string; value?: unknown; error?: string };
  try {
    packet = JSON.parse(text);
  } catch {
    return;
  }
  if (!packet || typeof packet !== "object") return;
  if ("event" in packet) {
    if (packet.event === "pause") foreground = false;
    if (packet.event === "resume") foreground = true;
    if (
      packet.event === "appearance" &&
      typeof packet.dark === "boolean" &&
      typeof document !== "undefined"
    ) {
      const root = document.documentElement;
      root.classList.toggle("dark", packet.dark);
      root.style.colorScheme = packet.dark ? "dark" : "light";
    }
    if (
      packet.event === "insets" &&
      typeof packet.keyboard === "number" &&
      typeof document !== "undefined"
    )
      document.documentElement.toggleAttribute(
        "data-keyboard",
        packet.keyboard > 0,
      );
    if (
      packet.event === "insets" &&
      typeof document !== "undefined" &&
      typeof packet.fontScale === "number" &&
      Number.isFinite(packet.fontScale) &&
      packet.fontScale > 0
    ) {
      // Scale rem-based text and spacing together. Native menus and the
      // video caption preference remain under system control.
      const root = document.documentElement;
      const size = `${Math.min(2, packet.fontScale) * 16}px`;
      if (root.style.fontSize !== size) root.style.fontSize = size;
    }
    if (
      packet.event === "insets" &&
      typeof document !== "undefined" &&
      typeof packet.captionScale === "number" &&
      Number.isFinite(packet.captionScale) &&
      packet.captionScale > 0
    )
      document.documentElement.style.setProperty(
        "--caption-scale",
        String(packet.captionScale),
      );
    if (packet.event === "insets" && appleUI) {
      const root = document.documentElement;
      root.dataset.apple = "true";
      if (typeof packet.keyboard === "number")
        root.toggleAttribute("data-accessory", packet.keyboard > 0);
      for (const edge of ["top", "bottom", "left", "right"] as const) {
        const size = Math.max(0, packet[edge] ?? 0);
        root.style.setProperty(`--ios-${edge}`, `${size}px`);
      }
    }
    for (const listener of listeners) listener(packet);
    return;
  }
  const call = pending.get(packet.id);
  if (!call) return;
  if (packet.error) call.reject(new Error(packet.error));
  else call.resolve(packet.value);
}
host.workSystemReceive = receive;
if (host.WorkSystemMobile)
  host.WorkSystemMobile.onmessage = (event) => receive(event.data);

export function observe(listener: (value: NativeEvent) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function native<T>(
  op: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!receiver)
      return reject(new Error("Open the installed Work System app."));
    if (signal?.aborted) return reject(signal.reason);
    const id = `${session}.${++counter}`;
    const cleanup = () => {
      pending.delete(id);
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
    };
    const cancel = () => {
      cleanup();
      reject(signal?.reason ?? new Error("The request timed out. Try again."));
      receiver.postMessage(JSON.stringify({ op: "cancel", id }));
    };
    const timer = setTimeout(
      cancel,
      op === "export" || op === "mediaOpen" ? 300_000 : 90_000,
    );
    pending.set(id, {
      resolve(value) {
        cleanup();
        resolve(value as T);
      },
      reject(error) {
        cleanup();
        reject(error);
      },
    });
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      receiver.postMessage(JSON.stringify({ ...args, op, id }));
    } catch {
      cleanup();
      reject(new Error("Couldn't contact the device."));
    }
  });
}
