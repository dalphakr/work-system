import { hkdfSync } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { installationSecret } from "@work-system/db/connection";

export type SealedPurpose =
  | "external-rdb-credentials"
  | "push-device-token"
  | "model-credentials"
  | "transcription-receipt"
  | "github-webhook-secret"
  | "github-secrets"
  | "cloud-agent-event-secret";

export type KeyPurpose =
  | SealedPurpose
  | "transcription-stop"
  | "invitation-token"
  | "agent-retry-delegation"
  | "agent-result-sync"
  | "physical-row-edit"
  | "data-change-recording"
  | "pr-insert-conflict-target"
  | "agent-confirm-token"
  | "agent-personal-subscription";

const hkdfSalt = Buffer.from("work-system:auth.secret:hkdf:v1", "utf8");
const cachedSecrets = new Map<string, Promise<string>>();

export function deriveSecretKey(secret: string, purpose: KeyPurpose): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      hkdfSalt,
      Buffer.from(`work-system:${purpose}:v1`, "utf8"),
      32,
    ),
  );
}

export function authSecret(
  dir = resolve(
    process.env.WORK_SYSTEM_DATA_DIR ?? join(homedir(), ".work-system"),
  ),
) {
  let pending = cachedSecrets.get(dir);
  if (!pending) {
    pending = installationSecret(dir, "auth.secret").catch((error) => {
      cachedSecrets.delete(dir);
      throw error;
    });
    cachedSecrets.set(dir, pending);
  }
  return pending;
}
