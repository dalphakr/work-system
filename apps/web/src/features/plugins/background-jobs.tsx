import { pluginCommands } from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { createRoot, type Root } from "react-dom/client";
import { callCommand } from "../../api";
import { isIPad } from "../../ipad/platform.ts";
import { saveAttachment } from "../conversations/attachment-row";
import { localCommand } from "../local/client";
import { openView } from "./editor-open.ts";
import { confirmFileAction } from "./file-action";
import { presentOutput, validateOutputName } from "./file-output";
import type { PluginView } from "./gateway";
import {
  controlJob,
  type JobBinding,
  type JobCommand,
  type JobSummary,
  jobBinding,
  type ScopedJob,
  snapshots,
  verifiedSnapshots,
} from "./job-access.ts";
import { type JobSpec, runJobFrame } from "./job-frame";
import { jobSession } from "./job-session";
import type { PluginTarget } from "./location";
import { ownView } from "./media";

type Ticket = ScopedJob & { label: string };
const listeners = new Set<() => void>();
export function observeQueue(
  scope: string,
  update: () => void,
  verifyCaller: () => Promise<void>,
  signal: AbortSignal,
  initial: JobSummary[],
) {
  signal.throwIfAborted();
  let previous = JSON.stringify(initial);
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    if (
      pending ||
      signal.aborted ||
      previous === JSON.stringify(snapshots(jobs, scope))
    )
      return;
    pending = true;
    // Invalidate only after both the listener and the corresponding leases
    // pass fresh authorization. Combine per-frame progress events.
    timer = setTimeout(async () => {
      const before = JSON.stringify(snapshots(jobs, scope));
      try {
        const rows = await verifiedSnapshots(jobs, scope, verifyCaller, signal);
        const next = JSON.stringify(rows);
        if (previous !== next && !signal.aborted) {
          previous = next;
          update();
        }
      } catch {
        // A hidden or disconnected view refreshes on its next active read.
      } finally {
        pending = false;
        if (before !== JSON.stringify(snapshots(jobs, scope))) changed();
      }
    }, 180);
  };
  listeners.add(changed);
  changed();
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      listeners.delete(changed);
    },
    { once: true },
  );
}
export const listQueue = (
  scope: string,
  verifyCaller: () => Promise<void>,
  signal: AbortSignal,
) => verifiedSnapshots(jobs, scope, verifyCaller, signal);
export function commandQueue(
  scope: string,
  command: JobCommand,
  caller: AbortSignal,
  input: () => Promise<boolean>,
  verifyCaller: () => Promise<void>,
  recheck: () => void,
) {
  return controlJob(
    jobs,
    scope,
    command,
    caller,
    input,
    verifyCaller,
    recheck,
    (id) => {
      const row = tray?.element.querySelector<HTMLElement>(
        `[data-job-id="${id}"]`,
      );
      if (!row) throw Error("Open the queue again.");
      row.scrollIntoView({ block: "nearest" });
      row.focus({ preventScroll: true });
    },
  );
}
const jobs = new Set<Ticket>();
let tray: { element: HTMLElement; root: Root } | undefined;
let busy = false;
const queue: Array<{ ticket: Ticket; run: () => Promise<void> }> = [];
function paint() {
  for (const changed of listeners) changed();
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
          key={j.id}
          data-job-id={j.id}
          tabIndex={-1}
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
            <Button size="xs" onClick={() => void j.save()}>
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
  binding: JobBinding,
  verifySource: () => Promise<void>,
) {
  if (isIPad()) throw Error("Plugin jobs are unavailable on iPad.");
  const { scope } = binding;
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
  const label = spec.label ?? spec.task;
  if (
    !(await confirmFileAction(
      "Start background job?",
      `${label} · ${file.name} → ${name}. You can close this tab. Keep Work System open until you save the result.`,
      "Start",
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
    const pinned = await jobBinding(grant, target, signal, localCommand, {
      lease: binding,
    });
    if (pinned.scope !== scope)
      throw Error("The project or editor changed. Reopen the file.");
    await verifySource();
    signal.throwIfAborted();
    session.throwIfAborted();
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
      error instanceof Error ? error.message : "The background job stopped.";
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
  // Rendering the frozen snapshot can continue while another branch is
  // active. Only the original checkout may inspect or act on it.
  const verifyAccess = async () => {
    await verify();
    const current = await jobBinding(grant, target, lifetime, localCommand, {
      lease: binding,
    });
    if (current.scope !== scope)
      throw Error("The job belongs to another checkout.");
    check();
  };
  const save = async (
    caller?: AbortSignal,
    verifyCaller?: () => Promise<void>,
  ) => {
    const active = caller ? AbortSignal.any([lifetime, caller]) : lifetime;
    const ensure = () => {
      active.throwIfAborted();
      check();
    };
    const validate = async () => {
      ensure();
      await Promise.all([verifyAccess(), verifyCaller?.()]);
      ensure();
    };
    if (!result || ticket.status !== "ready") return;
    ticket.status = "saving";
    ticket.label = "Choosing destination…";
    paint();
    try {
      await validate();
      const output = await presentOutput({
        view: grant,
        jobCheckout: binding.checkout,
        file: result,
        signal: active,
        project: target.fileSource === "local" && file.kind !== "folder",
        check: ensure,
        verify: validate,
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
      if ((caller?.aborted || binding.checkout) && !lifetime.aborted) {
        ticket.status = "ready";
        ticket.label = "Ready to save";
        paint();
      } else fail(error);
    }
  };
  const ticket: Ticket = {
    id: crypto.randomUUID(),
    scope,
    lifetime,
    verify: verifyAccess,
    task: spec.task,
    name,
    label: "Queued",
    status: "pending",
    close,
    save,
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
        ticket.label = `${label}…`;
        paint();
        const data = await runJobFrame(
          grant.resource.text,
          spec,
          (message, progress) => {
            if (lifetime.aborted) return;
            ticket.label = message;
            ticket.progress = progress;
            paint();
          },
          lifetime,
        );
        await verify();
        result = new File([data], name, {
          type: data.type || "application/octet-stream",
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
