import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";
import type { answerWidgetFiles } from "./answer-widget-files";
import { withOpenaiFallback } from "./openai-compat-transport.ts";
import { resourceDocument } from "./sandbox.ts";
import { sendScreenInput } from "./screen-input.ts";
import { parseWidgetState, type WidgetStateStore } from "./widget-state.ts";

export type OpenedWidget = ReturnType<
  typeof pluginCommands.widget.output.parse
>;
function widgetIdentity(view: OpenedWidget) {
  return JSON.stringify([
    view.id,
    view.pluginId,
    view.releaseId,
    view.resource.uri,
  ]);
}

/** Only the current, reauthorized child may receive the stored tool payload. */
export function connectResultGuest(
  transport: Transport,
  open: (signal: AbortSignal) => Promise<OpenedWidget>,
  parentSignal: AbortSignal,
  events: {
    files?: ReturnType<typeof answerWidgetFiles>;
    startProxy(): void;
    ready(): void;
    resize(height: number): void;
    failed(): void;
    expired?(): void;
    /** 07 PB-08: the window.openai script given the widget state to start with. */
    openaiScript?(widgetState: unknown): string;
    widgetState?: WidgetStateStore;
  },
) {
  if (isIPad()) {
    events.failed();
    return () => {};
  }
  const lifetime = new AbortController();
  const signal = AbortSignal.any([parentSignal, lifetime.signal]);
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearExpiry = () => clearTimeout(expiryTimer);
  signal.addEventListener("abort", clearExpiry, { once: true });
  async function authorizedWidget() {
    const view = await open(signal);
    signal.throwIfAborted();
    clearExpiry();
    if (view.unboundExpiresAt !== undefined) {
      const remaining = Date.parse(view.unboundExpiresAt) - Date.now();
      if (!(remaining > 0)) throw Error("The saved result expired.");
      expiryTimer = setTimeout(() => {
        if (signal.aborted) return;
        lifetime.abort();
        (events.expired ?? events.failed)();
      }, remaining);
    }
    return view;
  }
  const bridge = new AppBridge(
    null,
    { name: "Work System", version: "0.1" },
    events.files ? { serverResources: {} } : {},
    {
      hostContext: {
        displayMode: "inline",
        availableDisplayModes: ["inline"],
      },
    },
  );
  let loaded: string | undefined;
  let sent = false,
    requested = false;
  let widgetState = events.widgetState?.read() ?? null;
  const hide = () => {
    if (!signal.aborted) events.failed();
  };
  bridge.onsandboxready = () => {
    if (requested || signal.aborted) return;
    requested = true;
    void authorizedWidget()
      .then(async (result) => {
        signal.throwIfAborted();
        loaded = widgetIdentity(result);
        await bridge.sendSandboxResourceReady({
          html: resourceDocument(
            (events.openaiScript?.(widgetState) ?? "") + result.resource.text,
            result.csp,
          ),
        });
      })
      .catch(hide);
  };
  bridge.setRequestHandler(
    z.object({
      method: z.literal("work-system/widgetState"),
      params: z.unknown(),
    }),
    (request) => {
      signal.throwIfAborted();
      widgetState = parseWidgetState(request.params);
      events.widgetState?.save(widgetState);
      return {};
    },
  );
  if (events.files) {
    const files = events.files;
    async function checked<T>(
      run: (signal: AbortSignal) => Promise<T>,
      rpcSignal: AbortSignal,
    ) {
      const current = AbortSignal.any([signal, rpcSignal]);
      async function verify() {
        current.throwIfAborted();
        if (!sent || widgetIdentity(await authorizedWidget()) !== loaded)
          throw Error("Widget is unavailable.");
        current.throwIfAborted();
      }
      await verify();
      const response = await run(current);
      await verify();
      return response;
    }
    bridge.setRequestHandler(
      z.object({
        method: z.literal("work-system/files/upload"),
        params: z.object({ file: z.instanceof(File) }),
      }),
      (request, extra) =>
        checked((s) => files.upload(request.params.file, s), extra.signal),
    );
    bridge.setRequestHandler(
      z.object({
        method: z.literal("work-system/files/select"),
        params: z.object({}).strict(),
      }),
      (_, extra) => checked(files.select, extra.signal),
    );
    bridge.onreadresource = async ({ uri }, extra) => {
      try {
        return await checked((s) => files.read(uri, s), extra.signal);
      } catch (error) {
        if (
          error instanceof CommandError &&
          error.code === "local_folder_required"
        ) {
          // Keep the existing wire number and message. MCP carries product codes in data.
          throw Object.assign(new Error(error.message), {
            code: ErrorCode.InternalError,
            data: { code: error.code },
          });
        }
        throw error;
      }
    };
  }
  bridge.oninitialized = () => {
    if (!loaded || sent || signal.aborted) return;
    sent = true;
    // Unload or a registration change may have happened while the child initialized.
    void authorizedWidget()
      .then((result) => {
        signal.throwIfAborted();
        if (widgetIdentity(result) !== loaded)
          throw Error("The widget changed while opening.");
        return sendScreenInput(bridge, result.input, result.result, signal);
      })
      .then(() => {
        if (!signal.aborted) events.ready();
      })
      .catch(hide);
  };
  bridge.onsizechange = ({ height }) => {
    if (
      !signal.aborted &&
      sent &&
      typeof height === "number" &&
      Number.isFinite(height)
    )
      events.resize(height);
  };
  void bridge
    .connect(withOpenaiFallback(transport))
    .then(() => {
      if (!signal.aborted) events.startProxy();
    })
    .catch(hide);
  return () => {
    lifetime.abort();
    void bridge.close();
  };
}
