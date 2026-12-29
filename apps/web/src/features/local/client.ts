import { repositoryAccess } from "@work-system/protocol/projects";
import { z } from "zod";
import { requestCommandOutput } from "../../api.ts";
import type { Session } from "../../feature";
import { allowIPadCommand } from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";

export const projectInfo = z.object({
  archived: z.boolean().optional(),
  access: repositoryAccess.optional(),
  identifier: z.string(),
  role: z.enum(["owner", "admin", "member"]).nullable(),
  id: z.string(),
  name: z.string(),
  repository: z.string(),
  defaultBranch: z.string(),
});
export type Project = z.infer<typeof projectInfo>;
export function canWriteProjectFiles(project: Project | undefined) {
  return (
    !!project?.role &&
    project.archived === false &&
    project.access === "granted"
  );
}
export const change = z.object({
  originalPath: z.string().optional(),
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed"]),
});
export const tree = z.object({
  folderPath: z.string().optional(),
  branch: z.string().optional(),
  // HEAD of a linked folder. Remote trees and older runtimes omit it.
  headSha: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .nullable()
    .optional(),
  paths: z.array(z.string()),
  changes: z.array(change).default([]),
  commentRenames: z
    .array(z.object({ path: z.string(), originalPath: z.string() }))
    .default([]),
});
export const file = z.object({
  path: z.string(),
  revision: z.string(),
  source: z.string().optional(),
  encoding: z.enum(["utf8", "base64"]),
  content: z.string(),
});
type Bridge = {
  printPdf?: (base64: string, name: string) => Promise<boolean>;
  discovery: () => Promise<{ baseUrl: string; token: string }>;
  chooseFolder: () => Promise<{ grantId: string } | null>;
  chooseHarnessExecutable?: (
    harness: "codex" | "claude",
  ) => Promise<{ ok: true } | { ok: false; code: "invalid_executable" } | null>;
};
declare global {
  interface Window {
    workSystemLocal?: Bridge;
  }
}
/** Shown when the app isn't connected to this Mac's local runtime. */
export const localRuntimeUnavailable = "Restart Work System and try again.";
export function hasLocalRuntime() {
  return typeof window !== "undefined" && !!window.workSystemLocal;
}
/** Device files and the change journal can run without an Agent runtime. */
export function hasProjectRuntime() {
  return isIPad() || hasLocalRuntime();
}
export class LocalCommandError extends Error {
  code: string;
  count?: number;
  folderPath?: string;
  /** Each input path the runtime refused and why (02 invalid_input). */
  inputIssues?: { path: string; message: string }[];
  constructor(
    code: string,
    message: string,
    count?: number,
    folderPath?: string,
    inputIssues?: { path: string; message: string }[],
  ) {
    super(message);
    this.code = code;
    this.count = count;
    this.folderPath = folderPath;
    this.inputIssues = inputIssues;
  }
}
// Tauri may reject with a string rather than an Error. Native diagnostics
// can contain private paths and credentials, so never forward the raw value.
async function invokeDevice<T>(run: () => Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  try {
    const result = await run();
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (
      error instanceof LocalCommandError ||
      (error instanceof Error && error.name === "AbortError")
    )
      throw error;
    throw new LocalCommandError("runtime_unavailable", localRuntimeUnavailable);
  }
}

export function chooseLocalFolder(signal?: AbortSignal) {
  if (isIPad())
    return invokeDevice(async () => {
      const { padAction } = await import("../../ipad/native.ts");
      return padAction<{ grantId: string } | null>("folder");
    }, signal);
  return invokeDevice(
    async () => (await window.workSystemLocal?.chooseFolder()) ?? null,
    signal,
  );
}

export function chooseHarnessExecutable(harness: "codex" | "claude") {
  return invokeDevice(async () => {
    const selected =
      await window.workSystemLocal?.chooseHarnessExecutable?.(harness);
    if (selected?.ok === false && selected.code === "invalid_executable")
      throw new LocalCommandError(
        "invalid_executable",
        "Choose an executable file.",
      );
    return selected ?? null;
  });
}

