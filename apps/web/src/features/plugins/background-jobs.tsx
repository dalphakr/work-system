import { pluginCommands } from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { createRoot, type Root } from "react-dom/client";
import { callCommand } from "../../api";
import { saveAttachment } from "../conversations/attachment-row";
import { confirmFileAction } from "./file-action";
import { presentOutput, validateOutputName } from "./file-output";
import { openView, type PluginView } from "./gateway";
import { type JobSpec, runJobFrame } from "./job-frame";
import { jobSession } from "./job-session";
import type { PluginTarget } from "./location";
import { ownView } from "./media";

type Ticket = {
  name: string;
  label: string;
  status: "pending" | "running" | "failed" | "ready" | "saving";
  close: () => void;
  save: () => void;
};
const jobs = new Set<Ticket>();
let tray: { element: HTMLElement; root: Root } | undefined;
let busy = false;
const queue: Array<{ ticket: Ticket; run: () => Promise<void> }> = [];
function paint() {
  if (!jobs.size) {
    if (tray) {
      const { element, root } = tray;
      tray = undefined;
      queueMicrotask(() => {
        root.unmount();
        element.remove();
      });
    }
    return;
  }
  if (!tray) {
    const element = document.createElement("div");
    document.body.append(element);
    tray = { element, root: createRoot(element) };
  }
  tray.root.render(
    <section
      className="fixed right-4 bottom-4 z-50 max-h-[50vh] w-sm max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border bg-popover text-popover-foreground shadow-lg"
      aria-label="Background jobs"
    >
      {[...jobs].map((j) => (
        <div
          key={j.name}
          className="flex items-center gap-2 border-b p-3 last:border-b-0"
        >
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={j.name}>
              {j.name}
            </p>
            <p
              className="flex items-center gap-1 text-xs text-muted-foreground"
              role="status"
            >
              {(j.status === "running" || j.status === "saving") && <Spinner />}
              {j.label}
            </p>
          </div>
          <Button
            size="xs"
            variant="ghost"
            onClick={j.close}
            disabled={j.status === "saving"}
          >
            {j.status === "failed" || j.status === "ready"
              ? "Dismiss"
              : "Cancel"}
          </Button>
          {j.status === "ready" && (
            <Button size="xs" onClick={j.save}>
              Save…
            </Button>
          )}
        </div>
      ))}
    </section>,
  );
}
function advance() {
  if (busy) return;
  const next = queue.shift();
  if (!next) return;
  busy = true;
  void next.run().finally(() => {
    busy = false;
    advance();
  });
}

export async function schedule(
  spec: JobSpec,
  view: PluginView,
  target: PluginTarget,
  signal: AbortSignal,
  verifySource: () => Promise<void>,
) {
  const file = view.hostContext.file;
  if (
    !file ||
    !("projectId" in file) ||
    !file.writable ||
    file.ref ||
    !file.resourceUri.startsWith("ws-file://")
  )
    throw Error("Open a project file first.");
  const session = jobSession(
    view.hostContext.workspace.id,
    view.hostContext.member.id,
  );
  const name = validateOutputName(spec.name);
  if (!/\.(mp4|mov)$/i.test(name))
    throw Error("Choose an MP4 or MOV output name.");
  const proxy = spec.task === "proxy";
  if (
    !(await confirmFileAction(
      proxy ? "Create proxy?" : "Render video?",
      `${file.name} → ${name}. You can close this tab. Keep Work System open until you save the result.`,
      proxy ? "Create proxy" : "Render",
      signal,
    ))
  )
    return false;
  await verifySource();
  session.throwIfAborted();
  const lease = ownView(openView(target));
  let grant: PluginView;
  try {
    grant = await lease.ready;
    signal.throwIfAborted();
    session.throwIfAborted();
    if (
      grant.pluginId !== view.pluginId ||
      grant.releaseId !== view.releaseId ||
      grant.hostContext.file?.resourceUri !== file.resourceUri ||
      !grant.hostContext.file?.writable ||
      grant.hostContext.workspace.id !== view.hostContext.workspace.id ||
      grant.hostContext.member.id !== view.hostContext.member.id
    )
      throw Error("The project or editor changed. Reopen the file.");
    if ([...jobs].some((job) => job.name === name))
      throw Error(
        "Save or dismiss the previous job with this file name first.",
      );
  } catch (error) {
    void lease.close().catch(() => {});
    throw error;
  }
  const controller = new AbortController();
  const lifetime = controller.signal;
  let result: File | undefined;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    controller.abort();
    result = undefined;
    const index = queue.findIndex((item) => item.ticket === ticket);
    if (index >= 0) queue.splice(index, 1);
    void lease.close().catch(() => {});
  };
  const close = () => {
    release();
    session.removeEventListener("abort", close);
    jobs.delete(ticket);
    paint();
  };
  const fail = (error: unknown) => {
    if (lifetime.aborted) return;
    ticket.label =
      error instanceof Error ? error.message : "The video job stopped.";
    ticket.status = "failed";
    release();
    paint();
  };
  const check = () => {
    session.throwIfAborted();
    lifetime.throwIfAborted();
  };
  const verify = async () => {
    check();
    const state = await callCommand(
      pluginCommands.viewStatus,
      { viewId: grant.viewId },
      lifetime,
    );
    if (state.state !== "active" || !state.writable)
      throw Error("Project access changed. The job stopped.");
    check();
  };
  const save = async () => {
    if (!result || ticket.status !== "ready") return;
    ticket.status = "saving";
    ticket.label = "Choosing destination…";
    paint();
    try {
      await verify();
      const output = await presentOutput({
        view: grant,
        file: result,
        signal: lifetime,
        project: target.fileSource === "local",
        check,
        verify,
        download: saveAttachment,
      });
      if (output.accepted) {
        close();
        return;
      }
      if (!lifetime.aborted) {
        ticket.status = "ready";
        ticket.label = "Ready to save";
        paint();
      }
    } catch (error) {
      fail(error);
    }
  };
  const ticket: Ticket = {
    name,
    label: "Queued",
    status: "pending",
    close,
    save: () => void save(),
  };
  session.addEventListener("abort", close, { once: true });
  let checking = false;
  const heartbeat = window.setInterval(() => {
    if (checking) return;
    checking = true;
    void verify()
      .catch(fail)
      .finally(() => {
        checking = false;
      });
  }, 15000);
  lifetime.addEventListener("abort", () => clearInterval(heartbeat), {
    once: true,
  });
  jobs.add(ticket);
  queue.push({
    ticket,
    run: async () => {
      try {
        await verify();
        ticket.status = "running";
        ticket.label = proxy ? "Creating proxy…" : "Rendering…";
        paint();
        const data = await runJobFrame(
          grant.resource.text,
          spec,
          (message) => {
            if (lifetime.aborted) return;
            ticket.label = message;
            paint();
          },
          lifetime,
        );
        await verify();
        result = new File([data], name, {
          type: /\.mov$/i.test(name) ? "video/quicktime" : "video/mp4",
        });
        ticket.status = "ready";
        ticket.label = "Ready to save";
        paint();
      } catch (error) {
        fail(error);
      }
    },
  });
  paint();
  advance();
  return true;
}
