import { EventEmitter } from "node:events";
import { type FSWatcher, watch } from "node:fs";
import { isAbsolute } from "node:path";
import type { localRepoEvents } from "@work-system/protocol/local-repo-events";
import type { z } from "zod";
import { isSqliteSidecar } from "./file-operations.ts";
import { git, lifetime } from "./lifetime.ts";
import type { Projects } from "./projects.ts";

type Batch = z.output<typeof localRepoEvents.output>;
type ProjectEvent = Batch["events"][number];

export class LocalProjectEvents {
  private readonly signal = new AbortController();
  private readonly changed = new EventEmitter().setMaxListeners(0);
  private readonly events: ProjectEvent[] = [];
  private cursor = 0;

  close() {
    this.signal.abort();
  }

  emit(type: ProjectEvent["type"], projectId: string) {
    if (this.signal.signal.aborted) return;
    this.events.push({ type, projectId });
    if (this.events.length > 256) this.events.shift();
    this.cursor++;
    this.changed.emit("update");
  }

  async read(after: number | null, request?: AbortSignal): Promise<Batch> {
    const signal = request
      ? AbortSignal.any([this.signal.signal, request])
      : this.signal.signal;
    if (after === this.cursor && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", finish);
          this.changed.off("update", finish);
          resolve();
        };
        const timeout = setTimeout(finish, 25000);
        timeout.unref();
        signal.addEventListener("abort", finish, { once: true });
        this.changed.on("update", finish);
      });
    }
    const cursor = this.cursor;
    if (after === null || after > cursor || after < cursor - this.events.length)
      return { cursor, reset: true, events: [] };
    return {
      cursor,
      reset: false,
      events: this.events.slice(this.events.length - (cursor - after)),
    };
  }
}

export class ProjectFolderWatch {
  private readonly life = new AbortController();
  private readonly watchers = new Set<FSWatcher>();
  private paths = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private running = true;
  private dirty = false;
  private allFiles = false;
  private status?: string | null;
  private head?: string;

  private readonly projects: Projects;
  private readonly events: LocalProjectEvents;
  private readonly projectId: string;
  readonly ready: Promise<void>;

  constructor(
    projects: Projects,
    events: LocalProjectEvents,
    projectId: string,
  ) {
    this.projects = projects;
    this.events = events;
    this.projectId = projectId;
    this.ready = lifetime
      .run(this.life.signal, () => this.start())
      .catch(() => {
        this.close();
      });
  }

  private async start() {
    const { m, root } = await this.projects.resolve(this.projectId);
    const gitDirs = (
      await git(
        m.root,
        "rev-parse",
        "--path-format=absolute",
        "--absolute-git-dir",
        "--git-common-dir",
      )
    )
      .trimEnd()
      .split("\n");
    this.life.signal.throwIfAborted();
    // Git metadata can live outside the project (a scoped folder or linked worktree).
    for (const dir of new Set(gitDirs.filter(isAbsolute))) {
      this.listen(dir, (path) => {
        if (
          !path ||
          (/^(?:HEAD|index|packed-refs|refs\/.+|info\/exclude)$/.test(path) &&
            !path.endsWith(".lock"))
        )
          this.schedule();
      });
    }
    this.listen(root, (path) => {
      if (path?.split("/").includes(".git")) return;
      if (path) this.paths.add(path);
      else this.allFiles = true;
      this.schedule();
    });
    try {
      await this.refresh(root, true);
    } finally {
      this.running = false;
      if (this.dirty) this.schedule();
    }
  }

  private listen(root: string, changed: (path: string | null) => void) {
    const watcher = watch(
      root,
      { recursive: true, persistent: false },
      (_event, path) => {
        if (!this.life.signal.aborted) changed(path);
      },
    );
    this.watchers.add(watcher);
    watcher.on("error", () => {
      this.watchers.delete(watcher);
      watcher.close();
      this.schedule();
    });
  }

  schedule() {
    if (this.life.signal.aborted) return;
    this.dirty = true;
    if (this.running || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.running = true;
      this.dirty = false;
      void lifetime
        .run(this.life.signal, async () => {
          const root = await this.projects.resolve(this.projectId).then(
            (project) => project.root,
            () => undefined,
          );
          await this.refresh(root);
        })
        .catch(() => {})
        .finally(() => {
          this.running = false;
          if (this.dirty) this.schedule();
        });
    }, 1000);
    this.timer.unref();
  }

  private async refresh(root: string | undefined, initial = false) {
    const paths = this.paths;
    this.paths = new Set();
    const allFiles = this.allFiles;
    this.allFiles = false;
    const [status, head] = await Promise.all([
      root
        ? this.projects
            .command("local.getStatus", { projectId: this.projectId })
            .then(
              (value) => JSON.stringify(value),
              () => undefined,
            )
        : null,
      root
        ? git(root, "rev-parse", "--verify", "--quiet", "HEAD").catch(() => "")
        : undefined,
    ]);
    let filesChanged = allFiles || this.head !== head;
    if (!filesChanged && root) {
      for (const path of paths) {
        if (!(await isSqliteSidecar(root, path))) {
          filesChanged = true;
          break;
        }
      }
    }
    if (this.life.signal.aborted) return;
    // A failed status read does not discard a valid snapshot (e.g. an index lock).
    if (status !== undefined && status !== this.status) {
      this.status = status;
      if (!initial)
        this.events.emit("local.repo.statusChanged", this.projectId);
    }
    this.head = head;
    if (filesChanged && (!initial || allFiles || paths.size))
      this.events.emit("local.repo.filesChanged", this.projectId);
  }

  close() {
    this.life.abort();
    clearTimeout(this.timer);
    this.paths.clear();
    for (const watcher of this.watchers) watcher.close();
    this.watchers.clear();
  }
}