export async function localCommand(
  name: string,
  input: unknown = {},
  signal?: AbortSignal,
): Promise<unknown> {
  if (isIPad()) {
    signal?.throwIfAborted();
    if (name === "local.plugin.listDev") return { plugins: [] };
    if (name === "local.plugin.listDevWidgets") return { widgets: [] };
    if (!allowIPadCommand(name, input))
      throw new LocalCommandError(
        "forbidden",
        "Only built-in apps are available on this iPad.",
      );
    return invokeDevice(
      async () => {
         try { const result=await (await import("../../ipad/dispatch.ts")).tabletCommand(name,input,signal);Reflect.get(window,"recordPadStep")?.(name,"ok");return result }
         catch (e) { Reflect.get(window,"recordPadStep")?.(name,e instanceof LocalCommandError? e.code : e instanceof Error ? e.name : "unknown"); throw e }
      },signal,
    );
  }
  const bridge = window.workSystemLocal;
  if (!bridge)
    throw new LocalCommandError("runtime_unavailable", localRuntimeUnavailable);
  const discovery = await invokeDevice(async () => {
    const info = await bridge.discovery();
    const base = new URL(info.baseUrl);
    if (
      base.protocol !== "http:" ||
      base.hostname !== "127.0.0.1" ||
      !base.port ||
      base.username ||
      base.password ||
      info.baseUrl !== base.origin ||
      !info.token
    )
      throw new LocalCommandError(
        "runtime_unavailable",
        localRuntimeUnavailable,
      );
    return info;
  }, signal);
  const response = await fetch(
    new URL(`/api/commands/${encodeURIComponent(name)}`, discovery.baseUrl),
    {
      method: "POST",
      signal,
      redirect: "error",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${discovery.token}`,
      },
      body: JSON.stringify(input),
    },
  );
  const result: unknown = await response.json();
  if (!response.ok) {
    const { error } = z
      .object({
        error: z.object({
          code: z.string(),
          message: z.string(),
          count: z.number().int().positive().optional(),
          folderPath: z.string().optional(),
          inputIssues: z
            .array(z.object({ path: z.string(), message: z.string() }))
            .optional(),
        }),
      })
      .parse(result);
    throw new LocalCommandError(
      error.code,
      error.message,
      error.count,
      error.folderPath,
      error.inputIssues,
    );
  }
  return result;
}
export async function connectProjectFolder(
  project: Project,
  method: "existing" | "clone" = "existing",
  afterCreate = false,
  // Opens Connect GitHub and runs the clone again when the account failed (LF-07).
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
  options?: { existingOnly?: boolean; signal?: AbortSignal },
) {
  if (!hasProjectRuntime() || options?.signal?.aborted) return false;
  const { showLinkFolder } = await import("./link-folder");
  return showLinkFolder(project, method, afterCreate, connected, options);
}
export async function syncPrivate(session: Session) {
  const pending = z
    .object({
      nativeSync: z.boolean().default(false),
      serverOrigin: z.string(),
      ownerId: z.string(),
      changes: z.array(
        z.object({ id: z.uuid(), revision: z.number().int() }).passthrough(),
      ),
    })
    .parse(
      await localCommand("local.agent.pending", {
        expectedMemberId: session.member.id,
      }),
    );
  if (pending.nativeSync || !pending.changes.length) return;
  if (
    pending.ownerId !== session.member.id ||
    pending.serverOrigin !== location.origin
  )
    throw new Error("The desktop account changed.");
  for (const update of pending.changes) {
    const ack = await requestCommandOutput(
      z.object({ id: z.uuid(), revision: z.number().int() }),
      "thread.syncPrivate",
      {
        ...update,
        expectedMemberId: pending.ownerId,
        expectedWorkspaceId: session.workspace.id,
      },
    );
    if (ack.id !== update.id || ack.revision < update.revision)
      throw new Error("Private sync was not acknowledged.");
    await localCommand("local.agent.ack", {
      expectedMemberId: session.member.id,
      id: ack.id,
      revision: update.revision,
    });
  }
}
export async function listProjects() {
  return (
    await requestCommandOutput(
      z.object({ projects: z.array(projectInfo) }),
      "projects.list",
    )
  ).projects;
}
export const msg = (error: unknown) =>
  error instanceof Error ? error.message : "The operation failed.";
