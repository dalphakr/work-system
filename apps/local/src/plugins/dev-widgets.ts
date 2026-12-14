import { canonicalJson } from "@work-system/protocol/canonical-json";
import type {
  offeredTool,
  pluginCommands,
} from "@work-system/protocol/plugins";
import { pluginToolAnnotations } from "@work-system/protocol/plugins";
import { z } from "zod";
import { postId } from "../post-id.ts";
import type { Run } from "../private-store.ts";
import { hash } from "../projects.ts";
import { modelToolName } from "../run-widgets.ts";
import type { DevRegistry, DevRelease } from "./dev-registry.ts";
import { disconnected } from "./device-cache.ts";
import type { DeviceTools } from "./device-tools.ts";
import { forbidden, missing } from "./file-scope.ts";
import { modelResource, toolProposal } from "./tool-proposal.ts";

type Tool = z.output<typeof offeredTool>;
type Result = z.output<typeof pluginCommands.createResult.input>["result"];
type Payload = Parameters<DeviceTools["preview"]>[1];
type Widget = {
  id: string;
  run: Pick<Run, "id" | "threadId" | "answerId">;
  ordinal: number;
  tool: Tool;
  input: Payload;
  result: Result;
};
const keyOf = (runId: string, tool: Tool) =>
  JSON.stringify([runId, tool.pluginId, tool.toolName]);
const address = z.object({ threadId: z.uuid(), answerId: z.uuid() });
const describe = ({ id, tool }: Widget) => ({
  id,
  pluginId: tool.pluginId,
  releaseId: tool.releaseId,
  pluginName: tool.pluginName,
  toolName: tool.toolName,
  resource: tool.resource,
});

