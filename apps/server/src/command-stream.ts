import { commandFailure } from "./commands.ts";
import type { CommandTextStream } from "./registry.ts";

// Start the response at the first authorized delta. Earlier errors keep the normal HTTP status.
export async function commandTextResponse(
  run: (stream: CommandTextStream) => Promise<unknown>,
  disconnect: AbortSignal,
  headers: Headers,
) {
  const bytes = new TransformStream<Uint8Array, Uint8Array>();
  const writer = bytes.writable.getWriter();
  const cancelled = new AbortController();
  const signal = AbortSignal.any([disconnect, cancelled.signal]);
  const encoder = new TextEncoder();
  let started = false;
  let begin = () => {};
  let fail = (_reason: unknown) => {};
  const ready = new Promise<void>((resolve, reject) => {
    begin = resolve;
    fail = reject;
  });
  writer.closed.catch(() => cancelled.abort());
  const send = async (frame: unknown) => {
    signal.throwIfAborted();
    started = true;
    begin();
    await writer.write(encoder.encode(`${JSON.stringify(frame)}\n`));
  };
  const abort = () => {
    fail(signal.reason);
    void writer.abort(signal.reason).catch(() => {});
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  async function produce() {
    try {
      const result = await run({
        signal,
        write: (text) => send({ type: "delta", text }),
      });
      await send({ type: "done", result });
    } catch (error) {
      if (!started) {
        fail(error);
        return;
      }
      if (!signal.aborted) {
        const { code, message } = commandFailure(error);
        await send({ type: "error", error: { code, message } });
      }
    } finally {
      signal.removeEventListener("abort", abort);
      await writer.close().catch(() => {});
    }
  }
  void produce().catch(fail);
  await ready;
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/x-ndjson; charset=utf-8");
  responseHeaders.set("cache-control", "no-store, no-transform");
  responseHeaders.set("x-accel-buffering", "no");
  return new Response(bytes.readable, { headers: responseHeaders });
}
