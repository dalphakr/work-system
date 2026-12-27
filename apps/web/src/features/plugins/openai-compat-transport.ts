import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";

/** The injected window.openai client sees replies, not the package's outgoing
 * requests. Arbitrate in receive order, before AppBridge replaces capabilities.
 * A marker can only decline a redundant handshake, never grant capabilities. */
export function withOpenaiFallback(transport: Transport): Transport {
  const connection: Transport = {
    start() {
      let requested = false;
      transport.onclose = () => connection.onclose?.();
      transport.onerror = (error) => connection.onerror?.(error);
      transport.onmessage = (message, extra) => {
        if (
          "method" in message &&
          message.method === "ui/initialize" &&
          "id" in message
        ) {
          if (
            requested &&
            message.params?._meta?.["work-system/openai-fallback"] === true
          ) {
            void transport
              .send({
                jsonrpc: "2.0",
                id: message.id,
                error: {
                  code: ErrorCode.InvalidRequest,
                  message: "The view already requested initialization.",
                },
              })
              .catch((error) => connection.onerror?.(error));
            return;
          }
          // A package may still connect after the fallback. Even a denied
          // package request must not turn into a fallback initialization.
          requested = true;
        }
        connection.onmessage?.(message, extra);
      };
      return transport.start();
    },
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
  };
  return connection;
}
