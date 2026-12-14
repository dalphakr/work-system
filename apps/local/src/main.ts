import { createInterface } from "node:readline";
import { z } from "zod";
import { LocalError, listen } from "./http.ts";
import { Runtime } from "./runtime.ts";

const origin = z.string().min(1).parse(process.env.WORK_SYSTEM_LOCAL_ORIGIN);
const web = new URL(origin);
if (
  !["http:", "https:", "tauri:"].includes(web.protocol) ||
  !web.host ||
  origin !== `${web.protocol}//${web.host}`
)
  throw new Error("Expected one exact web origin.");

const runtime = new Runtime(origin);
const { server, discovery } = await listen(
  origin,
  (name, input, signal) => runtime.command(name, input, { signal }),
  (id, req, res) => runtime.serveMedia(id, req, res),
);
process.stdout.write(`${JSON.stringify({ type: "ready", ...discovery })}\n`);
const parent = createInterface({ input: process.stdin });
parent.on("line", async (line) => {
  let requestId: string | undefined;
  try {
    const message = z
      .object({ requestId: z.string().min(1).max(200) })
      .passthrough()
      .parse(JSON.parse(line));
    requestId = message.requestId;
    const result = await runtime.parent(message);
    process.stdout.write(
      `${JSON.stringify({ type: "response", requestId, result })}\n`,
    );
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({
        type: "response",
        requestId,
        error: {
          code: error instanceof LocalError ? error.code : "invalid_input",
          message:
            error instanceof LocalError
              ? error.message
              : "Invalid native request.",
        },
      })}\n`,
    );
  }
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  parent.close();
  await runtime.shutdown();
}
parent.once("close", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
