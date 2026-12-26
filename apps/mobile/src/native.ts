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
export type StoredSession = { platform: Platform; origin: string | null };
export type NativeEvent = {
  event:
    | "resume"
    | "pause"
    | "back"
    | "online"
    | "offline"
    | "push"
    | "select"
    | "control"
    | "insets";
  key?: string;
  token?: string;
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
