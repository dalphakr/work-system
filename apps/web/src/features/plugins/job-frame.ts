import { isIPad } from "../../ipad/platform.ts";
import { loadSandboxProxy, resourceDocument } from "./sandbox";
import proxy from "./sandbox-proxy.html?raw";

export type JobSpec = {
  task: string;
  label?: string;
  name: string;
  payload: Record<string, unknown>;
};

// Use a second, sandboxed copy of the reviewed file engine. It receives only
// the job snapshot. No editor RPCs, storage, external domains or write grants.
export async function runJobFrame(
  html: string,
  spec: JobSpec,
  progress: (label: string, fraction?: number) => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (isIPad()) throw Error("Plugin jobs are unavailable on iPad.");
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute(
    "allow",
    "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'",
  );
  frame.tabIndex = -1;
  frame.title = "Background file task";
  frame.inert = true;
  // The canvas engine needs a real layout and animation frames.
  frame.style.cssText =
    "position:fixed;left:0;top:0;width:min(960px,100vw);height:min(540px,100vh);opacity:0;pointer-events:none;border:0;z-index:-1;";
  const life = new AbortController();
  const { port1, port2 } = new MessageChannel();
  const startup = AbortSignal.timeout(90000);
  let running = false;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          port1.postMessage("cancel");
          reject(signal.reason);
        },
        { once: true, signal: life.signal },
      );
      startup.addEventListener(
        "abort",
        () => {
          if (!running) reject(Error("The background task didn’t start."));
        },
        { once: true, signal: life.signal },
      );
      port1.onmessageerror = () =>
        reject(Error("Couldn’t read the job result."));
      port1.onmessage = ({ data }) => {
        if (data?.type === "progress" && typeof data.message === "string")
          progress(
            data.message.slice(0, 144),
            typeof data.fraction === "number" &&
              data.fraction >= 0 &&
              data.fraction <= 1
              ? data.fraction
              : undefined,
          );
        if (data?.type === "failed")
          reject(
            Error(
              typeof data.message === "string"
                ? data.message.slice(0, 180)
                : "The background task failed.",
            ),
          );
        if (data?.type === "done") {
          if (!(data.file instanceof Blob) || !data.file.size)
            reject(Error("The output is empty."));
          else resolve(data.file);
        }
      };
      let loaded = false;
      window.addEventListener(
        "message",
        (event) => {
          const peer = frame.contentWindow;
          if (!peer || event.origin !== "null" || running) return;
          if (
            !loaded &&
            event.source === peer &&
            event.data?.method === "ui/notifications/sandbox-proxy-ready"
          ) {
            loaded = true;
            peer.postMessage(
              {
                jsonrpc: "2.0",
                method: "ui/notifications/sandbox-resource-ready",
                params: {
                  html: resourceDocument(
                    `<meta name="work-system-background">${html}`,
                    { fileEngine: true },
                  ),
                },
              },
              "*",
            );
            return;
          }
          if (
            loaded &&
            peer.length === 1 &&
            event.source === peer[0] &&
            event.data?.type === "work-system/background-ready"
          ) {
            try {
              peer[0]?.postMessage(
                { type: "run", task: spec.task, payload: spec.payload },
                "*",
                [port2],
              );
              running = true;
            } catch (error) {
              reject(error);
            }
          }
        },
        { signal: life.signal },
      );
      loadSandboxProxy(frame, proxy);
      document.body.append(frame);
    });
  } finally {
    life.abort();
    port1.close();
    port2.close();
    frame.remove();
  }
}
