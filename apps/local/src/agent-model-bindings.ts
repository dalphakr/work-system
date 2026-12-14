import type { DatabaseSync } from "node:sqlite";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import { serverCodexCommands } from "@work-system/protocol/server-codex";
import { z } from "zod";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";
import { hash } from "./projects.ts";

const harness = z.enum(["codex", "claude", "work-system"]);
const modelIds = z.array(z.string().min(1).max(256)).max(256);
const binding = z.object({
  expectedWorkspaceId: z.string().min(1),
  expectedMemberId: z.string().min(1),
  connectionId: z.string().min(1),
  harness,
  aiModelId: z.uuid(),
  modelIds,
  expectedAccountEmail: z.string().min(1).optional(),
});
type Harness = z.output<typeof harness>;
type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;
export function subscriptionAccount(email?: string | null) {
  const value = email?.trim().toLowerCase();
  return value ? hash(value) : undefined;
}
const changed = () =>
  new LocalError(
    "subscription_changed",
    "Check the signed-in subscription again.",
    409,
  );
export class ModelBindings {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS agent_model_bindings(connection_id TEXT NOT NULL,model_id TEXT NOT NULL,account TEXT NOT NULL,enabled TEXT NOT NULL,PRIMARY KEY(connection_id,model_id))",
    );
  }
  list(connectionId: string, email?: string | null) {
    const account = subscriptionAccount(email);
    if (!account) return [];
    return this.db
      .prepare(
        "SELECT model_id,enabled FROM agent_model_bindings WHERE connection_id=? AND account=? ORDER BY rowid",
      )
      .all(connectionId, account)
      .map((r) => ({
        aiModelId: String(r.model_id),
        modelIds: modelIds.parse(JSON.parse(String(r.enabled))),
      }));
  }
  has(connectionId: string, aiModelId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM agent_model_bindings WHERE connection_id=? AND model_id=?",
      )
      .get(connectionId, aiModelId);
  }
  require(
    connectionId: string,
    email: string | null | undefined,
    aiModelId: string,
    model: string | null,
  ) {
    const entry = this.list(connectionId, email).find(
      (b) => b.aiModelId === aiModelId && model && b.modelIds.includes(model),
    );
    if (!entry) throw changed();
    return entry;
  }
  async bind(
    raw: unknown,
    owner: string,
    connection: (h: Harness) => string,
    inspect: (h: Harness) => Promise<{
      state: string;
      account?: { email?: string | null } | null;
      models: { model: string }[];
    }>,
    call?: Call,
  ) {
    const p = binding.parse(raw);
    if (
      p.expectedMemberId !== owner ||
      p.connectionId !== connection(p.harness)
    )
      throw changed();
    if (!p.modelIds.length) {
      this.db
        .prepare(
          "DELETE FROM agent_model_bindings WHERE connection_id=? AND model_id=?",
        )
        .run(p.connectionId, p.aiModelId);
      return { ok: true };
    }
    if (!call)
      throw new LocalError(
        "offline",
        "Connect to the workspace to bind this model.",
        409,
      );
    const observed = await inspect(p.harness);
    const account = subscriptionAccount(observed.account?.email);
    if (
      observed.state !== "ready" ||
      !account ||
      (p.expectedAccountEmail &&
        account !== subscriptionAccount(p.expectedAccountEmail))
    )
      throw changed();
    const { models } = aiModelCommands.list.output.parse(
      await call(aiModelCommands.list.name, {}),
    );
    const row = models.find(
      (r) =>
        r.id === p.aiModelId &&
        r.ownerId === owner &&
        r.method === "subscription" &&
        r.provider === (p.harness === "claude" ? "claude" : "chatgpt"),
    );
    if (
      !row ||
      !p.modelIds.every(
        (id) =>
          row.models.some((m) => m.enabled && m.modelId === id) &&
          observed.models.some((m) => m.model === id),
      )
    )
      throw new LocalError(
        "model_unavailable",
        "Choose an enabled model from this subscription.",
        409,
      );
    if (row.scope === "workspace") {
      const cmd = serverCodexCommands.status;
      const status = cmd.output.parse(
        await call(cmd.name, { aiModelId: row.id }),
      );
      if (
        status.state !== "signed_in" ||
        status.aiModelId !== row.id ||
        subscriptionAccount(status.accountEmail) !== account
      )
        throw changed();
    }
    checkSession();
    const saved = this.db
      .prepare(
        "INSERT INTO agent_model_bindings(connection_id,model_id,account,enabled) VALUES(?,?,?,?) ON CONFLICT(connection_id,model_id) DO UPDATE SET enabled=excluded.enabled WHERE account=excluded.account",
      )
      .run(
        p.connectionId,
        p.aiModelId,
        account,
        JSON.stringify([...new Set(p.modelIds)]),
      );
    if (!saved.changes) throw changed();
    return { ok: true };
  }
}
