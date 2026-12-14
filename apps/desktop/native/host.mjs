import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { readBootProof } from "./boot-proof.mjs";
import { cookiePrefix, gateway } from "./gateway.mjs";
import { serveHostCommands, webHostTickets } from "./host-proof.mjs";
import { legacyAgents } from "./legacy-agents.mjs";
import { RegistrationDevice } from "./registration-device.mjs";
import {
  keyOf,
  Registrations,
  remoteCommand,
  validWorkspaceName,
} from "./registrations.mjs";
import {
  fetchAndProveServerIdentity,
  validServerIdentity,
  verifyOriginAgainstCandidates,
  verifyServerAddressMove,
} from "./server-identity.mjs";
import {
  copyShellForMigration,
  removeShell,
  removeStagedShell,
  restoreShell,
  saveShell,
} from "./shell-state.mjs";

const dir = dirname(fileURLToPath(import.meta.url));
const upstream = new URL(process.argv[2]);
let bootProof =
  process.argv[4] === "--native-parent" &&
  upstream.hostname === "127.0.0.1" &&
  upstream.protocol === "http:" &&
  upstream.origin === process.env.WORK_SYSTEM_INTEGRATED_ORIGIN
    ? readBootProof()
    : null;
const tickets = webHostTickets(bootProof);
const assets = join(dir, "web");
await access(join(assets, "index.html"));
async function verifyWorkspace() {
  const signal = AbortSignal.timeout(4500);
  let response;
  try {
    response = await fetch(new URL("/api/commands/server.getInfo", upstream), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal,
    });
  } catch {
    return signal.aborted ? "server_timeout" : "unreachable";
  }
  if (response.status === 401 || response.status === 403)
    return "server_denied";
  if (response.status >= 500) return "server_unavailable";
  try {
    if (
      response.ok &&
      typeof (await response.json()).setupRequired === "boolean"
    )
      return null;
  } catch {}
  return signal.aborted ? "server_timeout" : "not_work_system";
}
const managementOnly = process.argv[4] === "--manage-registration";
const failure = managementOnly ? null : await verifyWorkspace();
if (failure) {
  process.stdout.write(JSON.stringify({ registrationError: failure }) + "\n");
  process.exitCode = 1;
}
if (failure) throw Error("Workspace verification failed.");
let stopping = Promise.resolve();
let runtime,
  starting,
  revision = 0;
