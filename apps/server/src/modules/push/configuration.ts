import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { PushDestination } from "@work-system/protocol/push";
import { z } from "zod";
import { appleProvider } from "./apple.ts";
import { firebaseProvider } from "./firebase.ts";
import type { PushTransport } from "./transport.ts";

const configSchema = z.strictObject({
  apns: z.array(z.unknown()).max(4).default([]),
  fcm: z.unknown().optional(),
});
const file = z.string().min(1);
const apple = z.strictObject({
  platform: z.enum(["iphone", "ipad"]),
  environment: z.enum(["sandbox", "production"]),
  topic: z
    .string()
    .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i)
    .max(255),
  privateKeyFile: file,
  certificateFile: file.optional(),
  teamId: z
    .string()
    .regex(/^[A-Z0-9]{10}$/)
    .optional(),
  keyId: z
    .string()
    .regex(/^[A-Z0-9]{10}$/)
    .optional(),
});
const android = z.strictObject({
  projectNumber: z.string().regex(/^[1-9]\d{0,19}$/),
  serviceAccountFile: file,
});
const service = z.object({
  type: z.literal("service_account"),
  project_id: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  client_email: z.email(),
  private_key: z.string(),
});
function slot(d: PushDestination) {
  return `${d.platform}-${d.environment}`;
}

export async function loadPushTransport(
  dataDir: string,
  path = process.env.WORK_SYSTEM_PUSH_CONFIG,
): Promise<PushTransport | undefined> {
  const filePath = path ? resolve(path) : join(dataDir, "push.json");
  const read = (name: string) =>
    readFile(resolve(dirname(filePath), name), "utf8");
  let config: z.output<typeof configSchema>;
  try {
    config = configSchema.parse(JSON.parse(await readFile(filePath, "utf8")));
  } catch (error) {
    if (
      path ||
      !(error instanceof Error && "code" in error && error.code === "ENOENT")
    )
      console.warn(
        "Push configuration could not be loaded. Device push is disabled.",
      );
    return;
  }
  const providers = new Map<string, ReturnType<typeof appleProvider>>();
  const expires = new Map<string, number>();
  for (const raw of config.apns) {
    try {
      const cfg = apple.parse(raw);
      if (providers.has(slot(cfg))) throw new Error();
      const key = await read(cfg.privateKeyFile);
      const privateKey = createPrivateKey(key);
      if (cfg.certificateFile && !cfg.teamId && !cfg.keyId) {
        const cert = await read(cfg.certificateFile);
        const leaf = new X509Certificate(cert);
        if (
          !leaf.checkPrivateKey(privateKey) ||
          Date.parse(leaf.validFrom) > Date.now() ||
          Date.parse(leaf.validTo) <= Date.now() ||
          !leaf.subject.split("\n").includes(`UID=${cfg.topic}`)
        )
          throw new Error();
        expires.set(slot(cfg), Date.parse(leaf.validTo));
        providers.set(
          slot(cfg),
          appleProvider(cfg.environment, cfg.topic, { cert, key }),
        );
      } else if (
        !cfg.certificateFile &&
        cfg.teamId &&
        cfg.keyId &&
        privateKey.asymmetricKeyType === "ec" &&
        privateKey.asymmetricKeyDetails?.namedCurve === "prime256v1"
      ) {
        providers.set(
          slot(cfg),
          appleProvider(cfg.environment, cfg.topic, {
            key: privateKey,
            teamId: cfg.teamId,
            keyId: cfg.keyId,
          }),
        );
      } else throw new Error();
    } catch {
      console.warn(
        "Skipped an invalid APNs destination. Check the app, environment and credentials.",
      );
    }
  }
  let projectNumber: string | undefined;
  if (config.fcm !== undefined) {
    try {
      const cfg = android.parse(config.fcm);
      const credentials = service.parse(
        JSON.parse(await read(cfg.serviceAccountFile)),
      );
      const key = createPrivateKey(credentials.private_key);
      if (key.asymmetricKeyType !== "rsa") throw new Error();
      const send = firebaseProvider(
        credentials.project_id,
        credentials.client_email,
        key,
      );
      projectNumber = cfg.projectNumber;
      providers.set("android-production", { send, close: () => {} });
    } catch {
      console.warn(
        "Skipped an invalid FCM destination. Check the project and service account.",
      );
    }
  }
  if (!providers.size) return;
  // Operators need a failure signal even when an OS alert is the only output.
  // Neither the response body nor a throwable is safe to put into logs.
  const warnings = new Map<string, number>();
  function warn(target: string, reason: string) {
    const key = `${target}:${reason}`;
    if ((warnings.get(key) ?? 0) > Date.now()) return;
    warnings.set(key, Date.now() + 60_000);
    console.warn(`Push delivery for ${target} is unavailable. ${reason}`);
  }
  function lookup(target: string) {
    const until = expires.get(target);
    if (until && until <= Date.now()) {
      warn(target, "Renew the APNs certificate and restart the server.");
      return;
    }
    return providers.get(target);
  }
  return {
    status(destination) {
      const available = !!lookup(slot(destination));
      return available && destination.platform === "android"
        ? { available, projectNumber }
        : { available };
    },
    async send(note, signal) {
      const target = slot(note);
      const provider = lookup(target);
      if (!provider) return { state: "drop" };
      try {
        const result = await provider.send(note, signal);
        if (result.state === "retry")
          warn(
            target,
            "Check provider credentials, connectivity and service limits. A retry is pending.",
          );
        else if (result.state === "drop")
          warn(
            target,
            "Check the app identifier, environment and registration.",
          );
        return result;
      } catch {
        if (!signal.aborted || signal.reason?.name === "TimeoutError")
          warn(target, "Check provider credentials and connectivity.");
        return { state: "retry" };
      }
    },
    close() {
      for (const p of providers.values()) p.close();
    },
  };
}
