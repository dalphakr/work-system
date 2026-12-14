import type { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  Notification,
  Request,
  Result,
} from "@modelcontextprotocol/sdk/types.js";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import type { z } from "zod";

type Peer = Pick<Protocol<Request, Notification, Result>, "request">;
type Resolution = z.input<(typeof pluginBridge)["work-system/resolveConflict"]>;

export async function resolveConflict(
  bridge: Peer,
  params: Resolution,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const method = "work-system/resolveConflict";
  const { saved } = await bridge.request(
    { method, params: pluginBridge[method].parse(params) },
    pluginBridgeResults[method],
    { signal, timeout: 10000 },
  );
  return saved;
}

/** The consent belongs to the disk version shown in this banner. */
export function diskConflict(bridge: Peer, etag: string, signal: AbortSignal) {
  return {
    etag,
    resolve(choice: "overwrite" | "reload") {
      return resolveConflict(
        bridge,
        choice === "overwrite" ? { choice, etag } : { choice },
        signal,
      );
    },
  };
}
