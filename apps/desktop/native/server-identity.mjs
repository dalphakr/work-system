import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { remoteCommand, validWorkspaceName } from "./registrations.mjs";

const identityPath = "/.well-known/work-system/identity";
const proofPath = "/.well-known/work-system/identity/proof";
const proofPrefix = "work-system/address/v1";
const fingerprintPattern = /^[a-f0-9]{64}$/;
const schemePattern = /^[a-z][a-z\d+.-]*:\/\//i;
const sessionCookiePattern =
  /^(?:__Secure-)?(ws-[a-f0-9]{10}\.session_token=.+)$/;

function htmlSafeSignal(signal, timeoutMs) {
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
}

/**
 * Validates and normalizes an Ed25519 server identity object `{ publicKey, fingerprint? }`.
 * Derives the SHA-256 SPKI fingerprint if omitted; returns `null` if invalid or mismatched.
 */
export function validServerIdentity(value) {
  if (!value || typeof value !== "object") return null;
  const { publicKey, fingerprint } = value;
  if (typeof publicKey !== "string" || !publicKey) return null;
  if (
    fingerprint !== undefined &&
    (typeof fingerprint !== "string" || !fingerprintPattern.test(fingerprint))
  )
    return null;
  try {
    const der = Buffer.from(publicKey, "base64url");
    if (!der.length || der.toString("base64url") !== publicKey) return null;
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519") return null;
    const expected = createHash("sha256").update(der).digest("hex");
    if (fingerprint !== undefined && expected !== fingerprint) return null;
    return { publicKey, fingerprint: expected };
  } catch {
    return null;
  }
}

/** Normalizes an explicit http(s) server origin, rejecting credentials or other schemes. */
export function normalizeServerOrigin(input) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || !schemePattern.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves user-entered server address input into candidate origins (A-10):
 * explicit scheme tries only that origin; bare host tries https first, then http.
 */
export function resolveCandidateOrigins(input) {
  if (typeof input !== "string") return [];
  const trimmed = input.trim();
  if (!trimmed) return [];
  if (schemePattern.test(trimmed)) {
    const normalized = normalizeServerOrigin(trimmed);
    return normalized ? [normalized] : [];
  }
  const httpsOrigin = normalizeServerOrigin(`https://${trimmed}`);
  const httpOrigin = normalizeServerOrigin(`http://${trimmed}`);
  return [httpsOrigin, httpOrigin].filter(Boolean);
}

/**
 * Rewrites Better Auth's `__Secure-` session cookie prefix when moving between
 * HTTP and HTTPS origins of the same server. Signature depends only on server secret.
 */
export function rewriteSessionCookieForOrigin(cookie, _oldOrigin, newOrigin) {
  if (typeof cookie !== "string" || !cookie.trim()) return "";
  const secure = newOrigin.startsWith("https:");
  return cookie
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = sessionCookiePattern.exec(part);
      if (!match) return part;
      return secure ? `__Secure-${match[1]}` : match[1];
    })
    .join("; ");
}

/**
 * Fetches a server's public Ed25519 identity without sending any credentials or following redirects.
 */
