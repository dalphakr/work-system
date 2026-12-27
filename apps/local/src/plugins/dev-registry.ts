import { randomUUID } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type Bundle,
  type Catalog,
  inspectRuntime,
  PluginProcess,
  prepare,
} from "@work-system/plugin-runtime";
import {
  pluginFileType,
  pluginItem,
  pluginSource,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { devAccess, devFolder, readDevSource } from "./dev-source.ts";
import { disconnected } from "./device-cache.ts";
import type { PluginFileScope } from "./file-scope.ts";
import { forbidden, missing } from "./file-scope.ts";
import { RunFiles } from "./run-files.ts";

type Item = z.output<typeof pluginItem>;
export type DevRelease = {
  bundle: Bundle;
  catalog: Catalog;
  releaseId: string;
  process?: Promise<PluginProcess>;
};
type RecordData = {
  id: string;
  projectId: string;
  path: string;
  folder: string;
  digest?: string;
  item?: Item;
};
type Registration = RecordData & {
  verified?: Awaited<ReturnType<typeof devAccess>>;
  // The registration version whose server access, remote and folder were
  // last confirmed online. Any watched change or invalidation moves past it.
  checkedVersion?: number;
  watcher?: FSWatcher;
  directoryKey?: string;
  invalid?: Error;
  needsSnapshot?: boolean;
  version: number;
  release?: DevRelease;
  loading?: Promise<DevRelease>;
  refreshing?: Promise<DevRelease>;
  writesSettled?: Promise<void>;
};
const saved = z.object({
  id: z.uuid(),
  projectId: z.string(),
  path: z.string(),
  folder: z.string(),
  digest: z.string(),
  item: pluginItem,
});
const stale = () =>
  new LocalError("release_changed", "Reload the updated plugin.", 409);
export class DevRegistry {
  readonly db: DatabaseSync;
  readonly scope: PluginFileScope;
  readonly workspace?: string;
  readonly root: string;
  readonly entries = new Map<string, Registration>();
  readonly retire: (id: string) => void;
  readonly onFileTypesChanged?: () => void;
  readonly runFiles = new RunFiles();
  constructor(
    db: DatabaseSync,
    scope: PluginFileScope,
    workspace: string | undefined,
    retire: (id: string) => void,
    onFileTypesChanged?: () => void,
  ) {
    this.db = db;
    this.scope = scope;
    this.workspace = workspace;
    this.retire = retire;
    this.onFileTypesChanged = onFileTypesChanged;
    this.root = join(scope.projects.dir, "dev-runtime");
    db.exec(
      "CREATE TABLE IF NOT EXISTS dev_plugins (id TEXT PRIMARY KEY,data TEXT NOT NULL)",
    );
    for (const row of db.prepare("SELECT data FROM dev_plugins").all()) {
      const r = saved.parse(JSON.parse(String(row.data)));
      this.entries.set(r.id, { ...r, version: 0 });
    }
  }
  async access(projectId: string, write = false) {
    return devAccess(
      this.scope.post,
      this.scope.member,
      this.workspace,
      projectId,
      write,
    );
  }
  private async source(r: Registration, allowOffline = false) {
    const version = r.version;
    let online = true;
    const access = await this.access(r.projectId).catch((error) => {
      if (allowOffline && r.verified && disconnected(error)) {
        online = false;
        return r.verified;
      }
      throw error;
    });
    const { project, me } = access;
    const folder = await devFolder(
      this.scope.projects,
      r.projectId,
      r.path,
      project.repository,
    );
    if (r.folder !== folder) throw forbidden();
    this.scope.signal.throwIfAborted();
    r.verified = access;
    r.checkedVersion = online ? version : undefined;
    return me;
  }
  check(id: string, release: DevRelease) {
    this.scope.signal.throwIfAborted();
    if (this.entries.get(id)?.release !== release) throw stale();
  }
  private retireRelease(r: Registration) {
    if (!r.release) return;
    r.digest = undefined;
    const proc = r.release?.process;
    r.release = undefined;
    this.retire(r.id);
    if (proc)
      void proc
        .then(
          (p) => p.close(),
          () => {},
        )
        .catch(() => {});
  }
  private invalidate(r: Registration) {
    r.version++;
    r.invalid = undefined;
    r.loading = undefined;
    r.refreshing = undefined;
    this.retireRelease(r);
  }
  private observe(r: Registration) {
    if (r.watcher) return;
    let timer: NodeJS.Timeout | undefined;
    const watcher = watch(
      r.folder,
      { recursive: true, persistent: false },
      (_, filename) => {
        if (
          r.watcher !== watcher ||
          filename?.split("/").some((n) => n.toLowerCase() === ".git")
        )
          return;
        r.version++;
        r.invalid = undefined;
        r.needsSnapshot = true;
        r.loading = undefined;
        // Verify access and the Git remote while the editor finishes writing.
        // A burst of events extends the quiet period without restarting Git.
        if (timer) {
          timer.refresh();
          if (r.refreshing) return;
        } else {
          const settled = new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              timer = undefined;
              if (r.writesSettled === settled) r.writesSettled = undefined;
              watcher.off("close", finish);
              resolve();
            };
            watcher.once("close", finish);
            timer = setTimeout(finish, 75).unref();
          });
          r.writesSettled = settled;
        }
        const task = this.ready(r.id);
        r.refreshing = task;
        void task
          .catch(() => {})
          .finally(() => {
            if (r.refreshing === task) r.refreshing = undefined;
          });
      },
    );
    r.watcher = watcher;
    watcher.on("error", () => {
      watcher.close();
      if (r.watcher === watcher) {
        r.watcher = undefined;
        this.invalidate(r);
      }
    });
  }
  /** reuseCheck skips the server and Git checks when nothing changed since the last online check. */
  async ready(
    id: string,
    allowOffline = false,
    reuseCheck = false,
  ): Promise<DevRelease> {
    const r = this.entries.get(id);
    if (!r) throw missing();
    // Polls can join the watcher even before the snapshot starts. Explicit
    // rechecks, opens and tool calls must still verify access independently.
    if (reuseCheck && r.refreshing) return r.refreshing;
    try {
      if (!reuseCheck || r.checkedVersion !== r.version)
        await this.source(r, allowOffline);
    } catch (e) {
      if (this.entries.get(id) === r && !disconnected(e)) {
        r.verified = undefined;
        r.checkedVersion = undefined;
        this.invalidate(r);
      }
      throw e;
    }
    if (r.writesSettled) await r.writesSettled;
    if (this.entries.get(id) !== r) throw missing();
    const info = await lstat(r.folder, { bigint: true });
    this.scope.signal.throwIfAborted();
    if (this.entries.get(id) !== r) throw missing();
    const directoryKey = [info.dev, info.ino].join(":");
    if (r.directoryKey && r.directoryKey !== directoryKey) {
      r.watcher?.close();
      r.watcher = undefined;
      this.invalidate(r);
    }
    r.directoryKey = directoryKey;
    this.observe(r);
    if (r.invalid) throw r.invalid;
    if (r.release && !r.needsSnapshot) return r.release;
    if (r.loading) return r.loading;
    const version = r.version;
    const loading = this.inspect(r, version).catch((e) => {
      // The folder changed again while this snapshot loaded. Its result is already outdated, so
      // every waiting caller gets the newer snapshot instead of an error about the old one.
      if (
        r.version !== version &&
        this.entries.get(id) === r &&
        !this.scope.signal.aborted
      )
        return this.ready(id, allowOffline, reuseCheck);
      if (r.version === version) this.retireRelease(r);
      if (
        r.version === version &&
        e instanceof Error &&
        "code" in e &&
        e.code === "invalid_plugin"
      )
        r.invalid = e;
      throw e;
    });
    r.loading = loading;
    try {
      return await loading;
    } finally {
      if (r.loading === loading) r.loading = undefined;
    }
  }
  private async inspect(r: Registration, version: number): Promise<DevRelease> {
    const check = () => {
      this.scope.signal.throwIfAborted();
      if (this.entries.get(r.id) !== r || r.version !== version) throw stale();
    };
    const snap = await readDevSource(r.folder, this.scope.signal);
    check();
    r.needsSnapshot = false;
    if (r.release && r.digest === snap.digest) return r.release;
    this.retireRelease(r);
    const bundle = prepare(snap.files);
    const catalog = await inspectRuntime(bundle, { root: this.root });
    await this.source(r);
    check();
    for (const other of this.entries.values()) {
      if (other !== r && other.item?.name === catalog.metadata.name)
        throw new LocalError(
          "name_taken",
          "This Dev plugin name is already loaded.",
          409,
        );
    }
    if (r.item) {
      for (const t of catalog.metadata.fileTypes) {
        const old = r.item.fileTypes.find(
          (x) => x.kind === t.kind && x.extension === t.extension,
        );
        if (old && t.required.some((p) => !old.required.includes(p)))
          throw new LocalError(
            "invalid_plugin",
            "An existing file type cannot gain required paths.",
          );
      }
    }
    const releaseId =
      r.item && r.digest === snap.digest
        ? r.item.activeReleaseId
        : randomUUID();
    const item = pluginItem.parse({
      ...catalog.metadata,
      id: r.id,
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
      status: "enabled",
      source: "project",
      addedBy: this.scope.member,
      canManage: true,
      builtIn: false,
      updateAvailable: false,
    });
    const previousFolderExtensions = (r.item?.fileTypes ?? [])
      .filter((t) => t.kind === "folder")
      .map((t) => t.extension)
      .sort()
      .join(",");
    const nextFolderExtensions = item.fileTypes
      .filter((t) => t.kind === "folder")
      .map((t) => t.extension)
      .sort()
      .join(",");
    const data = {
      id: r.id,
      projectId: r.projectId,
      path: r.path,
      folder: r.folder,
      digest: snap.digest,
      item,
    };
    this.db
      .prepare("INSERT OR REPLACE INTO dev_plugins(id,data) VALUES(?,?)")
      .run(r.id, JSON.stringify(data));
    Object.assign(r, data);
    const release: DevRelease = { bundle, catalog, releaseId };
    r.release = release;
    if (previousFolderExtensions !== nextFolderExtensions)
      this.onFileTypesChanged?.();
    return release;
  }
  async load(input: unknown) {
    const { projectId, path } = pluginSource
      .pick({ projectId: true, path: true })
      .parse(input);
    const { project } = await this.access(projectId);
    const folder = await devFolder(
      this.scope.projects,
      projectId,
      path,
      project.repository,
    );
    this.scope.signal.throwIfAborted();
    const existing = [...this.entries.values()].find(
      (r) =>
        r.projectId === projectId && r.path === path && r.folder === folder,
    );
    const r = existing ?? {
      id: randomUUID(),
      projectId,
      path,
      folder,
      version: 0,
    };
    this.entries.set(r.id, r);
    try {
      await this.ready(r.id);
      return this.item(r);
    } catch (e) {
      if (!existing && !r.item && this.entries.get(r.id) === r) this.remove(r);
      throw e;
    }
  }
  private item(r: Registration) {
    if (!r.item) throw missing();
    return {
      ...r.item,
      status: r.release ? ("enabled" as const) : ("error" as const),
      sourceFolder: r.folder,
    };
  }
  async list(input: unknown) {
    // The Custom Apps list polls often. It rechecks access only when the web
    // reports an access event, a reconnect or a new page; opening and calling
    // a plugin always rechecks.
    const { recheck } = z
      .object({ recheck: z.boolean().optional() })
      .parse(input ?? {});
    const plugins = [];
    for (const r of this.entries.values()) {
      try {
        await this.ready(r.id, false, !recheck);
      } catch {
        if (!r.item) continue;
        // Do not expose saved names or paths after membership has been revoked.
        try {
          await this.access(r.projectId);
        } catch {
          continue;
        }
      }
      if (this.entries.get(r.id) === r) plugins.push(this.item(r));
    }
    return { plugins };
  }
  async fileTypeIcon(input: unknown) {
    const { pluginId, releaseId, extension, kind } = pluginFileType
      .pick({ extension: true, kind: true })
      .extend({ pluginId: z.uuid(), releaseId: z.uuid() })
      .parse(input);
    const release = await this.ready(pluginId);
    if (release.releaseId !== releaseId) throw stale();
    const type = release.catalog.metadata.fileTypes.find(
      (type) => type.extension === extension && type.kind === kind,
    );
    if (!type) throw missing();
    const path = type.icon ?? release.catalog.metadata.icon;
    if (!path?.toLowerCase().endsWith(".svg")) throw missing();
    const bytes = release.bundle.content.get(path.replace(/^\.\//, ""));
    if (!bytes) throw missing();
    return {
      mimeType: "image/svg+xml",
      data: Buffer.from(bytes).toString("base64"),
    };
  }
  process(id: string, release: DevRelease) {
    this.check(id, release);
    if (!release.bundle.server)
      throw new LocalError(
        "method_not_found",
        "This view has no plugin server.",
        404,
      );
    if (!release.process) {
      const started = PluginProcess.open(release.bundle, {
        root: this.root,
        pluginId: id,
        onRequest: this.runFiles.handler(id),
        onCrash: () => {
          const current = this.entries.get(id);
          if (current?.release === release) this.invalidate(current);
        },
      });
      release.process = started;
      void started.catch(() => {
        if (release.process === started) release.process = undefined;
      });
    }
    return release.process;
  }
  private remove(r: Registration) {
    this.entries.delete(r.id);
    r.watcher?.close();
    this.invalidate(r);
    this.db.prepare("DELETE FROM dev_plugins WHERE id=?").run(r.id);
  }
  unload(input: unknown) {
    const { pluginId } = z.object({ pluginId: z.uuid() }).parse(input);
    const r = this.entries.get(pluginId);
    if (!r) throw missing();
    this.remove(r);
    return { ok: true };
  }
  shutdown() {
    for (const r of this.entries.values()) {
      r.watcher?.close();
      this.invalidate(r);
    }
    this.entries.clear();
  }
  checkTemplate(id: string, releaseId: string) {
    this.scope.signal.throwIfAborted();
    const r = this.entries.get(id);
    if (r?.release?.releaseId !== releaseId || r.needsSnapshot) throw stale();
  }
  async template(
    projectId: string,
    id: string,
    releaseId: string,
    extension: string,
    kind: "file" | "folder",
  ) {
    const { project } = await this.access(projectId, true);
    const { m } = await this.scope.projects.resolve(projectId);
    if (project.repository.toLowerCase() !== m.repository.toLowerCase())
      throw forbidden();
    const release = await this.ready(id);
    if (release.releaseId !== releaseId) throw stale();
    const t = release.catalog.metadata.fileTypes.find(
      (t) => t.kind === kind && t.extension === extension,
    );
    if (!t?.template) throw missing();
    if (kind === "file") {
      const bytes = release.bundle.content.get(t.template);
      if (!bytes?.length) throw missing();
      return [
        { path: t.template, data: Buffer.from(bytes).toString("base64") },
      ];
    }
    const prefix = `${t.template}/`;
    return [...release.bundle.content]
      .filter(([p]) => p.startsWith(prefix))
      .map(([p, bytes]) => ({
        path: p.slice(prefix.length),
        data: Buffer.from(bytes).toString("base64"),
      }));
  }
}
