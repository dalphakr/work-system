import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Socket } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { CommandError } from "./registry.ts";

const unavailable = () =>
  new CommandError(
    "share_address_unavailable",
    "Enable local network access or set a public address.",
    409,
  );
export const proofPath = "/.well-known/work-system/address-check/";
const pending = new Map<string, { host: string; proof: string }>();
type IntegratedNetwork = {
  path: string;
  bind: string;
  port: number;
  publicAddress: string | null;
  generation: string | null;
  lanAccess: boolean;
};
let network: IntegratedNetwork | undefined;
// Connections from other machines, closed when local network access is turned off (02 A-61).
const remoteSockets = new Set<Socket>();

function publicOrigin(input: string) {
  const invalid = () =>
    new CommandError(
      "invalid_input",
      "Enter an HTTPS address with only a host and optional port.",
    );
  if (!/^https:\/\/[^\s/?#@\\]+\/?$/i.test(input)) throw invalid();
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalid();
  }
  const name = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    (ipaddr.isValid(name) &&
      ["loopback", "unspecified", "linkLocal", "multicast"].includes(
        ipaddr.process(name).range(),
      ))
  )
    throw invalid();
  return url.origin;
}

export function startIntegratedNetwork(
  dataDir: string,
  bind: string,
  port: number,
) {
  if (process.env.WORK_SYSTEM_INTEGRATED !== "1") return;
  const path = join(dataDir, "shared-address.json");
  const saved = existsSync(path)
    ? z
        .object({
          publicAddress: z.string().nullable(),
          generation: z.uuid().optional(),
          lanAccess: z.boolean().optional(),
        })
        .parse(JSON.parse(readFileSync(path, "utf8")))
    : null;
  network = {
    path,
    bind,
    port,
    publicAddress: saved?.publicAddress
      ? publicOrigin(saved.publicAddress)
      : null,
    generation: saved?.generation ?? null,
    lanAccess: saved?.lanAccess ?? true,
  };
}
export function setListeningPort(port: number) {
  if (network) network.port = port;
}
export function integratedSettings(address = network?.publicAddress ?? null) {
  if (!network) return undefined;
  const { bind, port } = network;
  const wildcard = bind === "0.0.0.0" || bind === "::";
  const lanEnabled =
    network.lanAccess &&
    (wildcard ||
      (ipaddr.isValid(bind) && ipaddr.process(bind).range() !== "loopback"));
  const addresses = new Set<string>();
  if (lanEnabled) {
    for (const group of Object.values(networkInterfaces())) {
      for (const nic of group ?? []) {
        if (
          nic.internal ||
          (!wildcard && nic.address !== bind) ||
          (nic.family === "IPv6" && bind === "0.0.0.0")
        )
          continue;
        if (
          ["loopback", "linkLocal", "unspecified", "multicast"].includes(
            ipaddr.process(nic.address).range(),
          )
        )
          continue;
        addresses.add(
          `http://${nic.family === "IPv6" ? "[" + nic.address + "]" : nic.address}:${port}`,
        );
      }
    }
  }
  const lanIpOrigins = [...addresses].sort();
  const name = process.env.WORK_SYSTEM_LAN_NAME ?? hostname();
  const lanNameOrigin =
    lanIpOrigins.length &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/i.test(name)
      ? `http://${name.toLowerCase()}:${port}`
      : null;
  return {
    status: "running" as const,
    lanEnabled,
    lanNameOrigin,
    lanIpOrigins,
    publicAddress: address,
    shareOrigin: address ?? lanNameOrigin ?? lanIpOrigins[0] ?? null,
    lanAccess: network.lanAccess,
  };
}
export const publicAddressGeneration = () => network?.generation ?? null;
export const integratedPublicAddress = () => network?.publicAddress;
export function optionalShareOrigin(fallback: string) {
  const settings = integratedSettings();
  if (!settings) return fallback;
  return settings.shareOrigin;
}
export function requireShareOrigin(fallback: string) {
  const origin = optionalShareOrigin(fallback);
  if (!origin) throw unavailable();
  return origin;
}

// The response secret stays in the issuing process. Only a fresh lookup key
// travels to the candidate. A redirect, health page or challenge echo cannot confirm it.
export function addressProof(
  key: string,
  host: string,
  forwardedHost: string | undefined,
) {
  const entry = pending.get(key);
  if (!entry || (entry.host !== host && entry.host !== forwardedHost))
    return null;
  return entry.proof;
}

export async function setIntegratedAddress(
  input: string | null,
  apply: boolean,
) {
  if (!network)
    throw new CommandError(
      "not_found",
      "Integrated server settings are unavailable.",
      404,
    );
  const address = input === null ? null : publicOrigin(input);
  if (address !== null) {
    const key = randomBytes(32).toString("base64url");
    const proof = randomBytes(32).toString("base64url");
    pending.set(key, { host: new URL(address).host, proof });
    try {
      const response = await fetch(new URL(proofPath + key, address), {
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(5000),
      });
      await response.body?.cancel();
      if (
        response.status !== 204 ||
        response.headers.get("work-system-address-proof") !== proof
      )
        throw new Error("mismatch");
    } catch {
      throw new CommandError(
        "address_verification_failed",
        "Couldn't verify this workspace. Check the address and try again.",
        422,
      );
    } finally {
      pending.delete(key);
    }
  }
  if (apply && network.publicAddress !== address) {
    const generation = randomUUID();
    saveNetwork(network, { publicAddress: address, generation });
    network.publicAddress = address;
    network.generation = generation;
  }
  const result = integratedSettings(address);
  if (!result) throw new Error("Missing integrated server configuration.");
  return result;
}

/** Replaces shared-address.json atomically, keeping the fields that are not changing. */
function saveNetwork(
  current: IntegratedNetwork,
  change: Partial<
    Pick<IntegratedNetwork, "publicAddress" | "generation" | "lanAccess">
  >,
) {
  const temporary = current.path + "." + randomBytes(12).toString("hex");
  try {
    writeFileSync(
      temporary,
      JSON.stringify({
        publicAddress: current.publicAddress,
        ...(current.generation && { generation: current.generation }),
        lanAccess: current.lanAccess,
        ...change,
      }),
      { mode: 0o600, flag: "wx" },
    );
    renameSync(temporary, current.path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Judges each new connection by its socket address. Headers can't make a peer
 * local here. The host's loopback connections always stay open (02 A-61).
 */
export function admitConnection(socket: Socket) {
  if (!network || loopbackPeer(socket.remoteAddress)) return;
  if (!network.lanAccess) {
    socket.destroy();
    return;
  }
  remoteSockets.add(socket);
  socket.once("close", () => remoteSockets.delete(socket));
}

function loopbackPeer(address: string | undefined) {
  const peer = address?.replace(/^::ffff:/, "") ?? "";
  return peer === "::1" || /^127\./.test(peer);
}

export function setLanAccess(enabled: boolean) {
  if (!network)
    throw new CommandError(
      "not_found",
      "Integrated server settings are unavailable.",
      404,
    );
  if (network.lanAccess !== enabled) {
    saveNetwork(network, { lanAccess: enabled });
    network.lanAccess = enabled;
  }
  if (!enabled) for (const socket of remoteSockets) socket.destroy();
  const result = integratedSettings();
  if (!result) throw new Error("Missing integrated server configuration.");
  return result;
}
