import { App } from "@modelcontextprotocol/ext-apps";
import type { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  Notification,
  Request,
  Result,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const app = new App(
  { name: "PDF", version: "0.1.0" },
  {},
  { autoResize: false },
);
export const host: Pick<
  Protocol<Request, Notification, Result>,
  "request" | "notification"
> = app;
export function connect(handlers: {
  input: (args: unknown) => void;
  invalidate: (uri?: string) => void;
  teardown: () => void;
  failure: () => void;
}) {
  app.ontoolinput = (event) => handlers.input(event.arguments);
  app.onteardown = async () => {
    handlers.teardown();
    return {};
  };
  app.setNotificationHandler(
    z.object({
      method: z.literal("notifications/resources/updated"),
      params: z.object({ uri: z.string() }),
    }),
    ({ params }) => handlers.invalidate(params.uri),
  );
  app.setNotificationHandler(
    z.object({
      method: z.literal("work-system/notifications/query-invalidated"),
      params: z.object({}).optional(),
    }),
    () => handlers.invalidate(),
  );
  window.addEventListener("pagehide", handlers.teardown, { once: true });
  void app.connect().catch(handlers.failure);
}
