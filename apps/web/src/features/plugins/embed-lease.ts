import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { createUuid } from "../../uuid.ts";
import { embedWidgetAction, type WidgetStart } from "./embed-presentation.ts";

export const embedPath = "/plugin-embed.html";
export type EmbeddedPeer = {
  window: Window;
  port: MessagePort;
  depth: number;
  ancestors: readonly string[];
  widget: WidgetStart;
};
export function embedTransport(port: MessagePort): Transport {
  const transport: Transport = {
    async start() {
      port.addEventListener("message", receive);
      port.start();
    },
    async send(message) {
      port.postMessage(message);
    },
    async close() {
      port.removeEventListener("message", receive);
      transport.onclose?.();
    },
  };
  function receive(event: MessageEvent) {
    const parsed = JSONRPCMessageSchema.safeParse(event.data);
    if (parsed.success) transport.onmessage?.(parsed.data);
  }
  return transport;
}

export type PreparedEmbed = {
  viewer?: { pluginId: string; displayName: string };
  mount: (window: Window, port: MessagePort, reload: () => void) => void;
  close: () => void;
};

/** A public placeholder can nominate its child window, never receive its payload.
 * Navigate it to a fresh trusted document before accepting its private MessagePort. */
export function embedLeases(
  guest: () => Window | undefined,
  origin: string,
  depth: number,
  active: () => boolean,
) {
  const leases = new Map<
    string,
    {
      content: PreparedEmbed;
      prepare?: () => Promise<PreparedEmbed>;
      reloading?: boolean;
      timer: number;
      peer?: Window;
      proof?: string;
      port?: MessagePort;
    }
  >();
  function close(id: string, label?: string) {
    const lease = leases.get(id);
    if (!lease) return;
    leases.delete(id);
    clearTimeout(lease.timer);
    lease.port?.postMessage(label ? { label } : { clear: true });
    lease.port?.close();
    lease.content.close();
  }
  function address(id: string, proof?: string) {
    const url = new URL(embedPath, origin);
    url.searchParams.set("depth", String(depth));
    if (proof) url.searchParams.set("child", createUuid()); // Force a full navigation on reload without exposing the proof in the URL query.
    url.hash = proof ? id + "/" + proof : id;
    return url.href;
  }
  function receive(event: MessageEvent) {
    const id = event.data?.embedClaim;
    const proof = event.data?.embedBind;
    if (
      (typeof id !== "string" && typeof proof !== "string") ||
      !active() ||
      event.origin !== "null" ||
      !event.source ||
      !("parent" in event.source) ||
      event.source.parent !== guest()
    )
      return;
    const peer = event.source;
    if (typeof id === "string") {
      const lease = leases.get(id);
      if (!lease || lease.peer) return;
      lease.peer = peer;
      lease.proof = createUuid();
      try {
        peer.location.replace(address(id, lease.proof));
      } catch {
        close(id);
      }
      return;
    }
    const port = event.ports[0];
    if (!port || typeof proof !== "string") return;
    for (const [id, lease] of leases) {
      if (lease.peer !== peer || lease.proof !== proof || lease.port) continue;
      lease.proof = undefined;
      lease.port = port;
      clearTimeout(lease.timer);
      const reload = async () => {
        if (
          !lease.prepare ||
          lease.reloading ||
          !active() ||
          leases.get(id) !== lease ||
          lease.port !== port
        )
          return;
        lease.reloading = true;
        port.postMessage({ hidden: true });
        try {
          const content = await lease.prepare();
          if (leases.get(id) !== lease || !active()) {
            content.close();
            close(id);
            return;
          }
          lease.content.close();
          lease.content = content;
          lease.port = undefined;
          port.close();
          lease.proof = createUuid();
          lease.timer = window.setTimeout(() => close(id), 30000);
          peer.location.replace(address(id, lease.proof));
        } catch {
          close(id, "Preview unavailable");
        } finally {
          lease.reloading = false;
        }
      };
      port.addEventListener("message", (event) => {
        if (
          leases.get(id) !== lease ||
          port !== lease.port ||
          event.data?.jsonrpc
        )
          return;
        if (event.data?.closed === true) close(id);
        else if (
          embedWidgetAction.safeParse(event.data).data?.widgetAction ===
          "reload"
        )
          void reload();
      });
      port.start();
      try {
        lease.content.mount(peer, port, reload);
      } catch {
        close(id);
      }
      return;
    }
  }
  return {
    receive,
    issue(content: PreparedEmbed, prepare?: () => Promise<PreparedEmbed>) {
      const id = createUuid();
      leases.set(id, {
        content,
        prepare,
        timer: window.setTimeout(() => close(id), 30000),
      });
      return { id, url: address(id) };
    },
    clear() {
      for (const id of leases.keys()) close(id);
    },
  };
}
