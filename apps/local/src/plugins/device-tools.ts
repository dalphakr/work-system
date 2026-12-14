import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type Bundle,
  type Catalog,
  type HostRequestHandler,
  PluginProcess,
  PluginRuntimeError,
  prepare,
} from "@work-system/plugin-runtime";
import type { actionInput } from "@work-system/protocol/agent-runs";
import { canonicalJson } from "@work-system/protocol/canonical-json";
import type { offeredTool } from "@work-system/protocol/plugins";
import type { z } from "zod";
import { LocalError } from "../http.ts";
import { hash } from "../projects.ts";
import { type DeviceCache, disconnected } from "./device-cache.ts";
import { type DeviceSource, packageFiles } from "./device-source.ts";
import { type RunContext, RunFiles } from "./run-files.ts";
import { toolProposal } from "./tool-proposal.ts";

type Tool = z.output<typeof offeredTool>;
type Input = z.output<typeof actionInput>;
/** Shows the input a plugin tool asks for in the Agent's reply (07 PB-09). */
export type AskInput = (plugin: {
  pluginId: string;
  displayName: string;
}) => HostRequestHandler;
type Proc = {
  proc: PluginProcess;
  catalog: Catalog;
  key: string;
  idle?: NodeJS.Timeout;
};
const changed = () =>
  new LocalError(
    "release_changed",
    "Open the current release and review its command.",
    409,
  );
const consent = () =>
  new LocalError(
    "consent_required",
    "Open this plugin in the desktop app and allow it to run.",
    403,
  );
const unavailable = () =>
  new LocalError(
    "plugin_unavailable",
    "The device plugin could not start.",
    503,
  );
