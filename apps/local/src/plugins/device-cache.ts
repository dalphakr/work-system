import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  offeredTool,
  pluginCommands,
  toolCatalogProof,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { LocalError } from "../http.ts";
import { keychain } from "../models/keychain.ts";
import type { RunOffer } from "../run-widgets.ts";

const release = pluginCommands.deviceRuntime.output.omit({
  downloadUrl: true,
  env: true,
});
export const deviceMember = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});
type Detail = {
  release: z.output<typeof pluginCommands.deviceRuntime.output>;
  member: z.output<typeof deviceMember>;
};
const stored = z.object({
  release,
  member: deviceMember,
  encrypted: z.string().nullable(),
  keys: z.array(z.string()),
});
const snapshot = z.object({
  proof: toolCatalogProof,
  tools: z.array(offeredTool),
});
export type WrappingKey = (
  op: "save" | "read",
  id: string,
  value?: string,
) => Promise<string | null>;
const networkErrors = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
export function disconnected(error: unknown) {
  if (
    error instanceof TypeError &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause
  )
    return networkErrors.has(String(error.cause.code));
  return (
    (error instanceof Error && error.name === "TimeoutError") ||
    (error instanceof LocalError && [502, 503, 504].includes(error.status))
  );
}
export class DeviceCache {
  private readonly db: DatabaseSync;
  private readonly id: string;
  private readonly vault: WrappingKey;
  private readonly saved = new Map<string, string>();
  private key?: Promise<Buffer | null>;
  constructor(
    db: DatabaseSync,
    id: string,
    vault: WrappingKey = (op, id, v) =>
      keychain(op, id, v, "Work System device plugin cache"),
  ) {
    this.db = db;
    this.id = id;
    this.vault = vault;
    db.exec(`CREATE TABLE IF NOT EXISTS device_plugin_offline(plugin_id TEXT PRIMARY KEY,release_id TEXT NOT NULL,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device_tool_catalog(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);`);
  }
  private async wrappingKey(create: boolean) {
    if (!this.key)
      this.key = (async () => {
        let value = await this.vault("read", this.id);
        if (!value && create) {
          value = randomBytes(32).toString("hex");
          await this.vault("save", this.id, value);
        }
        return value && /^[a-f0-9]{64}$/.test(value)
          ? Buffer.from(value, "hex")
          : null;
      })().catch(() => null);
    const secret = await this.key;
    if (!secret) this.key = undefined;
    return secret;
  }
  async remember({ release: runtime, member }: Detail, signal: AbortSignal) {
    const pub = release.parse(runtime),
      keys = Object.keys(runtime.env);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([pub, member, runtime.env]))
      .digest("hex");
    if (this.saved.get(pub.pluginId) === fingerprint) return;
    let encrypted: string | null = null;
    if (keys.length) {
      const key = await this.wrappingKey(true);
      if (key) {
        const iv = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(
          Buffer.from(
            JSON.stringify([this.id, pub.pluginId, pub.releaseId, member.id]),
          ),
        );
        const bytes = Buffer.concat([
          cipher.update(JSON.stringify(runtime.env), "utf8"),
          cipher.final(),
        ]);
        encrypted = Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString(
          "base64",
        );
      }
    }
    signal.throwIfAborted();
    this.db
      .prepare("INSERT OR REPLACE INTO device_plugin_offline VALUES(?,?,?)")
      .run(
        pub.pluginId,
        pub.releaseId,
        JSON.stringify({ release: pub, member, encrypted, keys }),
      );
    if (!keys.length || encrypted) this.saved.set(pub.pluginId, fingerprint);
  }
  async get(id: string, signal: AbortSignal): Promise<Detail | undefined> {
    const row = this.db
      .prepare(`SELECT o.data FROM device_plugin_offline o JOIN device_plugin_packages p USING(plugin_id,release_id)
      JOIN device_plugin_consent c USING(plugin_id) WHERE o.plugin_id=? AND p.reported=1`)
      .get(id);
    if (!row) return;
    const {
      release: pub,
      member,
      encrypted,
      keys,
    } = stored.parse(JSON.parse(String(row.data)));
    let env: Record<string, string> = {};
    if (encrypted) {
      const key = await this.wrappingKey(false);
      signal.throwIfAborted();
      if (key) {
        const buf = Buffer.from(encrypted, "base64");
        const cipher = createDecipheriv(
          "aes-256-gcm",
          key,
          buf.subarray(0, 12),
        );
        cipher.setAAD(
          Buffer.from(JSON.stringify([this.id, id, pub.releaseId, member.id])),
        );
        cipher.setAuthTag(buf.subarray(12, 28));
        env = releaseEnv.parse(
          JSON.parse(
            Buffer.concat([
              cipher.update(buf.subarray(28)),
              cipher.final(),
            ]).toString(),
          ),
        );
      }
    }
    return {
      release: {
        ...pub,
        downloadUrl: "",
        env,
        missingEnv: [
          ...new Set([...pub.missingEnv, ...keys.filter((k) => !env[k])]),
        ],
      },
      member,
    };
  }
  hasTools() {
    return !!this.db.prepare("SELECT 1 FROM device_tool_catalog LIMIT 1").get();
  }
  catalog(offer: RunOffer) {
    const tools = offer.tools.filter((t) => t.runOn === "device");
    if (tools.length)
      this.db
        .prepare("INSERT OR REPLACE INTO device_tool_catalog VALUES(1,?)")
        .run(JSON.stringify({ ...offer, tools }));
    else this.db.exec("DELETE FROM device_tool_catalog");
  }
  observe(id: string, releaseId: string) {
    const cleared = this.db
      .prepare(
        "DELETE FROM device_plugin_offline WHERE plugin_id=? AND release_id<>?",
      )
      .run(id, releaseId);
    if (cleared.changes) this.saved.delete(id);
  }
  forget(pluginId?: string) {
    if (pluginId) {
      this.saved.delete(pluginId);
      this.db
        .prepare("DELETE FROM device_plugin_offline WHERE plugin_id=?")
        .run(pluginId);
      return;
    }
    this.saved.clear();
    this.db.exec(
      "DELETE FROM device_plugin_offline; DELETE FROM device_tool_catalog",
    );
  }
  last(devNames: ReadonlySet<string>): RunOffer | undefined {
    const row = this.db
      .prepare("SELECT data FROM device_tool_catalog WHERE id=1")
      .get();
    if (!row) return;
    const offer = snapshot.parse(JSON.parse(String(row.data)));
    if (offer.proof.deviceId !== this.id) return;
    const valid =
      this.db.prepare(`SELECT 1 FROM device_plugin_offline o JOIN device_plugin_packages p USING(plugin_id,release_id)
      JOIN device_plugin_consent c USING(plugin_id) WHERE o.plugin_id=? AND o.release_id=? AND p.reported=1`);
    return {
      ...offer,
      tools: offer.tools.filter(
        (t) =>
          !devNames.has(t.pluginName) && valid.get(t.pluginId, t.releaseId),
      ),
    };
  }
}
const releaseEnv = z.record(z.string(), z.string());