const sidecars = new Set();
function forget() {
  revision++;
  approval = undefined;
  gatewayServer.appSetup.clear();
  if (starting) {
    const pendingStart = starting;
    starting = undefined;
    void pendingStart.close();
  }
  if (runtime) {
    runtime.media.abort();
    const child = runtime;
    runtime = undefined;
    stopping = child.close();
  }
  return stopping;
}
const slot = process.argv[3] || "legacy";
let activeKey;
const registrationDevice = new RegistrationDevice();
let approval;
const reportedNames = new Map();
const signedOutRows = new Map();
const knownDisplayByKey = new Map();
const verifiedOriginsByKey = new Map();
const hasIdentityByKey = new Map();
const initialVerifiedOrigins = (() => {
  try {
    const parsed = JSON.parse(process.env.WORK_SYSTEM_VERIFIED_ORIGINS || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
})();
function noteWorkspaceName(identity) {
  const workspaceName = validWorkspaceName(identity?.workspaceName);
  if (!workspaceName) return;
  const key = keyOf(identity);
  const state = registrations.rows.get(key);
  if (state && state.record.workspaceName !== workspaceName) {
    state.record = { ...state.record, workspaceName };
    if (state.count !== undefined) write({ event: "unread-changed" });
  }
  const signedOut = signedOutRows.get(key);
  if (signedOut && signedOut.workspaceName !== workspaceName) {
    signedOutRows.set(key, { ...signedOut, workspaceName });
    write({ event: "unread-changed" });
  }
  if (reportedNames.get(key) === workspaceName) return;
  reportedNames.set(key, workspaceName);
  write({
    event: "workspace-renamed",
    record: {
      origin: identity.origin,
      workspaceId: identity.workspaceId,
      memberId: identity.memberId,
      workspaceName,
    },
  });
}
function noteServerIdentity(record) {
  const identity = validServerIdentity(record?.serverIdentity);
  if (!identity) return;
  const key = keyOf(record);
  hasIdentityByKey.set(key, true);
  write({
    event: "server-identity-pinned",
    record: {
      origin: record.origin,
      workspaceId: record.workspaceId,
      memberId: record.memberId,
      serverIdentity: identity,
    },
  });
}
const registrations = new Registrations(
  () => write({ event: "unread-changed" }),
  (record) => {
    const key = keyOf(record);
    if (activeKey === key) activeKey = undefined;
    const display = knownDisplayByKey.get(key);
    signedOutRows.set(key, {
      origin: record.origin,
      workspaceId: record.workspaceId,
      memberId: record.memberId,
      workspaceName:
        reportedNames.get(key) || display?.workspaceName || record.origin,
      memberEmail: display?.memberEmail || record.memberId,
    });
    write({ event: "ended", record });
    write({ event: "unread-changed" });
  },
  (record) => noteWorkspaceName(record),
  (record) => noteServerIdentity(record),
);
const gatewayServer = await gateway(
  upstream,
  assets,
  authorizeMedia,
  (kind) => {
    forget();
    if (kind === "auth.signOut") registrationDevice.signOut();
    if (kind === "auth.signOut" && activeKey) {
      const state = registrations.rows.get(activeKey);
      if (state) registrations.expire(state);
      activeKey = undefined;
    }
  },
  slot,
  () => write({ event: "github-connected" }),
  (url, cookie) => {
    approval = { url, cookie, until: Date.now() + 60000 };
  },
  (cookie) =>
    restoreShell(
      upstream.origin,
      slot,
      cookie,
      process.env.WORK_SYSTEM_DESKTOP_LEGACY_STORAGE,
    ),
  () => void checkSession(),
  Boolean(bootProof),
  tickets.headers,
  {
    begin: (command, email) => registrationDevice.begin(command, email),
    complete: (attempt, cookies) =>
      registrationDevice.authenticate(attempt, cookies, registrationIdentity),
  },
  initialVerifiedOrigins,
);
const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
write({ origin: gatewayServer.origin, cookiePrefix: gatewayServer.prefix });
let sequence = 0;

async function registrationIdentity(cookie) {
  const me = await remoteCommand(upstream.origin, cookie, "me.get");
  if (
    typeof me.member?.id !== "string" ||
    !me.member.id ||
    typeof me.workspace?.id !== "string" ||
    !me.workspace.id
  )
    throw Error("Missing registration identity.");
  const serverIdentity = await fetchAndProveServerIdentity(upstream.origin);
  return {
    origin: upstream.origin,
    workspaceId: me.workspace.id,
    memberId: me.member.id,
    workspaceName: me.workspace.name,
    memberEmail: me.member.email,
    ...(serverIdentity ? { serverIdentity } : {}),
  };
}

class AccountUnavailable extends Error {}

async function account(cookie) {
  const r = await fetch(new URL("/api/commands/me.get", upstream), {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      origin: upstream.origin,
      cookie: gatewayServer.cookies(cookie),
    },
    body: "{}",
    signal: AbortSignal.timeout(5000),
  }).catch((cause) => {
    throw new AccountUnavailable("Workspace unreachable.", { cause });
  });
  if (r.status >= 500 || r.status === 429 || r.status === 408)
    throw new AccountUnavailable("Workspace temporarily unavailable.");
  if (!r.ok) throw Error("Sign in to use the local runtime.");
  const data = await r.json();
  if (typeof data.member?.id !== "string" || !data.member.id)
    throw Error("Invalid workspace session.");
  if (typeof data.workspace?.id !== "string" || !data.workspace.id)
    throw Error("Missing workspace identity.");
  const identity = {
    origin: upstream.origin,
    memberId: data.member.id,
    workspaceId: data.workspace.id,
    // The local runtime names the workspace folder's Codex project after it
    // and keeps it for offline starts (04 14-1).
    workspaceName: validWorkspaceName(data.workspace.name),
  };
  noteWorkspaceName(identity);
  return identity;
}

async function authorizeMedia(cookie) {
  const current = runtime;
  const scoped = gatewayServer.cookies(cookie);
  if (!current || !scoped || scoped !== gatewayServer.cookies(current.cookie))
    return null;
  try {
    const key = await account(cookie);
    if (
      keyOf(key) === keyOf(current.key) &&
      current === runtime &&
      !current.media.signal.aborted
    )
      return { ...current.connection, signal: current.media.signal };
  } catch {
    // A revoked or unreachable workspace session cannot authorize a media read.
  }
  return null;
}

async function sidecar(hostCommands = false) {
  const child = spawn(process.execPath, [join(dir, "local.mjs")], {
    stdio: ["pipe", "pipe", "ignore", hostCommands ? "pipe" : "ignore"],
    env: { ...process.env, WORK_SYSTEM_LOCAL_ORIGIN: gatewayServer.origin },
  });
  child.stdin.on("error", () => {});
  const exited = new Promise((resolve) => {
    child.once("close", resolve);
    child.once("error", resolve);
  });
  let exitedEarly = false;
  let onExit;
  const markExited = () => {
    exitedEarly = true;
    onExit?.();
  };
  child.once("exit", markExited);
  child.once("error", markExited);
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  const entry = { close };
  sidecars.add(entry);
  exited.finally(() => sidecars.delete(entry));
  let closing;
  function close() {
    closing ??= (async () => {
      reader.close();
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 4500);
      timer.unref();
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    })();
    return closing;
  }
  async function next() {
    let timer;
    const stopped = new Promise((_, reject) => {
      const arm = () => {
        if (timer) return;
        // Wait briefly for a buffered line written right before exit, while
        // failing promptly if a grandchild inherited stdout after exit.
        timer = setTimeout(() => reject(Error("Local runtime stopped.")), 500);
        timer.unref();
      };
      if (exitedEarly) arm();
      else onExit = arm;
    });
    try {
      const { value, done } = await Promise.race([lines.next(), stopped]);
      if (done) throw Error("Local runtime stopped.");
      return JSON.parse(value);
    } finally {
      onExit = undefined;
      clearTimeout(timer);
    }
  }
  async function call(input) {
    const requestId = String(++sequence);
    child.stdin.write(`${JSON.stringify({ ...input, requestId })}\n`);
    const response = await next();
    if (response.requestId !== requestId || !response.result) {
      const error = Error(
        response.error?.message ||
          "Local runtime could not complete the request.",
      );
      if (response.error?.code) error.code = response.error.code;
      throw error;
    }
    return response.result;
  }
  try {
    const ready = await next();
    if (
      ready.type !== "ready" ||
      ready.version !== 1 ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(ready.baseUrl) ||
      !ready.token
    )
      throw Error("Invalid local runtime discovery.");
    return {
      child,
      call,
      close,
      connection: { token: ready.token, baseUrl: ready.baseUrl },
    };
  } catch (err) {
    await close();
    throw err;
  }
}