// Each instance belongs to one bound member, workspace registration and device.
// Only the command consent survives a restart. No widget value or ID goes through SQLite.
export class DevWidgets implements Pick<DeviceTools, "preview" | "invoke"> {
  readonly registry: DevRegistry;
  private readonly rows = new Map<string, Widget>();
  private readonly listeners = new Set<(id: string) => void>();
  onRetire(listener: (id: string) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  constructor(registry: DevRegistry) {
    this.registry = registry;
    registry.db.exec(
      "CREATE TABLE IF NOT EXISTS dev_agent_consent(plugin_id TEXT PRIMARY KEY,signature TEXT NOT NULL)",
    );
  }
  retire(id: string) {
    for (const listener of this.listeners) listener(id);
    for (const [key, row] of this.rows)
      if (row.tool.pluginId === id) this.rows.delete(key);
  }
  private consent(id: string, release: DevRelease) {
    const server = release.bundle.server;
    if (!server) throw missing();
    const { command, args, cwd } = server;
    // Consent covers what runs and where (P-147). Code-only reloads keep it.
    const signature = hash(canonicalJson([command, args, cwd]));
    const db = this.registry.db;
    const granted = db
      .prepare("SELECT signature FROM dev_agent_consent WHERE plugin_id=?")
      .get(id)?.signature;
    let allowed = granted === signature;
    // Consent given before P-147 signed only the command and arguments. It carries over when the
    // plugin runs from the package root; a declared folder is asked about once.
    if (!allowed && !cwd && granted === hash(canonicalJson([command, args]))) {
      db.prepare(
        "UPDATE dev_agent_consent SET signature=? WHERE plugin_id=?",
      ).run(signature, id);
      allowed = true;
    }
    if (!allowed)
      db.prepare("DELETE FROM dev_agent_consent WHERE plugin_id=?").run(id);
    return { signature, allowed, server };
  }
  async status(id: string, allowRelease?: string) {
    const release = await this.registry.ready(id);
    this.registry.check(id, release);
    const { signature, allowed, server } = this.consent(id, release);
    if (allowRelease && allowRelease !== release.releaseId) throw forbidden();
    if (allowRelease)
      this.registry.db
        .prepare("INSERT OR REPLACE INTO dev_agent_consent VALUES(?,?)")
        .run(id, signature);
    return {
      pluginId: id,
      releaseId: release.releaseId,
      pluginName: release.catalog.metadata.name,
      source: "project",
      addedBy: this.registry.scope.member,
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      allowed: !!allowRelease || allowed,
      missingEnv: [],
    };
  }
  async offers() {
    const tools = new Map<string, Tool>();
    for (const { plugin_id } of this.registry.db
      .prepare("SELECT plugin_id FROM dev_agent_consent")
      .all()) {
      const id = String(plugin_id);
      try {
        const release = await this.registry.ready(id, true);
        this.registry.check(id, release);
        if (!this.consent(id, release).allowed) continue;
        for (const t of release.catalog.tools) {
          const resource = modelResource(t);
          if (resource === undefined) continue;
          const annotations = pluginToolAnnotations.safeParse(
            t.annotations,
          ).data;
          const tool: Tool = {
            pluginId: id,
            pluginName: release.catalog.metadata.name,
            releaseId: release.releaseId,
            toolName: t.name,
            resource,
            runOn: "device",
            inputSchema: t.inputSchema,
            description: t.description,
            ...(annotations && { annotations }),
          };
          tools.set(modelToolName(tool), tool);
        }
      } catch {
        this.registry.scope.signal.throwIfAborted();
      }
    }
    return tools;
  }
  private async current(tool: Tool) {
    const release = await this.registry.ready(tool.pluginId, true);
    this.registry.check(tool.pluginId, release);
    const member = this.registry.entries.get(tool.pluginId)?.verified?.me
      .member;
    if (
      !member ||
      release.releaseId !== tool.releaseId ||
      !this.consent(tool.pluginId, release).allowed
    )
      throw missing();
    return { release, member };
  }
  async preview(tool: Tool, input: Payload) {
    const { release } = await this.current(tool);
    return toolProposal(tool, input, release.catalog);
  }
  async invoke(
    ...[
      tool,
      input,
      inputHash,
      agent,
      run,
      signal,
      dispatch,
      askInput,
    ]: Parameters<DeviceTools["invoke"]>
  ) {
    const { release, member } = await this.current(tool);
    if (toolProposal(tool, input, release.catalog).inputHash !== inputHash)
      throw forbidden();
    const proc = await this.registry.process(tool.pluginId, release);
    signal.throwIfAborted();
    this.registry.check(tool.pluginId, release);
    const result = await dispatch(() =>
      this.registry.runFiles.during(tool.pluginId, run, (current) =>
        proc.rpc(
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
            displayName: release.catalog.metadata.displayName,
          }),
        ),
      ),
    );
    signal.throwIfAborted();
    this.registry.check(tool.pluginId, release);
    return result;
  }
  record(
    run: Run,
    tool: Tool,
    ordinal: number,
    input: Payload,
    result: Result,
  ) {
    if (!tool.resource) return;
    this.registry.checkTemplate(tool.pluginId, tool.releaseId);
    const key = keyOf(run.id, tool);
    const prior = this.rows.get(key);
    if (!prior || prior.ordinal < ordinal)
      this.rows.set(key, {
        id: postId(),
        run: { id: run.id, threadId: run.threadId, answerId: run.answerId },
        ordinal,
        tool,
        input,
        result,
      });
  }
  private async visible(w: Widget) {
    const { id, threadId, answerId } = w.run;
    const current = () =>
      this.registry.db
        .prepare(
          "SELECT d.bound FROM run_delivery d JOIN runs r ON r.id=d.run_id JOIN threads t ON t.id=r.thread_id WHERE d.run_id=? AND t.id=? AND d.answer_id=? AND d.retired=0 AND d.rejection IS NULL",
        )
        .get(id, threadId, answerId);
    const key = keyOf(id, w.tool);
    const row = current();
    if (!row) {
      this.rows.delete(key);
      throw missing();
    }
    if (row.bound === 1) {
      try {
        const response = await this.registry.scope.post("thread.get", {
          threadId: answerId,
        });
        if (
          z
            .object({ thread: z.object({ id: z.literal(answerId) }) })
            .safeParse(response).success === false
        )
          throw missing();
      } catch (e) {
        if (!disconnected(e)) {
          if (this.rows.get(key) === w) this.rows.delete(key);
          throw missing();
        }
      }
    }
    const live = await this.current(w.tool);
    if (!current() || this.rows.get(key) !== w) throw missing();
    return live;
  }
  async list(input: unknown) {
    const { threadId, answerId } = address.parse(input);
    const widgets = [];
    for (const w of this.rows.values()) {
      if (w.run.threadId !== threadId || w.run.answerId !== answerId) continue;
      try {
        await this.visible(w);
        widgets.push(describe(w));
      } catch {
        this.registry.scope.signal.throwIfAborted();
      }
    }
    return { widgets };
  }
  async open(input: unknown) {
    const { threadId, answerId, id } = address
      .extend({ id: z.uuid() })
      .parse(input);
    const w = [...this.rows.values()].find(
      (w) =>
        w.run.threadId === threadId &&
        w.run.answerId === answerId &&
        w.id === id,
    );
    if (!w?.tool.resource) throw missing();
    try {
      const { release, member } = await this.visible(w);
      const proc = await this.registry.process(w.tool.pluginId, release);
      this.registry.check(w.tool.pluginId, release);
      const ui = await proc.ui(w.tool.resource, member);
      await this.visible(w);
      return { ...describe(w), ...ui, input: w.input, result: w.result };
    } catch {
      throw missing();
    }
  }
}
