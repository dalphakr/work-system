import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { callCommand, parseCommandInput } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";

const mediaRequest = z
  .object({
    uri: z
      .string()
      .max(8192)
      .refine((uri) => /^(ws-file|attachment):\/\//.test(uri)),
  })
  .strict();
const mediaTicket = z.object({
  url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const address = new URL(value);
    return !address.username && !address.password;
  }),
  expiresAt: z.iso.datetime({ offset: true }),
  byteSize: z.int().nonnegative().optional(),
});

type ViewGrant = { viewId: string; hostViewId?: string };

export async function mediaUrl(
  view: ViewGrant,
  params: unknown,
  lifetime: AbortSignal | ((uri: string) => AbortSignal),
  issue: (
    input: { viewId: string; uri: string },
    signal: AbortSignal,
  ) => Promise<unknown> = (input, signal) =>
    callCommand(pluginCommands.mediaUrl, input, signal),
) {
  const { uri } = parseCommandInput(mediaRequest, params);
  const signal = typeof lifetime === "function" ? lifetime(uri) : lifetime;
  signal.throwIfAborted();
  const ticket = mediaTicket.parse(
    await issue({ viewId: view.hostViewId ?? view.viewId, uri }, signal),
  );
  signal.throwIfAborted();
  if (Date.parse(ticket.expiresAt) <= Date.now())
    throw new Error("The media URL has expired.");
  return ticket;
}

export function ownView<T extends ViewGrant>(
  ready: Promise<T>,
  closeLocal?: (input: { viewId: string }) => Promise<unknown>,
) {
  let closing: Promise<void> | undefined;
  return {
    ready,
    close() {
      closing ??= ready.then(
        async (view) => {
          const input = { viewId: view.hostViewId ?? view.viewId };
          if (view.hostViewId && closeLocal) {
            // The Dev runtime owns the authenticated server grant and its MCP instance.
            await closeLocal(input);
            return;
          }
          // Cache validation can fail before a mounted frame has registered
          // its local close callback. Drop the iPad binding in that case too.
          const release =
            closeLocal ??
            (isIPad() && "hostContext" in view
              ? async () =>
                  (
                    await import("../../ipad/plugin-files/index.ts")
                  ).closeTabletPluginView(input.viewId)
              : undefined);
          await Promise.all([
            !(isIPad() && input.viewId.startsWith("ipad-editor:")) &&
              callCommand(pluginCommands.closeView, input),
            release?.(input),
          ]);
        },
        () => {},
      );
      return closing;
    },
  };
}
