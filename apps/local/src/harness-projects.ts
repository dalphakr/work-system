import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { Codex, type Fields } from "./codex.ts";
import { HarnessExecutables } from "./harness-executable.ts";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";
import { hash, type Projects, store } from "./projects.ts";
import { connectionRoot } from "./registration-work.ts";

const native = z.object({
  id: z.string(),
  name: z.string(),
  roots: z.array(z.object({ path: z.string() })),
  metadata: z.record(z.string(), z.string()),
});
const status = z.object({
  state: z.enum(["synced", "folder_only", "failed"]),
  root: z.string().optional(),
  nativeId: z.string().nullable(),
  reason: z.string().optional(),
});
// The Codex project a folder is registered as. Without a name, an existing
// project keeps its name and a new one takes the folder name.
export type HarnessTarget = { name?: string; root: string };
// The state key of the workspace work folder's project (04 14-1).
export const workspaceProject = "workspace-folder";
export class HarnessProjects {
  projects: Projects;
  workspace: () => Promise<HarnessTarget | undefined>;
  private readonly workspaceId?: string;
  private readonly executables: HarnessExecutables;
  private readonly changed: (projectId: string) => void;
  closed = false;
  active = new Set<Codex>();
  jobs = new Map<string, Promise<string | null>>();
  constructor(
    projects: Projects,
    workspace: () => Promise<HarnessTarget | undefined>,
    changed: (projectId: string) => void,
    workspaceId?: string,
    executables = new HarnessExecutables(projects.dir),
  ) {
    this.executables = executables;
    this.projects = projects;
    this.workspace = workspace;
    this.changed = changed;
    this.workspaceId = workspaceId;
  }
  stateFile(id: string) {
    return join(this.projects.dir, "harness-projects", `${hash(id)}.json`);
  }
  async status(id: string, root?: string) {
    const raw = await readFile(this.stateFile(id), "utf8").catch(() => null);
    const saved = raw ? status.parse(JSON.parse(raw)) : null;
    return root && saved?.root && saved.root !== root ? null : saved;
  }
  private pendingFile(id: string) {
    return join(
      this.projects.dir,
      "harness-projects",
      `pending-${hash(id)}.json`,
    );
  }
  private async pendingSessions(id: string) {
    const raw = await readFile(this.pendingFile(id), "utf8").catch(() => "[]");
    return z.array(z.string()).parse(JSON.parse(raw));
  }
  // 04 14-8: a Codex session opened while its project could not be
  // registered waits for the project. A Codex without projects has none.
  async awaitProject(id: string, sessionId: string) {
    await this.jobs.get(id);
    if (this.closed || (await this.status(id))?.state === "folder_only") return;
    const sessions = await this.pendingSessions(id);
    if (!sessions.includes(sessionId))
      await store(this.pendingFile(id), [...sessions, sessionId]);
  }
  // Puts the waiting sessions into the registered project. A session Codex
  // no longer has is dropped, and one that fails otherwise waits for the next
  // registration.
  private async attachPending(id: string, projectId: string, session: Codex) {
    const sessions = await this.pendingSessions(id);
    if (!sessions.length) return;
    const waiting: string[] = [];
    for (const threadId of sessions) {
      if (this.closed) return;
      await session
        .rpc("thread/metadata/update", { threadId, projectId }, 5000)
        .catch((error: unknown) => {
          if (!(error instanceof Error && /not found/i.test(error.message)))
            waiting.push(threadId);
        });
    }
    await store(this.pendingFile(id), waiting);
  }

  private claudeFile(root: string) {
    return join(
      this.projects.dir,
      "harness-projects",
      `claude-${hash(root)}.json`,
    );
  }

  async claudeStatus(root: string) {
    const known = await readFile(this.claudeFile(root), "utf8").catch(
      () => null,
    );
    return known === "true" ? "synced" : "created_on_first_run";
  }

  async openedClaude(projectId: string | null | undefined, root: string) {
    if (this.closed || (await this.claudeStatus(root)) === "synced") return;
    if (this.closed) return;
    await store(this.claudeFile(root), true);
    if (!this.closed) this.changed(projectId ?? workspaceProject);
  }

  private async saveStatus(
    id: string,
    prior: z.output<typeof status> | null,
    next: z.output<typeof status>,
  ) {
    if (this.closed || JSON.stringify(prior) === JSON.stringify(next)) return;
    await store(this.stateFile(id), next);
    if (!this.closed) this.changed(id);
  }
  async enable() {
    if (this.closed) return;
    if (!(await this.connected()) && !this.closed)
      await store(join(this.projects.dir, "codex-connected.json"), true);
    await this.syncAll();
  }
  connected() {
    return readFile(join(this.projects.dir, "codex-connected.json")).then(
      () => true,
      () => false,
    );
  }
  async syncAll() {
    if (this.closed || !(await this.connected())) return;
    for (const m of await this.projects.listMappings()) {
      if (this.closed) return;
      await this.sync(m.projectId);
    }
    if (!this.closed) await this.syncWorkspace();
  }
  async syncLinked(id: string) {
    if (this.closed || !(await this.connected())) return;
    // Apply a new name or folder even if the previous target is still syncing.
    await this.jobs.get(id);
    if (!this.closed) await this.sync(id);
  }

