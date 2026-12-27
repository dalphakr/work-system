import { lstat, realpath } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  appVisible,
  editorResponse,
  MemberInputs,
  PluginRuntimeError,
  type Tool,
  uiTemplates,
} from "@work-system/plugin-runtime";
import {
  pluginCommands as commands,
  pluginInputAnswer,
  pluginOpenInput,
  pluginOpenResult,
  pluginResourceInput,
  pluginToolInput,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { safePath } from "../projects.ts";
import { DevRegistry, type DevRelease } from "./dev-registry.ts";
import { DevWidgets } from "./dev-widgets.ts";
import type { DeviceTools } from "./device-tools.ts";
import { forbidden, missing, type PluginFileScope } from "./file-scope.ts";
import { duringViewCall } from "./run-files.ts";

type Open = z.output<typeof pluginOpenInput>;
type Bound = {
  input: Open;
  installed: boolean;
  document?: { uri: string; projectId: string; ref?: string };
  resource?: { uri: string; path?: string };
  release: DevRelease;
  caller: { id: string; name: string; email: string };
};
const allowTool = (input: Open, t: Tool) =>
  appVisible(t) &&
  (!(input.ref || input.attachmentId || input.entrypoint === "preview") ||
    z.object({ readOnlyHint: z.literal(true) }).safeParse(t.annotations)
      .success);

export class DevPlugins {
  readonly registry: DevRegistry;
  readonly widgets: DevWidgets;
  private readonly views = new Map<string, Bound>();
  // Input this device's plugin tools ask for over their views (07 PB-09).
  // Only the signed-in member opens views here.
  private readonly inputs = new MemberInputs();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly db: DatabaseSync;
  private readonly scope: PluginFileScope;
  private readonly deviceId: string;
  private readonly installed?: { tools: DeviceTools; deviceKey: string };
  private readonly workspace?: string;
  private readonly releaseLocal: (viewId: string) => void;
  constructor(
    db: DatabaseSync,
    scope: PluginFileScope,
    workspace: string | undefined,
    deviceId: string,
    releaseLocal: (viewId: string) => void,
    installed?: {
      tools: DeviceTools;
      deviceKey: string;
      onFileTypesChanged?: () => void;
    },
  ) {
    this.installed = installed;
    this.workspace = workspace;
    this.db = db;
    this.scope = scope;
    this.deviceId = deviceId;
    this.releaseLocal = releaseLocal;
    db.exec("CREATE TABLE IF NOT EXISTS dev_view_grants(id TEXT PRIMARY KEY)");
    for (const row of db.prepare("SELECT id FROM dev_view_grants").all())
      scope.close(String(row.id));
    this.registry = new DevRegistry(
      db,
      scope,
      workspace,
      (id) => {
        this.widgets.retire(id);
        for (const [view, b] of this.views)
          if (b.input.pluginId === id) this.close(view);
      },
      installed?.onFileTypesChanged,
    );
    this.widgets = new DevWidgets(this.registry);
    scope.installedQueryFile = (viewId, uri) => {
      const b = this.views.get(viewId);
      if (!b) return undefined;
      if (
        !b.installed ||
        !this.installed ||
        !b.document ||
        b.document.uri !== uri ||
        !this.workspace
      )
        throw forbidden();
      this.check(viewId, b);
      return {
        ...b.document,
        workspaceId: this.workspace,
        device: {
          deviceId: this.deviceId,
          deviceKey: this.installed.deviceKey,
        },
      };
    };
    scope.checkDevAccess = async (id) => {
      const b = this.views.get(id);
      if (b) await this.ready(id, b);
    };
  }
  private revoke(id: string) {
    const prior = this.closing.get(id);
    if (prior) return prior;
    const task = this.scope
      .post(commands.closeView.name, { viewId: id })
      .then((value) => {
        commands.closeView.output.parse(value);
        if (!this.scope.signal.aborted)
          this.db.prepare("DELETE FROM dev_view_grants WHERE id=?").run(id);
      })
      .finally(() => this.closing.delete(id));
    this.closing.set(id, task);
    return task;
  }
  close(id: string) {
    if (!this.views.delete(id)) return;
    this.inputs.cancel(
      ({ target }) => "viewId" in target && target.viewId === id,
    );
    this.releaseLocal(id);
    void this.revoke(id).catch(() => {});
  }
  async closeAndWait(id: string) {
    this.close(id);
    if (this.db.prepare("SELECT 1 FROM dev_view_grants WHERE id=?").get(id))
      await this.revoke(id);
  }
  private async drain() {
    for (const row of this.db.prepare("SELECT id FROM dev_view_grants").all()) {
      const id = String(row.id);
      if (!this.views.has(id)) await this.revoke(id).catch(() => {});
    }
  }
  shutdown() {
    for (const id of this.views.keys()) this.close(id);
    this.registry.shutdown();
  }
  private check(id: string, b: Bound) {
    this.scope.check(id);
    if (this.views.get(id) !== b) throw forbidden();
    if (!b.installed) this.registry.check(b.input.pluginId, b.release);
  }
  private async ready(id: string, b: Bound) {
    this.check(id, b);
    if (b.installed) {
      const state = await this.installed?.tools.status(b.input.pluginId);
      if (!state?.allowed)
        throw new LocalError(
          "consent_required",
          "Open the plugin and allow its current command.",
          403,
        );
      if (state.missingEnv.length)
        throw new LocalError(
          "setup_required",
          "Set your values for this plugin.",
          409,
        );
    } else await this.registry.ready(b.input.pluginId);
    const status = commands.viewStatus.output.parse(
      await this.scope.post(commands.viewStatus.name, { viewId: id }),
    );
    if (status.state !== "active") throw forbidden();
    this.check(id, b);
  }
  // 04 15-6, 07 CF-24: a screen's tool call names its custom file. The
  // callId lets the sandboxed server run SQL on it through the host.
  private callTool<T>(
    pluginId: string,
    viewId: string,
    b: Bound,
    call: (meta: Record<string, unknown>) => Promise<T>,
  ) {
    const caller = { "work-system/caller": b.caller };
    const resource = b.resource;
    if (!resource) return call(caller);
    return duringViewCall({ pluginId, viewId, scope: this.scope }, (callId) =>
      call({ ...caller, "openai/resource": { ...resource, callId } }),
    );
  }
  private async checkLocalHead(input: Open) {
    if (
      !this.installed ||
      !input.projectId ||
      !input.ref ||
      input.refOrigin?.kind !== "local-head" ||
      input.fileSource !== "local"
    )
      throw forbidden();
    const { project, me } = await this.registry.access(input.projectId);
    await this.scope.pinnedCopy(
      input.projectId,
      me.workspace.id,
      input.ref,
      project.repository,
    );
    this.scope.signal.throwIfAborted();
    return { deviceId: this.deviceId, deviceKey: this.installed.deviceKey };
  }
  private async bind(input: Open, releaseId?: string) {
    const headDevice =
      input.refOrigin?.kind === "local-head"
        ? await this.checkLocalHead(input)
        : undefined;
    const id = input.pluginId;
    if (releaseId) {
      if (!this.installed || !this.workspace) throw forbidden();
      const release = await this.installed.tools.viewRelease(id, releaseId);
      const grant = commands.bindDeviceView.output.parse(
        await this.scope.post(commands.bindDeviceView.name, {
          ...input,
          releaseId,
          deviceId: this.deviceId,
          deviceKey: this.installed.deviceKey,
        }),
      );
      return {
        grant,
        release,
        member: release.member,
        workspaceId: this.workspace,
      };
    }
    const r = this.registry.entries.get(id);
    if (!r) throw missing();
    const release = await this.registry.ready(id);
    const { me } = await this.registry.access(r.projectId);
    this.registry.check(id, release);
    const grant = commands.bindDevView.output.parse(
      await this.scope.post(commands.bindDevView.name, {
        ...input,
        releaseId: release.releaseId,
        deviceId: this.deviceId,
        fileTypes: release.catalog.metadata.fileTypes,
        ...(headDevice && { headDevice }),
      }),
    );
    return { grant, release, member: me.member, workspaceId: me.workspace.id };
  }
  private async open(raw: unknown) {
    const { releaseId, cachedEditor, ...input } = pluginOpenInput
      .extend({ releaseId: z.uuid().optional() })
      .parse(raw);
    const id = input.pluginId;
    const { grant, release, member, workspaceId } = await this.bind(
      input,
      releaseId,
    );
    const { viewId, hostContext } = grant;
    const b: Bound = { input, release, caller: member, installed: !!releaseId };
    try {
      this.scope.signal.throwIfAborted();
      if (!b.installed) this.registry.check(id, release);
      this.db.prepare("INSERT INTO dev_view_grants VALUES(?)").run(viewId);
      this.views.set(viewId, b);
      if (
        hostContext.member.id !== member.id ||
        hostContext.workspace.id !== workspaceId
      )
        throw forbidden();
      const file = hostContext.file;
      const ext =
        file && /^.+\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
      const entry = release.catalog.metadata.entrypoints.find(
        (e) =>
          e.type === input.entrypoint &&
          (!file || (ext && e.extensions.includes(ext))),
      );
      if (!entry) throw missing();
      // 07 PB-08: a requestModal view shows another template of the same
      // plugin without calling the entrypoint tool again.
      const template = input.modal?.template ?? entry.resourceUri;
      if (
        template !== entry.resourceUri &&
        (entry.screen || !uiTemplates(release.catalog.tools).has(template))
      )
        throw missing();
      let localResourcePath: string | undefined;
      if (
        file &&
        "projectId" in file &&
        input.fileSource === "local" &&
        !input.ref
      ) {
        const { root } = await this.scope.projects.resolve(file.projectId);
        const path = safePath(root, file.path);
        if ((await realpath(path).catch(() => null)) !== path) throw missing();
        const info = await lstat(path);
        const ft = release.catalog.metadata.fileTypes.find(
          (t) =>
            t.extension === ext &&
            (info.isFile()
              ? t.kind === "file"
              : info.isDirectory() && t.kind === "folder"),
        );
        if (!ft) throw missing();
        for (const required of ft.required) {
          const child = safePath(path, required);
          if ((await realpath(child).catch(() => null)) !== child)
            throw missing();
        }
        localResourcePath = path;
      }
      // 04 15-6, 07 CF-24: device/dev screen tool calls include openai/resource
      // with the file URI and local working copy path (omitted for pinned refs).
      if (file) {
        b.resource = {
          uri: file.resourceUri,
          ...(localResourcePath && !input.ref && { path: localResourcePath }),
        };
      }
      const args = file
        ? {
            file: {
              name: file.name,
              resourceUri: file.resourceUri,
              ...(input.lines && { lines: input.lines }),
              ...(input.heading && { heading: input.heading }),
              ...(input.block && { block: input.block }),
              ...(input.page && { page: input.page }),
            },
            ...(input.size && { size: input.size }),
          }
        : {};
      await this.ready(viewId, b);
      let result: Record<string, unknown> | null = null;
      let screen: Pick<z.output<typeof pluginOpenResult>, "resource" | "csp">;
      if (entry.screen) {
        const bytes = release.bundle.content.get(entry.screen.path);
        if (!bytes) throw missing();
        screen = {
          resource: {
            uri: entry.resourceUri,
            mimeType: "text/html;profile=mcp-app",
            text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          },
          csp: entry.screen.csp,
        };
      } else {
        const proc =
          b.installed && this.installed
            ? (await this.installed.tools.viewRelease(id, release.releaseId))
                .proc
            : await this.registry.process(id, release);
        await this.ready(viewId, b);
        const tool = release.catalog.tools.find(
          (t) => t.name === entry.toolName,
        );
        if (!input.modal && tool && allowTool(input, tool)) {
          result = await this.callTool(id, viewId, b, (meta) =>
            proc.rpc("tools/call", {
              name: tool.name,
              arguments: args,
              _meta: meta,
            }),
          );
          if (result.isError)
            throw new LocalError(
              "plugin_unavailable",
              "The plugin could not open this view.",
              502,
            );
          this.check(viewId, b);
        }
        screen = await proc.ui(template, b.caller);
      }
      await this.ready(viewId, b);
      if (
        file &&
        "projectId" in file &&
        input.entrypoint === "file" &&
        input.fileSource === "local" &&
        (ext === "md" || ext === "markdown")
      )
        b.document = {
          uri: file.resourceUri,
          projectId: file.projectId,
          ref: input.ref,
        };
      return {
        ...editorResponse(
          pluginOpenResult.parse({
            viewId,
            pluginId: id,
            releaseId: release.releaseId,
            entrypoint: entry.type,
            header: entry.header,
            toolName: entry.toolName,
            input: input.modal ? { ...input.modal.params, ...args } : args,
            result,
            ...screen,
            hostContext,
          }),
          cachedEditor,
        ),
        hostViewId: viewId,
        deviceId: this.deviceId,
      };
    } catch (e) {
      if (this.views.has(viewId)) this.close(viewId);
      else
        await this.scope
          .post(commands.closeView.name, { viewId })
          .catch(() => {});
      throw e;
    }
  }
  async command(name: string, input: unknown) {
    try {
      if (name === "local.plugin.listDevWidgets")
        return await this.widgets.list(input);
      if (name === "local.plugin.openDevWidget")
        return await this.widgets.open(input);
      if (name === "local.plugin.unloadDev") {
        const { pluginId } = z.object({ pluginId: z.uuid() }).parse(input);
        const result = this.registry.unload(input);
        this.db
          .prepare("DELETE FROM dev_agent_consent WHERE plugin_id=?")
          .run(pluginId);
        await this.drain();
        return result;
      }
      if (name === "local.plugin.loadDev")
        return await this.registry.load(input);
      if (name === "local.plugin.fileTypeIcon")
        return await this.registry.fileTypeIcon(input);
      if (name === "local.plugin.listDev") {
        await this.drain();
        return await this.registry.list(input);
      }
      if (name === "local.plugin.openServerHead") {
        const request = pluginOpenInput.parse(input);
        const headDevice = await this.checkLocalHead(request);
        return commands.open.output.parse(
          await this.scope.post(commands.open.name, { ...request, headDevice }),
        );
      }
      if (name === "local.plugin.open") return await this.open(input);
      if (name === "local.plugin.inputRequests") {
        const target = commands.inputRequests.input.parse(input);
        return { requests: this.inputs.list("member", target) };
      }
      if (name === "local.plugin.answerInput") {
        const answer = pluginInputAnswer.parse(input);
        const outcome = this.inputs.answer(
          "member",
          answer.requestId,
          answer.action,
          answer.content,
        );
        if (outcome === "missing")
          throw new LocalError(
            "not_found",
            "This request is no longer waiting for an answer.",
            404,
          );
        if (outcome !== "answered")
          throw new LocalError(
            "invalid_input",
            outcome.message,
            400,
            undefined,
            undefined,
            {
              inputIssues: [
                { path: `content.${outcome.field}`, message: outcome.message },
              ],
            },
          );
        return { ok: true };
      }
      const request =
        name === "local.plugin.callTool"
          ? pluginToolInput.parse(input)
          : pluginResourceInput.parse(input);
      const b = this.views.get(request.viewId);
      if (!b) throw forbidden();
      await this.ready(request.viewId, b);
      const active =
        b.installed && this.installed
          ? await this.installed.tools.viewRelease(b.input.pluginId)
          : undefined;
      const process =
        active?.proc ??
        (await this.registry.process(b.input.pluginId, b.release));
      await this.ready(request.viewId, b);
      let result: Record<string, unknown>;
      if ("name" in request) {
        const tool = b.release.catalog.tools.find(
          (t) => t.name === request.name,
        );
        if (!tool || !allowTool(b.input, tool)) throw forbidden();
        if (active) {
          const updated = active.catalog.tools.find(
            (t) => t.name === tool.name,
          );
          if (
            !updated ||
            !isDeepStrictEqual(updated.inputSchema, tool.inputSchema)
          )
            throw new LocalError(
              "release_changed",
              "Reload the updated plugin.",
              409,
            );
          if (!allowTool(b.input, updated)) throw forbidden();
        }
        // The tool can ask for the member's input over this view (07 PB-09).
        const asking = this.inputs.ask(
          "member",
          { viewId: request.viewId },
          {
            pluginId: b.input.pluginId,
            displayName: b.release.catalog.metadata.displayName,
          },
        );
        try {
          result = await this.callTool(
            b.input.pluginId,
            request.viewId,
            b,
            (meta) =>
              process.rpc(
                "tools/call",
                {
                  name: request.name,
                  arguments: request.arguments,
                  _meta: meta,
                },
                undefined,
                asking.onRequest,
              ),
          );
        } finally {
          asking.end();
        }
      } else {
        if (/^(ws-file|attachment):/i.test(request.uri) || b.input.attachmentId)
          throw forbidden();
        if (active && active.releaseId !== b.release.releaseId)
          throw new LocalError(
            "release_changed",
            "Reload the updated plugin.",
            409,
          );
        result = await process.resource(request.uri, b.caller);
      }
      await this.ready(request.viewId, b);
      return result;
    } catch (e) {
      if (e instanceof PluginRuntimeError)
        throw new LocalError(
          e.code,
          e.message,
          e.code === "invalid_plugin" ? 400 : 502,
        );
      throw e;
    }
  }
}
