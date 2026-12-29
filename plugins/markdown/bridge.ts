import { z } from "zod";

const packet = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .optional(),
});
const commandError = z.object({ code: z.string() });
const tabletReader = z.object({
  hostContext: z.object({
    "work-system/context": z.object({ readerLayout: z.literal("ipad") }),
  }),
});
const reads = new Set([
  "resources/read",
  "work-system/resources/readWithDraft",
  "work-system/resources/readDraft",
]);

export class HostError extends Error {
  readonly code: string;

  constructor(error: NonNullable<z.output<typeof packet>["error"]>) {
    super(error.message);
    this.code =
      commandError.safeParse(error.data).data?.code ?? String(error.code);
  }
}

export function connectHost(
  handle: (method: string, params: unknown) => unknown | Promise<unknown>,
) {
  const peer = window.parent;
  let origin: string | undefined;
  let onTablet = false;
  let nextId = 0;
  let disposed = false;
  const pending = new Map<
    number,
    {
      method: string;
      cleanup: () => void;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();

  function send(message: Record<string, unknown>) {
    peer.postMessage(
      { jsonrpc: "2.0", ...message },
      origin && origin !== "null" ? origin : "*",
    );
  }

  function request(method: string, params: object, signal?: AbortSignal) {
    if (disposed || peer === window)
      return Promise.reject(new Error("Connect this view to Work System."));
    if (origin === undefined && method !== "ui/initialize")
      return Promise.reject(new Error("The file host is unavailable."));
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = ++nextId;
    return new Promise<unknown>((resolve, reject) => {
      const fail = (reason: unknown) => {
        pending.delete(id);
        cleanup();
        reject(reason);
      };
      const abort = () => fail(signal?.reason);
      // A tablet read can span a fresh access check, a security-scoped
      // working copy and a recoverable draft. Allow the host's startup
      // window for that single read. Do not retry or extend mutations.
      const timer = signal
        ? undefined
        : setTimeout(
            () => fail(new Error("The file host did not respond.")),
            onTablet && reads.has(method) ? 30_000 : 10_000,
          );
      function cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      }
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, { method, cleanup, resolve, reject });
      send({ id, method, params });
    });
  }

  async function receive(event: MessageEvent<unknown>) {
    if (
      event.source !== peer ||
      (origin !== undefined && event.origin !== origin)
    )
      return;
    const parsed = packet.safeParse(event.data);
    if (!parsed.success || disposed) return;
    const { id, method, params, result, error } = parsed.data;
    if (method) {
      if (origin === undefined) return;
      try {
        const reply = await handle(method, params);
        if (id !== undefined && !disposed) {
          if (reply === undefined)
            send({ id, error: { code: -32601, message: "Method not found" } });
          else send({ id, result: reply });
        }
      } catch (cause) {
        if (id !== undefined && !disposed)
          send({
            id,
            error: {
              code: -32603,
              message:
                cause instanceof Error ? cause.message : "Request failed",
            },
          });
      }
      return;
    }
    if (typeof id !== "number") return;
    const call = pending.get(id);
    if (!call) return;
    if (call.method === "ui/initialize" && result && !error) {
      origin = event.origin;
      onTablet = tabletReader.safeParse(result).success;
    }
    call.cleanup();
    pending.delete(id);
    if (error) call.reject(new HostError(error));
    else call.resolve(result);
  }

  window.addEventListener("message", receive);
  return {
    request,
    notify(method: string, params?: object) {
      if (origin !== undefined && !disposed) send({ method, params });
    },
    dispose() {
      disposed = true;
      window.removeEventListener("message", receive);
      for (const call of pending.values()) {
        call.cleanup();
        call.reject(new Error("The file view closed."));
      }
      pending.clear();
    },
  };
}