  sync(id: string, client?: Codex) {
    return this.job(
      id,
      async () => {
        const { m, root } = await this.projects.resolve(id);
        return {
          name: m.name ?? m.repository.split("/").at(-1) ?? m.repository,
          root,
        };
      },
      client,
    );
  }
  // Registers the workspace work folder as a project named after the
  // workspace (04 14-1). With `root`, only a run in that folder syncs it, so
  // a thread still in an older per-thread folder is left alone. A project
  // registered earlier follows the folder and name even while Codex is not
  // marked connected (14-5).
  async syncWorkspace(client?: Codex, root?: string) {
    if (this.closed) return null;
    if (
      !client &&
      !(await this.connected()) &&
      !(await this.status(workspaceProject))?.nativeId
    )
      return null;
    // A job already running read the target before this change; let it
    // finish so the newer folder or name is applied after it.
    await this.jobs.get(workspaceProject);
    const target = await this.workspace();
    if (!target || (root !== undefined && root !== target.root)) return null;
    return this.job(workspaceProject, async () => target, client);
  }
  private job(
    id: string,
    target: () => Promise<HarnessTarget>,
    client?: Codex,
  ) {
    const pending = this.jobs.get(id);
    if (pending) return pending;
    const task = this.ensure(id, target, client).finally(() =>
      this.jobs.delete(id),
    );
    this.jobs.set(id, task);
    return task;
  }
  private async ensure(
    id: string,
    target: () => Promise<HarnessTarget>,
    client?: Codex,
  ) {
    let rpc = client;
    let root: string | undefined;
    const prior = await this.status(id).catch(() => null);
    try {
      const { name: wanted, root: folder } = await target();
      root = folder;
      if (this.closed) return null;
      if (!rpc) {
        const binary = await this.executables.resolve("codex");
        if (this.closed) return null;
        rpc = new Codex(binary, folder);
        this.active.add(rpc);
        await rpc.initialize();
        if (!(await rpc.rpc("account/read", { refreshToken: false })).account)
          return null;
      }
      const key = hash(JSON.stringify([connectionRoot(this.projects.dir), id]));
      const roots = [{ path: folder }];
      const metadata = {
        work_system_key: key,
        ...(this.workspaceId && {
          work_system_workspace_id: this.workspaceId,
          work_system_project_id: id,
        }),
      };
      const session = rpc;
      const deadline = performance.now() + 5000;
      const request = (method: string, params: Fields) => {
        const remaining = deadline - performance.now();
        if (remaining <= 0)
          throw Error("Codex project registration timed out.");
        return session.rpc(method, params, remaining);
      };
      let project: z.infer<typeof native> | undefined;
      if (prior?.nativeId) {
        try {
          const result = await request("project/read", {
            projectId: prior.nativeId,
          });
          const p = native.parse(result.project);
          if (p.metadata.work_system_key === key) project = p;
        } catch {
          /* A removed native project can be registered again. */
        }
      }
      if (!project) {
        let cursor: string | null = null;
        const seen = new Set<string>();
        do {
          const list = z
            .object({
              data: z.array(native),
              nextCursor: z.string().nullable(),
            })
            .parse(await request("project/list", { limit: 100, cursor }));
          project = list.data.find((p) => p.metadata.work_system_key === key);
          cursor = list.nextCursor;
          if (cursor && seen.has(cursor))
            throw Error("Invalid project list cursor.");
          if (cursor) seen.add(cursor);
        } while (cursor && !project && !this.closed);
      }
      if (this.closed) return null;
      checkSession();
      const name = wanted ?? project?.name ?? basename(folder);
      if (!project)
        project = native.parse(
          (
            await request("project/create", {
              name,
              roots,
              metadata,
              idempotencyKey: key,
            })
          ).project,
        );
      if (
        project.name !== name ||
        project.roots.length !== 1 ||
        project.roots[0]?.path !== folder
      )
        project = native.parse(
          (
            await request("project/update", {
              projectId: project.id,
              name,
              roots,
            })
          ).project,
        );
      await this.saveStatus(id, prior, {
        state: "synced",
        root,
        nativeId: project.id,
      });
      await this.attachPending(id, project.id, session).catch(() => {});
      return project.id;
    } catch (e) {
      const unsupported =
        e instanceof LocalError &&
        (e.reason === "method_not_found" ||
          /unknown (?:method|variant)[^\n]*project\/list/i.test(e.message));
      // Detached/missing folders have no new registration status to store.
      if (root)
        await this.saveStatus(id, prior, {
          state: unsupported ? "folder_only" : "failed",
          root,
          nativeId: prior?.nativeId ?? null,
          ...(!unsupported && {
            reason:
              e instanceof Error
                ? e.message.slice(0, 240)
                : "Project registration unavailable.",
          }),
        }).catch(() => {});
      return null;
    } finally {
      if (rpc && !client) {
        rpc.close();
        this.active.delete(rpc);
      }
    }
  }
  close() {
    this.closed = true;
    for (const rpc of this.active) rpc.close();
  }
}
