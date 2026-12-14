import { createHash, randomBytes } from "node:crypto";
import { keyOf } from "./registrations.mjs";

const authCommands = new Set([
  "auth.signIn",
  "setup.createOwner",
  "invitation.accept",
]);
const deviceKey = /^[a-f0-9]{64}$/;

function sessionCookie(lines) {
  return lines
    .map((line) => line.trim().split(";", 1)[0])
    .find((pair) =>
      /^(?:__Secure-)?ws-[a-f0-9]{10}\.session_token=.+$/.test(pair),
    );
}

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function fingerprint(key) {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

// Only the native parent initializes and commits this state. HTTP can stage a
// key only by obtaining a new authenticated cookie from the configured server.
export class RegistrationDevice {
  #selected;
  #pending;
  #boundCookie;
  #sequence = 0;
  #known = new Map();

  #remember(record) {
    const identity = keyOf(record);
    const key = deviceKey.test(record.documentDeviceKey)
      ? record.documentDeviceKey
      : undefined;
    const selected = {
      identity,
      key,
      email: normalizeEmail(record.memberEmail),
    };
    this.#known.set(identity, selected);
    return selected;
  }

  initialize(record, known) {
    if (this.#selected || this.#sequence) return;
    for (const row of known) this.#remember(row);
    if (!record) return;
    const selected = this.#remember(record);
    if (!sessionCookie(record.cookie.split(";"))) return;
    this.#selected = selected;
    if (record.documentDeviceBound && selected.key)
      this.#boundCookie = sessionCookie(record.cookie.split(";"));
  }

  begin(command, email) {
    if (!authCommands.has(command)) return;
    const account = normalizeEmail(email);
    if (account && this.#selected?.email && account !== this.#selected.email)
      return { accountChanged: true };
    const matches = account
      ? [...this.#known.values()].filter((row) => row.email === account)
      : [];
    const selected =
      this.#selected ?? (matches.length === 1 ? matches[0] : undefined);
    const key = selected?.key ?? randomBytes(32).toString("hex");
    return {
      sequence: ++this.#sequence,
      key,
      expected: selected?.identity,
      header: { "X-Work-System-Registration-Device": fingerprint(key) },
    };
  }

  async authenticate(attempt, setCookies, lookup) {
    const cookie = sessionCookie(setCookies);
    // Older test doubles and successful responses without a fresh session do
    // not grant a registration key.
    if (!cookie) return;
    const identity = await lookup(cookie);
    if (
      attempt.sequence !== this.#sequence ||
      (attempt.expected && attempt.expected !== keyOf(identity))
    )
      throw Error("Workspace account changed.");
    this.#boundCookie = undefined;
    this.#selected = {
      identity: keyOf(identity),
      key: attempt.key,
      email: normalizeEmail(identity.memberEmail),
    };
    this.#pending = { identity, cookie, key: attempt.key };
  }

  signOut() {
    this.#sequence++;
    this.#pending = undefined;
    this.#selected = undefined;
    this.#boundCookie = undefined;
  }

  remove(record) {
    const identity = keyOf(record);
    this.#known.delete(identity);
    if (this.#selected?.identity === identity) this.signOut();
    else this.#sequence++;
  }

  hasPending(cookie) {
    return Boolean(
      this.#pending &&
        this.#pending.cookie === sessionCookie(cookie.split(";")),
    );
  }

  pending(identity, cookie) {
    if (
      this.hasPending(cookie) &&
      keyOf(this.#pending.identity) === keyOf(identity)
    )
      return this.#pending.key;
  }

  stored(record) {
    if (record.documentDeviceKey !== this.pending(record, record.cookie))
      return;
    if (!record.documentDeviceKey || !record.documentDeviceBound) return;
    this.#selected = this.#remember(record);
    this.#boundCookie = this.#pending.cookie;
    this.#pending = undefined;
  }

  proof(identity, cookie) {
    if (
      !this.#selected ||
      !this.#boundCookie ||
      keyOf(identity) !== this.#selected.identity ||
      sessionCookie(cookie.split(";")) !== this.#boundCookie
    )
      return;
    const key = this.#selected.key;
    return { deviceId: fingerprint(key), deviceKey: key };
  }
}