async function start(key, cookie, knownKeys = []) {
  await stopping;
  const peer = await sidecar(Boolean(bootProof));
  if (bootProof)
    serveHostCommands(
      peer.child.stdio[3],
      upstream,
      () => bootProof,
      () =>
        runtime?.child === peer.child &&
        runtime.key.origin === upstream.origin &&
        !runtime.media.signal.aborted
          ? {
              cookie: gatewayServer.cookies(runtime.cookie),
              signal: runtime.media.signal,
            }
          : null,
    );
  starting = peer;
  try {
    const same = knownKeys.filter(
      (k) => k.origin === key.origin && k.memberId === key.memberId,
    );
    const documentDevice = registrationDevice.proof(
      key,
      gatewayServer.cookies(cookie),
    );
    const bound = await peer.call({
      type: "bind",
      ...(bootProof && { hostCommandsVersion: 1 }),
      ...(documentDevice && { documentDevice }),
      accountId: key.memberId,
      serverOrigin: key.origin,
      workspaceId: key.workspaceId,
      workspaceName: key.workspaceName,
      legacyUnique:
        same.length === 1 && same[0].workspaceId === key.workspaceId,
      sessionCookie: gatewayServer.cookies(cookie),
    });
    if (bound.legacyAgentImport) {
      const snapshot = await legacyAgents(
        process.env.WORK_SYSTEM_DESKTOP_LEGACY_STORAGE,
        key,
        bound.legacyAgentImport,
      );
      if (snapshot)
        await peer.call({
          type: "importLegacyAgentRegistrations",
          key,
          legacyAgentImport: bound.legacyAgentImport,
          ...snapshot,
        });
    }
    const media = new AbortController();
    peer.child.once("exit", () => media.abort());
    return { ...peer, key, cookie, media };
  } catch (error) {
    await peer.close();
    throw error;
  } finally {
    if (starting === peer) starting = undefined;
  }
}

