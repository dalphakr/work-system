import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { deriveSecretKey, type SealedPurpose } from "./secret-key.ts";

const version = "v2";

export function encrypt(value: string, secret: string, purpose: SealedPurpose) {
  const iv = randomBytes(12),
    cipher = createCipheriv(
      "aes-256-gcm",
      deriveSecretKey(secret, purpose),
      iv,
    );
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    version,
    ...[iv, cipher.getAuthTag(), encrypted].map((v) => v.toString("base64url")),
  ].join(".");
}
export function decrypt(value: string, secret: string, purpose: SealedPurpose) {
  const parts = value.split(".");
  let key: Buffer;
  let iv: string | undefined;
  let tag: string | undefined;
  let data: string | undefined;
  let aad: Buffer | undefined;
  if (parts.length === 4 && parts[0] === version) {
    [, iv, tag, data] = parts;
    key = deriveSecretKey(secret, purpose);
    aad = Buffer.from(purpose, "utf8");
  } else if (parts.length === 3) {
    [iv, tag, data] = parts;
    key = Buffer.from(secret, "hex");
  } else {
    throw new Error("Invalid stored credential");
  }
  if (!iv || !tag || data === undefined)
    throw new Error("Invalid stored credential");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(iv, "base64url"),
  );
  if (aad) cipher.setAAD(aad);
  cipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    cipher.update(Buffer.from(data, "base64url")),
    cipher.final(),
  ]).toString();
}