export async function fetchServerIdentity(origin, signal) {
  const normalized = normalizeServerOrigin(origin);
  if (!normalized) return null;
  try {
    const response = await fetch(normalized + identityPath, {
      method: "GET",
      redirect: "error",
      headers: { accept: "application/json" },
      signal: htmlSafeSignal(signal, 4500),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (
      typeof data?.algorithm !== "string" ||
      data.algorithm.toLowerCase() !== "ed25519"
    )
      return null;
    return validServerIdentity({
      publicKey: data.publicKey,
      ...(data.fingerprint !== undefined
        ? { fingerprint: data.fingerprint }
        : {}),
    });
  } catch {
    return null;
  }
}

function isRedirectError(error) {
  const text = `${error?.message ?? ""} ${error?.cause?.message ?? ""}`;
  return /redirect/i.test(text);
}

/**
 * Cryptographically verifies that `origin` controls the private key matching `expectedIdentity`
 * using a fresh 32-byte nonce. Sends ZERO credentials and rejects HTTP redirects (02 A-63).
 */
export async function verifyOriginProof(origin, expectedIdentity, signal) {
  const normalized = normalizeServerOrigin(origin);
  const expected = validServerIdentity(expectedIdentity);
  if (!normalized || !expected) {
    return {
      ok: false,
      code: "invalid_input",
      reason: "The server address or saved server identity is invalid.",
    };
  }
  const nonce = randomBytes(32).toString("base64url");
  let response;
  try {
    const proofUrl = `${normalized}${proofPath}?nonce=${encodeURIComponent(nonce)}`;
    response = await fetch(proofUrl, {
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
      },
      signal: htmlSafeSignal(signal, 5000),
    });
  } catch (error) {
    if (isRedirectError(error)) {
      return {
        ok: false,
        code: "not_verified",
        reason:
          "The address redirected instead of proving its server identity.",
      };
    }
    return {
      ok: false,
      code: "unreachable",
      reason: "Could not connect to the new server address.",
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      code: "not_verified",
      reason:
        "The server at this address did not prove its Work System identity.",
    };
  }
  let data;
  try {
    data = await response.json();
  } catch {
    return {
      ok: false,
      code: "not_verified",
      reason: "The server at this address returned an invalid identity proof.",
    };
  }
  if (
    (data?.algorithm !== undefined &&
      (typeof data.algorithm !== "string" ||
        data.algorithm.toLowerCase() !== "ed25519")) ||
    data?.origin !== normalized ||
    data.nonce !== nonce ||
    typeof data.signature !== "string" ||
    !data.signature
  ) {
    return {
      ok: false,
      code: "not_verified",
      reason:
        "The server at this address did not return a matching identity proof.",
    };
  }
  if (data.publicKey !== undefined || data.fingerprint !== undefined) {
    const reported = validServerIdentity({
      publicKey: data.publicKey ?? expected.publicKey,
      ...(data.fingerprint !== undefined
        ? { fingerprint: data.fingerprint }
        : {}),
    });
    if (
      !reported ||
      reported.publicKey !== expected.publicKey ||
      reported.fingerprint !== expected.fingerprint
    ) {
      return {
        ok: false,
        code: "identity_mismatch",
        reason: "The server at this address is a different Work System server.",
      };
    }
  }
  try {
    const key = createPublicKey({
      key: Buffer.from(expected.publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const payload = Buffer.from(
      `${proofPrefix}\n${normalized}\n${nonce}`,
      "utf8",
    );
    const sig = Buffer.from(data.signature, "base64url");
    if (!verify(null, payload, key, sig)) {
      return {
        ok: false,
        code: "identity_mismatch",
        reason: "The server at this address is a different Work System server.",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      code: "identity_mismatch",
      reason: "The server's identity signature could not be verified.",
    };
  }
}

async function verifyServerInfo(origin, signal) {
  try {
    const response = await fetch(`${origin}/api/commands/server.getInfo`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: htmlSafeSignal(signal, 4500),
    });
    if (!response.ok) return false;
    const info = await response.json();
    return typeof info?.setupRequired === "boolean";
  } catch {
    return false;
  }
}

/**
 * Fetches and proves a server's Ed25519 identity at its current origin before pinning it.
 */
export async function fetchAndProveServerIdentity(origin, signal) {
  const identity = await fetchServerIdentity(origin, signal);
  if (!identity) return null;
  const proof = await verifyOriginProof(origin, identity, signal);
  return proof.ok ? identity : null;
}

/**
 * Resolves the trusted server identity for a saved registration:
 * 1) If the old connection is reachable and authenticated for the same workspace/member,
 *    confirms its identity (and ensures it does not conflict with any already-pinned key).
 * 2) Otherwise falls back to the pinned `serverIdentity`.
 * 3) If unreachable/unauthenticated AND no pinned key exists, fails closed (Q-69).
 */
async function resolveTrustedIdentity(record, signal) {
  const pinned = validServerIdentity(record.serverIdentity);
  if (record.cookie) {
    try {
      const oldSignal = htmlSafeSignal(signal, 3000);
      const me = await remoteCommand(
        record.origin,
        record.cookie,
        "me.get",
        oldSignal,
      );
      if (
        me.workspace?.id === record.workspaceId &&
        me.member?.id === record.memberId
      ) {
        const oldIdentity = await fetchServerIdentity(record.origin, oldSignal);
        if (oldIdentity) {
          if (
            pinned &&
            (pinned.publicKey !== oldIdentity.publicKey ||
              pinned.fingerprint !== oldIdentity.fingerprint)
          ) {
            return {
              ok: false,
              code: "identity_mismatch",
              reason:
                "The current server's identity does not match this registration.",
            };
          }
          const proof = await verifyOriginProof(
            record.origin,
            oldIdentity,
            oldSignal,
          );
          if (proof.ok) {
            return {
              ok: true,
              identity: oldIdentity,
              method: "trusted_old_connection",
            };
          }
        }
      }
    } catch {
      // Old address is unreachable or session expired; fall back to pinned identity.
    }
  }
  if (pinned) {
    return { ok: true, identity: pinned, method: "pinned_identity" };
  }
  return {
    ok: false,
    code: "missing_identity",
    reason:
      "The previous server address could not be reached and this registration has no saved server identity.",
  };
}

/**
 * Verifies an A-63 server address move for a single saved registration.
 * Sends ZERO credentials to the candidate address before cryptographic identity proof succeeds.
 */
export async function verifyServerAddressMove({ record, newOrigin, signal }) {
  const oldOrigin = normalizeServerOrigin(record?.origin);
  if (
    !oldOrigin ||
    typeof record?.workspaceId !== "string" ||
    !record.workspaceId ||
    typeof record?.memberId !== "string" ||
    !record.memberId
  ) {
    return {
      ok: false,
      code: "invalid_registration",
      reason: "The selected registration is incomplete.",
    };
  }
  const candidates = resolveCandidateOrigins(newOrigin);
  if (!candidates.length) {
    return {
      ok: false,
      code: "invalid_address",
      reason: "Enter a valid http:// or https:// server address.",
    };
  }
  if (candidates.length === 1 && candidates[0] === oldOrigin) {
    return {
      ok: false,
      code: "same_origin",
      reason: "Enter a different server address.",
    };
  }

  const trusted = await resolveTrustedIdentity(
    { ...record, origin: oldOrigin },
    signal,
  );
  if (!trusted.ok) return trusted;

  let lastFailure = {
    ok: false,
    code: "unreachable",
    reason: "Could not connect to the new server address.",
  };
  let verifiedOrigin = null;
  for (const candidate of candidates) {
    if (candidate === oldOrigin) continue;
    const proof = await verifyOriginProof(candidate, trusted.identity, signal);
    if (proof.ok) {
      verifiedOrigin = candidate;
      break;
    }
    lastFailure = proof;
    // Do not fall back from https to http when the server answered and explicitly failed identity verification.
    if (proof.code === "identity_mismatch") break;
  }
  if (!verifiedOrigin) return lastFailure;

  // Cryptographic server identity is verified. Only now may we test the migrated session cookie.
  const rewrittenCookie = record.cookie
    ? rewriteSessionCookieForOrigin(record.cookie, oldOrigin, verifiedOrigin)
    : "";
  if (rewrittenCookie) {
    try {
      const me = await remoteCommand(
        verifiedOrigin,
        rewrittenCookie,
        "me.get",
        signal,
      );
      if (
        me.workspace?.id !== record.workspaceId ||
        me.member?.id !== record.memberId
      ) {
        return {
          ok: false,
          code: "account_mismatch",
          reason:
            "The workspace or account at the new address does not match this registration.",
        };
      }
      return {
        ok: true,
        method: trusted.method,
        newOrigin: verifiedOrigin,
        serverIdentity: trusted.identity,
        sessionValid: true,
        cookie: rewrittenCookie,
        workspaceName:
          validWorkspaceName(me.workspace?.name) ?? record.workspaceName,
        memberEmail: me.member?.email || record.memberEmail,
      };
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) {
        return {
          ok: true,
          method: trusted.method,
          newOrigin: verifiedOrigin,
          serverIdentity: trusted.identity,
          sessionValid: false,
          cookie: "",
          workspaceName: record.workspaceName,
          memberEmail: record.memberEmail,
        };
      }
      return {
        ok: false,
        code: "unreachable",
        reason: "Could not verify your account at the new server address.",
      };
    }
  }

  if (!(await verifyServerInfo(verifiedOrigin, signal))) {
    return {
      ok: false,
      code: "not_verified",
      reason: "The server at this address is not a Work System server.",
    };
  }
  return {
    ok: true,
    method: trusted.method,
    newOrigin: verifiedOrigin,
    serverIdentity: trusted.identity,
    sessionValid: false,
    cookie: "",
    workspaceName: record.workspaceName,
    memberEmail: record.memberEmail,
  };
}

/**
 * Verifies whether `candidateOrigin` belongs to the same Work System server as any saved registration
 * without moving that registration (02 A-63 1). Sends ZERO credentials to `candidateOrigin`.
 */
export async function verifyOriginAgainstCandidates(
  candidateOrigin,
  candidates,
  signal,
) {
  const normalized = normalizeServerOrigin(candidateOrigin);
  if (!normalized || !Array.isArray(candidates) || !candidates.length) {
    return {
      ok: false,
      origin: normalized ?? "",
      matches: [],
      alreadyKnown: false,
    };
  }

  const direct = candidates.filter(
    (row) =>
      row.origin === normalized ||
      (Array.isArray(row.verifiedOrigins) &&
        row.verifiedOrigins.includes(normalized)),
  );
  if (direct.length) {
    return {
      ok: true,
      origin: normalized,
      alreadyKnown: true,
      matches: direct.map((row) => ({
        origin: row.origin,
        workspaceId: row.workspaceId,
        memberId: row.memberId,
        slot: row.slot,
        serverIdentity: validServerIdentity(row.serverIdentity),
      })),
    };
  }

  const groups = new Map();
  for (const row of candidates) {
    let identity = validServerIdentity(row.serverIdentity);
    if (!identity && row.cookie && normalizeServerOrigin(row.origin)) {
      const trusted = await resolveTrustedIdentity(row, signal);
      if (trusted.ok) identity = trusted.identity;
    }
    if (!identity) continue;
    const entry = groups.get(identity.fingerprint) ?? {
      identity,
      rows: [],
    };
    entry.rows.push(row);
    groups.set(identity.fingerprint, entry);
  }

  for (const { identity, rows } of groups.values()) {
    const proof = await verifyOriginProof(normalized, identity, signal);
    if (proof.ok) {
      return {
        ok: true,
        origin: normalized,
        alreadyKnown: false,
        matches: rows.map((row) => ({
          origin: row.origin,
          workspaceId: row.workspaceId,
          memberId: row.memberId,
          slot: row.slot,
          serverIdentity: identity,
        })),
      };
    }
  }

  return { ok: false, origin: normalized, matches: [], alreadyKnown: false };
}