function validCounts(value) {
  return (
    value &&
    ["agentThreads", "dataChanges"].every(
      (k) => Number.isSafeInteger(value[k]) && value[k] >= 0,
    )
  );
}

async function registrationWork({
  type,
  record,
  legacyUnique,
  expectedCounts,
}) {
  const { origin, memberId, workspaceId } = record;
  const key = { origin, memberId, workspaceId };
  const bound = runtime && keyOf(runtime.key) === keyOf(key);
  const worker = await sidecar();
  try {
    const counts = await worker.call({
      type: "countLocalWork",
      key,
      legacyUnique,
    });
    if (!validCounts(counts)) throw Error("Invalid local work counts.");
    if (type === "countLocalWork") return counts;
    if (!validCounts(expectedCounts))
      throw Error("Missing confirmed local work counts.");
    if (
      counts.agentThreads !== expectedCounts.agentThreads ||
      counts.dataChanges !== expectedCounts.dataChanges
    )
      return { removed: false, counts };
    if (bound) await forget();
    const result = await worker.call({
      type: "removeIfUnchanged",
      key,
      legacyUnique,
      expectedCounts,
    });
    if (result.removed === false && validCounts(result.counts)) return result;
    if (result.removed !== true)
      throw Error("Local removal was not confirmed.");
  } finally {
    await worker.close();
  }
  // Revoke the server session when reachable. Local sign-out also works offline.
  if (record.cookie) {
    const signal = AbortSignal.timeout(2500);
    try {
      const me = await remoteCommand(origin, record.cookie, "me.get", signal);
      if (me.member?.id === memberId && me.workspace?.id === workspaceId)
        await remoteCommand(origin, record.cookie, "auth.signOut", signal);
    } catch {
      /* The device credential is removed locally. */
    }
  }
  await removeShell(origin, record.slot);
  registrationDevice.remove(key);
  registrations.drop(keyOf(key));
  signedOutRows.delete(keyOf(key));
  reportedNames.delete(keyOf(key));
  verifiedOriginsByKey.delete(keyOf(key));
  hasIdentityByKey.delete(keyOf(key));
  if (activeKey === keyOf(key)) activeKey = undefined;
  return { removed: true, prefix: cookiePrefix(new URL(origin), record.slot) };
}

async function prepareAddressMigration({
  oldKey,
  newOrigin,
  slot: targetSlot,
  legacyUnique,
  migrationId,
}) {
  const key = {
    origin: oldKey.origin,
    workspaceId: oldKey.workspaceId,
    memberId: oldKey.memberId,
  };
  if (runtime && keyOf(runtime.key) === keyOf(key)) await forget();
  const worker = await sidecar();
  try {
    const local = await worker.call({
      type: "prepareRegistrationMigration",
      oldKey: key,
      newOrigin,
      legacyUnique: Boolean(legacyUnique),
      migrationId,
    });
    const shell = await copyShellForMigration(
      key.origin,
      newOrigin,
      targetSlot,
      key.workspaceId,
      key.memberId,
      process.env.WORK_SYSTEM_DESKTOP_LEGACY_STORAGE,
    );
    return { ok: true, local, shell };
  } catch (error) {
    return {
      ok: false,
      code: error?.code ?? "migration_failed",
      reason:
        error?.message || "Could not prepare local data for the new address.",
    };
  } finally {
    await worker.close();
  }
}