type Options = {
  db: DatabaseSync;
  dir: string;
  source: Pick<DeviceSource, "current" | "download" | "report">;
  signal: AbortSignal;
  cache: DeviceCache;
};
export class DeviceTools {
  private readonly options: Options;
  private readonly processes = new Map<string, Proc>();
  private readonly tasks = new Map<string, Promise<unknown>>();
  private readonly packages = new Map<string, { id: string; bundle: Bundle }>();
  private readonly failures = new Map<string, number[]>();
  private readonly files = new RunFiles();
  constructor(options: Options) {
    this.options = options;
    options.db.exec(`CREATE TABLE IF NOT EXISTS device_plugin_packages(plugin_id TEXT PRIMARY KEY,release_id TEXT NOT NULL,files TEXT NOT NULL,reported INTEGER DEFAULT 0 NOT NULL);
      CREATE TABLE IF NOT EXISTS device_plugin_consent(plugin_id TEXT PRIMARY KEY,signature TEXT NOT NULL);`);
    options.signal.addEventListener(
      "abort",
      () => {
        // Shutdown has no caller to report to. Keep stopping the other plugins
        // and leave the failure in the sidecar log.
        for (const id of this.processes.keys())
          this.stop(id).catch((error) =>
            console.error(`Device plugin ${id} did not stop.`, error),
          );
      },
      { once: true },
    );
  }
  private serial<T>(id: string, fn: () => Promise<T>) {
    const next = (this.tasks.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        this.options.signal.throwIfAborted();
        return fn();
      });
    this.tasks.set(id, next);
    return next.finally(() => {
      if (this.tasks.get(id) === next) this.tasks.delete(id);
    });
  }
  private async stop(id: string) {
    const running = this.processes.get(id);
    if (!running) return;
    this.processes.delete(id);
    clearTimeout(running.idle);
    await running.proc.close();
  }
  private grant(id: string) {
    return this.options.db
      .prepare("SELECT signature FROM device_plugin_consent WHERE plugin_id=?")
      .get(id)?.signature;
  }
  private async current(id: string, offlineAllowed = false) {
    const { db, source, signal } = this.options;
    const detail = await source.current(id).catch(async (err) => {
      signal.throwIfAborted();
      if (offlineAllowed && disconnected(err)) {
        const saved = await this.options.cache.get(id, signal);
        if (saved) return saved;
      } else if (!disconnected(err)) {
        this.options.cache.forget(id);
        await this.stop(id);
      }
      throw err;
    });
    const { release, member } = detail;
    signal.throwIfAborted();
    this.options.cache.observe(id, release.releaseId);
    signal.throwIfAborted();
    const saved = db
      .prepare(
        "SELECT reported FROM device_plugin_packages WHERE plugin_id=? AND release_id=?",
      )
      .get(id, release.releaseId);
    const cache = this.packages.get(id);
    let bundle = cache?.id === release.releaseId ? cache.bundle : undefined;
    if (!bundle) {
      await this.stop(id);
      this.packages.delete(id);
      signal.throwIfAborted();
      const files = saved
        ? packageFiles.shape.files.parse(
            JSON.parse(
              String(
                db
                  .prepare(
                    "SELECT files FROM device_plugin_packages WHERE plugin_id=?",
                  )
                  .get(id)?.files,
              ),
            ),
          )
        : await source.download(release);
      signal.throwIfAborted();
      bundle = prepare(
        files.map((f) => ({
          path: f.path,
          bytes: Buffer.from(f.data, "base64"),
        })),
      );
      if (!saved)
        db.prepare(
          "INSERT OR REPLACE INTO device_plugin_packages(plugin_id,release_id,files) VALUES(?,?,?)",
        ).run(id, release.releaseId, JSON.stringify(files));
      this.packages.set(id, { id: release.releaseId, bundle });
    }
    if (!bundle.server)
      throw new LocalError(
        "invalid_plugin",
        "This release does not declare a device command.",
      );
    const { command, args, cwd } = bundle.server;
    // Consent covers what runs and where (P-147). A release that changes only its code keeps it.
    const signature = hash(canonicalJson([command, args, cwd]));
    const key = hash(
      canonicalJson([release.releaseId, release.env, release.missingEnv]),
    );
    const granted = this.grant(id);
    let allowed = granted === signature;
    // Consent given before P-147 signed only the command and arguments. It carries over when the
    // release runs from the package root; a declared folder is asked about once.
    if (!allowed && !cwd && granted === hash(canonicalJson([command, args]))) {
      db.prepare(
        "UPDATE device_plugin_consent SET signature=? WHERE plugin_id=?",
      ).run(signature, id);
      allowed = true;
    }
    if (!allowed)
      db.prepare("DELETE FROM device_plugin_consent WHERE plugin_id=?").run(id);
    if (!allowed || this.processes.get(id)?.key !== key) await this.stop(id);
    signal.throwIfAborted();
    const env = Object.fromEntries(
      bundle.metadata.envKeys.flatMap((name) =>
        release.env[name] ? [[name, release.env[name]]] : [],
      ),
    );
    const missingEnv = [
      ...new Set([
        ...release.missingEnv,
        ...bundle.metadata.envKeys.filter((name) => !env[name]),
      ]),
    ];
    const status = {
      pluginId: id,
      releaseId: release.releaseId,
      pluginName: release.pluginName,
      source: release.source,
      addedBy: release.addedBy,
      command,
      args,
      cwd,
      allowed,
      missingEnv,
      globalStatus: release.globalStatus ?? "unverified",
    };
    return {
      detail,
      bundle,
      status,
      signature,
      key,
      env,
      member,
      reported: saved?.reported === 1,
    };
  }
  status(id: string) {
    return this.serial(id, async () => (await this.current(id)).status);
  }
  allow(id: string, releaseId: string) {
    return this.serial(id, async () => {
      const v = await this.current(id);
      if (v.status.releaseId !== releaseId) throw changed();
      this.failures.delete(id);
      this.options.db
        .prepare("INSERT OR REPLACE INTO device_plugin_consent VALUES(?,?)")
        .run(id, v.signature);
      v.status.allowed = true;
      if (!v.status.missingEnv.length) {
        const { catalog } = await this.inspected(v);
        v.status.globalStatus = catalog.metadata.globalStatus ?? "unverified";
      }
      return v.status;
    });
  }
  async allowedReleases() {
    const allowed = new Map<string, string>();
    for (const { plugin_id: id } of this.options.db
      .prepare("SELECT plugin_id FROM device_plugin_consent")
      .all()) {
      try {
        await this.serial(String(id), async () => {
          const v = await this.current(String(id));
          if (!v.status.allowed) return;
          if (!v.reported && !v.status.missingEnv.length)
            await this.inspected(v);
          allowed.set(v.status.pluginId, v.status.releaseId);
        });
      } catch {
        this.options.signal.throwIfAborted();
      }
    }
    return allowed;
  }
  private async inspected(v: Awaited<ReturnType<DeviceTools["current"]>>) {
    if (!v.status.allowed) throw consent();
    if (v.status.missingEnv.length)
      throw new LocalError(
        "setup_required",
        "Open the plugin in the desktop app to set your values.",
        409,
      );
    const { pluginId, releaseId } = v.status;
    const running = await this.process(pluginId, v.key, v.bundle, v.env);
    if (!v.reported) {
      await this.options.source.report(
        pluginId,
        releaseId,
        running.catalog.tools,
      );
      this.options.signal.throwIfAborted();
      this.options.db
        .prepare(
          "UPDATE device_plugin_packages SET reported=1 WHERE plugin_id=? AND release_id=?",
        )
        .run(pluginId, releaseId);
    }
    if (v.detail.release.downloadUrl)
      await this.options.cache.remember(v.detail, this.options.signal);
    return running;
  }
  viewRelease(id: string, expected?: string) {
    return this.serial(id, async () => {
      const v = await this.current(id);
      if (expected && expected !== v.status.releaseId) throw changed();
      const { catalog, proc } = await this.inspected(v);
      return {
        bundle: v.bundle,
        catalog,
        proc,
        member: v.member,
        releaseId: v.status.releaseId,
      };
    });
  }
  private async process(
    id: string,
    key: string,
    bundle: Bundle,
    env: Record<string, string>,
  ) {
    let running = this.processes.get(id);
    if (!running) {
      const recent = (this.failures.get(id) ?? []).filter(
        (at) => at > Date.now() - 300000,
      );
      if (recent.length >= 3) throw unavailable();
      const proc = await PluginProcess.open(bundle, {
        root: join(this.options.dir, "device-plugin-runtime"),
        pluginId: id,
        env,
        onRequest: this.files.handler(id),
        onCrash: () => {
          this.failures.set(id, [...recent, Date.now()]);
          void this.stop(id);
        },
      });
      try {
        this.options.signal.throwIfAborted();
        const catalog = await proc.catalog(bundle);
        this.options.signal.throwIfAborted();
        running = { key, proc, catalog };
        this.processes.set(id, running);
      } catch (e) {
        await proc.close();
        if (e instanceof PluginRuntimeError && e.code === "invalid_plugin")
          throw new LocalError(e.code, e.message);
        throw e;
      }
    }
    clearTimeout(running.idle);
    running.idle = setTimeout(
      () => void this.serial(id, () => this.stop(id)).catch(() => {}),
      600000,
    );
    running.idle.unref();
    return running;
  }
  private async checked(tool: Tool, input: Input) {
    const v = await this.current(tool.pluginId, true);
    if (!v.status.allowed) throw consent();
    if (
      v.status.releaseId !== tool.releaseId ||
      v.status.pluginName !== tool.pluginName
    )
      throw changed();
    const running = await this.inspected(v);
    const proposal = toolProposal(tool, input, running.catalog);
    return { running, member: v.member, proposal };
  }
  preview(tool: Tool, input: Input) {
    return this.serial(
      tool.pluginId,
      async () => (await this.checked(tool, input)).proposal,
    );
  }
  invoke(
    tool: Tool,
    input: Input,
    inputHash: string,
    agent: string,
    run: RunContext,
    signal: AbortSignal,
    dispatch: (
      call: () => Promise<Record<string, unknown>>,
    ) => Promise<unknown>,
    askInput?: AskInput,
  ) {
    return this.serial(tool.pluginId, async () => {
      const { running, member, proposal } = await this.checked(tool, input);
      if (proposal.inputHash !== inputHash) throw changed();
      signal.throwIfAborted();
      return dispatch(() =>
        this.files.during(tool.pluginId, run, (current) =>
          running.proc.rpc(
            "tools/call",
            {
              name: tool.toolName,
              arguments: input,
              _meta: {
                "work-system/caller": { ...member, agent },
                "work-system/run": current,
              },
            },
            undefined,
            askInput?.({
              pluginId: tool.pluginId,
              displayName: running.catalog.metadata.displayName,
            }),
          ),
        ),
      );
    });
  }
}
