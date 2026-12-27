import type { PluginView } from "./gateway";
import type { PluginTarget } from "./location";

// Both halves are constructed by the host. Never use an id or URI supplied
// by the guest as the scope of a query.
export function jobFile(view: PluginView, target: PluginTarget) {
  const { file } = view.hostContext;
  if (
    view.hostViewId ||
    target.source !== "installed" ||
    target.entrypoint !== "file" ||
    target.attachmentId ||
    target.ref ||
    target.pluginId !== view.pluginId ||
    !file ||
    !("projectId" in file) ||
    target.projectId !== file.projectId ||
    file.ref ||
    !file.writable ||
    !file.resourceUri.startsWith("ws-file://")
  )
    throw Error("Open the writable project file first.");
  return file;
}

export function jobScope(
  view: PluginView,
  target: PluginTarget,
  checkout?: string,
) {
  const file = jobFile(view, target);
  const { workspace, member } = view.hostContext;
  if (
    target.fileSource === "local" &&
    (!checkout || !/^[a-f0-9]{64}$/.test(checkout))
  )
    throw Error("The local checkout is unavailable.");
  return JSON.stringify([
    view.pluginId,
    view.releaseId,
    workspace.id,
    member.id,
    file.projectId,
    file.resourceUri,
    file.kind,
    target.fileSource ?? "remote",
    checkout,
  ]);
}

export type JobBinding = { scope: string; checkout?: string };

// Only the host sees this opaque value. The local runtime verifies the
// document that was actually read or checks the independent job lease.
export async function jobBinding(
  view: PluginView,
  target: PluginTarget,
  signal: AbortSignal,
  local: (
    name: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>,
  source: { documentUri: string | undefined } | { lease: JobBinding },
): Promise<JobBinding> {
  signal.throwIfAborted();
  const file = jobFile(view, target);
  if (target.fileSource !== "local") return { scope: jobScope(view, target) };
  const expected = "lease" in source ? source.lease.checkout : undefined;
  const uri = "documentUri" in source ? source.documentUri : file.resourceUri;
  if (!uri || ("lease" in source && !expected))
    throw Error("Open the local file first.");
  let reply: unknown;
  try {
    reply = await local(
      "local.plugin.jobSource",
      {
        viewId: view.viewId,
        uri,
        rootUri: file.resourceUri,
        expectedMemberId: view.hostContext.member.id,
        expectedWorkspaceId: view.hostContext.workspace.id,
        ...(expected && { expected }),
      },
      signal,
    );
  } catch {
    throw Error("Return to the original project checkout to access this job.");
  }
  signal.throwIfAborted();
  if (
    !reply ||
    typeof reply !== "object" ||
    !("checkout" in reply) ||
    typeof reply.checkout !== "string" ||
    (expected && reply.checkout !== expected)
  )
    throw Error("The local checkout could not be verified.");
  return {
    scope: jobScope(view, target, reply.checkout),
    checkout: reply.checkout,
  };
}
export type JobState = "pending" | "running" | "ready" | "saving" | "failed";
export type JobSummary = {
  id: string;
  name: string;
  task: string;
  status: JobState;
  progress?: number;
};
export type JobCommand = { id: string; action: "cancel" | "save" | "open" };
export type ScopedJob = JobSummary & {
  scope: string;
  lifetime: AbortSignal;
  verify: () => Promise<void>;
  close: () => void;
  save: (
    caller?: AbortSignal,
    verifyCaller?: () => Promise<void>,
  ) => Promise<void>;
};

export function snapshots(
  jobs: Iterable<ScopedJob>,
  scope: string,
): JobSummary[] {
  const rows: JobSummary[] = [];
  for (const job of jobs) {
    if (job.scope !== scope || job.lifetime.aborted) continue;
    const { id, name, task, status, progress } = job;
    rows.push({
      id,
      name,
      task,
      status,
      ...(status === "running" &&
      progress !== undefined &&
      Number.isFinite(progress) &&
      progress >= 0 &&
      progress <= 1
        ? { progress }
        : {}),
    });
  }
  return rows;
}
// Only return tickets that were present for the entire authorization
// round trip. A ticket added during verification needs its own check.
export async function verifiedSnapshots(
  jobs: ReadonlySet<ScopedJob>,
  scope: string,
  verifyCaller: () => Promise<void>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const matches = [...jobs].filter(
    (job) => job.scope === scope && !job.lifetime.aborted,
  );
  await Promise.all([verifyCaller(), ...matches.map((job) => job.verify())]);
  signal.throwIfAborted();
  return snapshots(
    matches.filter((job) => jobs.has(job)),
    scope,
  );
}

export async function controlJob(
  jobs: ReadonlySet<ScopedJob>,
  scope: string,
  command: JobCommand,
  caller: AbortSignal,
  input: () => Promise<boolean>,
  verifyCaller: () => Promise<void>,
  recheck: () => void,
  open: (id: string) => void,
) {
  caller.throwIfAborted();
  if (!(await input())) throw Error("Click the job control again.");
  const job = [...jobs].find((j) => j.scope === scope && j.id === command.id);
  if (!job || job.lifetime.aborted) throw Error("The job is unavailable.");
  await Promise.all([job.verify(), verifyCaller()]);
  caller.throwIfAborted();
  job.lifetime.throwIfAborted();
  recheck();
  if (!jobs.has(job) || job.scope !== scope)
    throw Error("The job is unavailable.");
  if (command.action === "open") open(job.id);
  else if (
    command.action === "cancel" &&
    (job.status === "running" || job.status === "pending")
  )
    job.close();
  else if (command.action === "save" && job.status === "ready")
    await job.save(caller, verifyCaller);
  else throw Error("The job changed. Try again.");
}