async function finalizeAddressMigration({
  oldKey,
  newOrigin,
  slot: targetSlot,
  legacyUnique,
  migrationId,
}) {
  const key = {
    origin: oldKey.origin,
    workspaceId: oldKey.workspaceId,
    memberId: oldKey.memberId,
  };
  if (runtime && keyOf(runtime.key) === keyOf(key)) await forget();
  const worker = await sidecar();
  try {
    await worker.call({
      type: "finalizeRegistrationMigration",
      oldKey: key,
      newOrigin,
      legacyUnique: Boolean(legacyUnique),
      migrationId,
    });
  } finally {
    await worker.close();
  }
  await removeShell(key.origin, targetSlot);
  registrationDevice.remove(key);
  registrations.drop(keyOf(key));
  signedOutRows.delete(keyOf(key));
  reportedNames.delete(keyOf(key));
  verifiedOriginsByKey.delete(keyOf(key));
  hasIdentityByKey.delete(keyOf(key));
  if (activeKey === keyOf(key)) activeKey = undefined;
  return {
    ok: true,
    oldPrefix: cookiePrefix(new URL(key.origin), targetSlot),
    newPrefix: cookiePrefix(new URL(newOrigin), targetSlot),
  };
}

async function abortAddressMigration({
  oldKey,
  newOrigin,
  slot: targetSlot,
  migrationId,
}) {
  const key = {
    origin: oldKey.origin,
    workspaceId: oldKey.workspaceId,
    memberId: oldKey.memberId,
  };
  const worker = await sidecar();
  try {
    await worker.call({
      type: "abortRegistrationMigration",
      oldKey: key,
      newOrigin,
      migrationId,
    });
  } finally {
    await worker.close();
  }
  await removeStagedShell(newOrigin, targetSlot);
  return { ok: true };
}

async function handle(message) {
  if (message.type === "replaceBootProof") {
    if (
      !bootProof ||
      !Array.isArray(message.bytes) ||
      message.bytes.length !== 32 ||
      !message.bytes.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)
    )
      throw Error("Invalid native host proof");
    bootProof = Buffer.from(message.bytes).toString("base64url");
    tickets.rotate(bootProof);
    return {};
  }
  if (message.type === "hostTicket") return tickets.issue(message.command);
  if (message.type === "countLocalWork" || message.type === "removeIfUnchanged")
    return registrationWork(message);
  if (message.type === "verifyAddressMove")
    return verifyServerAddressMove({
      record: message.record,
      newOrigin: message.newOrigin,
    });
  if (message.type === "verifyOriginForRegistrations")
    return verifyOriginAgainstCandidates(message.origin, message.candidates);
  if (message.type === "prepareAddressMigration")
    return prepareAddressMigration(message);
  if (message.type === "finalizeAddressMigration")
    return finalizeAddressMigration(message);
  if (message.type === "abortAddressMigration")
    return abortAddressMigration(message);
  if (managementOnly)
    throw Error("Expected a registration management request.");
  if (message.type === "updateVerifiedOrigins") {
    gatewayServer.setVerifiedOrigins(message.origins);
    if (message.key) {
      verifiedOriginsByKey.set(
        keyOf(message.key),
        Array.isArray(message.origins) ? message.origins : [],
      );
    }
    return {};
  }
  if (message.type === "confirmGitHubApp") {
    return {
      ticket: gatewayServer.appSetup.claim(
        message.setup,
        message.address,
        gatewayServer.cookies(message.cookie),
      ),
    };
  }
  if (message.type === "cancelGitHubApp") {
    gatewayServer.appSetup.clear();
    return {};
  }
  if (message.type === "confirmGitHub") {
    const expected = approval;
    approval = undefined;
    if (
      !expected ||
      expected.url !== message.address ||
      expected.until < Date.now() ||
      !expected.cookie ||
      expected.cookie !== gatewayServer.cookies(message.cookie)
    )
      throw Error("Invalid GitHub handoff.");
    return {};
  }
  if (message.type === "cancelGitHub") {
    approval = undefined;
    return {};
  }
  if (message.type === "saveShell") {
    await saveShell(
      upstream.origin,
      slot,
      gatewayServer.cookies(message.cookie),
      message.shells,
      registrations.rows.get(activeKey)?.record,
      message.required === true,
    );
    return {};
  }
  if (message.type === "restore") {
    for (const record of message.records) {
      const key = keyOf(record);
      const storedName = validWorkspaceName(record?.workspaceName);
      if (storedName) reportedNames.set(key, storedName);
      knownDisplayByKey.set(key, {
        workspaceName: storedName || record.origin,
        memberEmail: record.memberEmail || record.memberId,
      });
      if (Array.isArray(record?.verifiedOrigins)) {
        verifiedOriginsByKey.set(key, record.verifiedOrigins);
      }
      if (validServerIdentity(record?.serverIdentity)) {
        hasIdentityByKey.set(key, true);
      }
      if (record?.cookie) {
        signedOutRows.delete(key);
        registrations.watch(record);
      } else {
        registrations.drop(key);
        signedOutRows.set(key, {
          origin: record.origin,
          workspaceId: record.workspaceId,
          memberId: record.memberId,
          workspaceName: storedName || record.origin,
          memberEmail: record.memberEmail || record.memberId,
        });
      }
    }
    if (signedOutRows.size > 0) write({ event: "unread-changed" });
    return {};
  }
  if (message.type === "snapshot") {
    const active = registrations.rows.get(activeKey)?.record;
    const live = registrations.snapshot().map((row) => {
      const key = keyOf(row);
      return {
        ...row,
        signedIn: true,
        verifiedOrigins: verifiedOriginsByKey.get(key) ?? [],
        hasServerIdentity: hasIdentityByKey.get(key) ?? false,
      };
    });
    const signedOut = [...signedOutRows.values()]
      .filter((row) => !registrations.rows.has(keyOf(row)))
      .map((row) => {
        const key = keyOf(row);
        return {
          ...row,
          notifications: 0,
          signedIn: false,
          verifiedOrigins: verifiedOriginsByKey.get(key) ?? [],
          hasServerIdentity: hasIdentityByKey.get(key) ?? false,
        };
      });
    return active
      ? {
          active: {
            origin: active.origin,
            workspaceId: active.workspaceId,
            memberId: active.memberId,
          },
          registrations: [...live, ...signedOut],
        }
      : null;
  }
  if (message.type === "initializeRegistration") {
    const selected =
      message.record?.origin === upstream.origin && message.record.slot === slot
        ? message.record
        : undefined;
    if (message.verifySession) {
      if (!selected?.cookie) throw Error("Missing saved session.");
      const me = await remoteCommand(
        upstream.origin,
        selected.cookie,
        "me.get",
      );
      if (
        me.member?.id !== selected.memberId ||
        me.workspace?.id !== selected.workspaceId
      )
        throw Error("Saved session does not match the registration.");
    }
    registrationDevice.initialize(
      selected,
      (message.known ?? []).filter((row) => row.origin === upstream.origin),
    );
    return {};
  }
  if (message.type === "registrationStored") {
    if (
      message.record?.origin === upstream.origin &&
      message.record.slot === slot
    )
      registrationDevice.stored(message.record);
    return {};
  }
  if (message.type === "register" || message.type === "pendingRegistration") {
    const expectedRevision = revision;
    const cookie = gatewayServer.cookies(message.cookie);
    if (
      message.type === "pendingRegistration" &&
      !registrationDevice.hasPending(cookie)
    )
      return null;
    if (!cookie) throw Error("Sign in first.");
    const identity = await registrationIdentity(cookie);
    const proof = registrationDevice.proof(identity, cookie);
    const pending = registrationDevice.pending(identity, cookie);
    const row = {
      ...identity,
      slot,
      cookie,
      documentDeviceKey: pending ?? proof?.deviceKey,
      documentDeviceBound: Boolean(pending || proof),
    };
    if (expectedRevision !== revision) throw Error("Session changed.");
    if (message.type === "pendingRegistration") return pending ? row : null;
    for (const state of registrations.rows.values()) {
      if (
        state.record.slot === slot &&
        state.record.origin === upstream.origin &&
        keyOf(state.record) !== keyOf(row)
      )
        registrations.expire(state);
    }
    activeKey = keyOf(row);
    signedOutRows.delete(activeKey);
    if (row.serverIdentity) hasIdentityByKey.set(activeKey, true);
    const currentName = validWorkspaceName(row.workspaceName);
    if (currentName) reportedNames.set(activeKey, currentName);
    knownDisplayByKey.set(activeKey, {
      workspaceName: currentName || row.origin,
      memberEmail: row.memberEmail || row.memberId,
    });
    registrations.watch({ ...identity, slot, cookie });
    return row;
  }
  if (Array.isArray(message.knownKeys)) {
    for (const item of message.knownKeys) {
      const storedName = validWorkspaceName(item?.workspaceName);
      if (
        storedName &&
        typeof item.origin === "string" &&
        typeof item.workspaceId === "string" &&
        typeof item.memberId === "string"
      ) {
        reportedNames.set(keyOf(item), storedName);
      }
    }
  }
  const epoch = revision;
  let key;
  try {
    key = await account(message.cookie);
  } catch (err) {
    // A transport outage denies discovery but must not cancel already bound runs.
    if (
      !(err instanceof AccountUnavailable) ||
      (runtime &&
        gatewayServer.cookies(runtime.cookie) !==
          gatewayServer.cookies(message.cookie))
    )
      forget();
    throw err;
  }
  if (epoch !== revision) throw Error("Sign in again.");
  const id = key.memberId;
  if (message.type === "identity") return { accountId: id };
  if (
    runtime &&
    (keyOf(runtime.key) !== keyOf(key) ||
      runtime.cookie !== message.cookie ||
      runtime.child.exitCode !== null ||
      runtime.child.signalCode !== null)
  )
    await forget();
  if (!runtime) {
    const before = revision;
    const created = await start(key, message.cookie, message.knownKeys);
    if (before !== revision) {
      await created.close();
      throw Error("Session changed.");
    }
    runtime = created;
  }
  if (message.type === "discover")
    return { ...runtime.connection, accountId: id };
  if (id !== message.accountId) throw Error("Session changed.");
  if (message.type === "folder")
    return runtime.call({ type: "folder", path: message.path });
  if (
    (message.type === "codexExecutable" ||
      message.type === "claudeExecutable") &&
    runtime.connection.token === message.expectedToken
  )
    try {
      return await runtime.call({ type: message.type, path: message.path });
    } catch (error) {
      // Keep the file validation result separate from a failed IPC call.
      if (error?.code === "invalid_executable")
        return { ok: false, code: "invalid_executable" };
      throw error;
    }
  throw Error("Session changed.");
}

let pending = Promise.resolve();
const parent = createInterface({ input: process.stdin });
parent.on("line", (line) => {
  pending = pending.then(async () => {
    try {
      write({ result: await handle(JSON.parse(line)) });
    } catch {
      write({
        error: "The workspace session or local runtime is unavailable.",
      });
    }
  });
});
let checking = false;
// The gateway reports a rejected request or a closed event stream. Recheck the
// runtime session then, instead of asking the server on a timer.
async function checkSession() {
  const current = runtime;
  if (!current || checking) return;
  checking = true;
  try {
    if (
      keyOf(await account(current.cookie)) !== keyOf(current.key) &&
      current === runtime
    )
      forget();
  } catch (error) {
    if (current === runtime && !(error instanceof AccountUnavailable)) forget();
  } finally {
    checking = false;
  }
}
async function close() {
  registrations.close();
  gatewayServer.close();
  // Exit only after the local runtime has released its locks (.leases).
  await Promise.all([forget(), ...[...sidecars].map((s) => s.close())]);
  process.exit(0);
}
parent.on("close", close);
process.on("SIGTERM", close);
