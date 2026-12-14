import { hostname, networkInterfaces } from "node:os";
import ipaddr from "ipaddr.js";
import { integratedSettings } from "./integrated-network.ts";
import { configuredPublicOrigin } from "./public-origin.js";

function formatHost(host: string) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * Origins this server is authorized to sign in `/.well-known/work-system/identity/proof` (02 A-63).
 * Integrated servers sign only their active public or LAN origins. Standalone servers sign
 * `WORK_SYSTEM_PUBLIC_URL` when configured, or their actual direct listening origins otherwise.
 */
export function allowedStandaloneProofOrigins(
  bind: string,
  port: number,
  configured = configuredPublicOrigin(),
): Set<string> {
  if (configured) return new Set([configured]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return new Set();
  const origins = new Set<string>();
  const normalizedBind = bind.replace(/^\[|\]$/g, "");
  const wildcard = normalizedBind === "0.0.0.0" || normalizedBind === "::";
  const bindIp = ipaddr.isValid(normalizedBind)
    ? ipaddr.process(normalizedBind)
    : null;
  const loopback =
    wildcard ||
    normalizedBind === "localhost" ||
    bindIp?.range() === "loopback";
  if (loopback) {
    origins.add(`http://127.0.0.1:${port}`);
    origins.add(`http://localhost:${port}`);
    origins.add(`http://[::1]:${port}`);
  }
  const lan =
    wildcard ||
    (bindIp !== null &&
      !["loopback", "linkLocal", "unspecified", "multicast"].includes(
        bindIp.range(),
      ));
  if (lan) {
    let hasLanIp = false;
    for (const group of Object.values(networkInterfaces())) {
      for (const nic of group ?? []) {
        if (
          nic.internal ||
          (!wildcard && nic.address !== normalizedBind) ||
          (nic.family === "IPv6" && normalizedBind === "0.0.0.0")
        )
          continue;
        if (
          ["loopback", "linkLocal", "unspecified", "multicast"].includes(
            ipaddr.process(nic.address).range(),
          )
        )
          continue;
        hasLanIp = true;
        origins.add(`http://${formatHost(nic.address)}:${port}`);
      }
    }
    const name = process.env.WORK_SYSTEM_LAN_NAME ?? hostname();
    if (
      hasLanIp &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/i.test(name)
    ) {
      origins.add(`http://${name.toLowerCase()}:${port}`);
    }
  }
  if (!wildcard && normalizedBind) {
    origins.add(`http://${formatHost(normalizedBind)}:${port}`);
  }
  return origins;
}

export function isAllowedProofOrigin(
  origin: string,
  bind: string,
  port: number,
): boolean {
  const settings = integratedSettings();
  if (settings) {
    return [
      settings.publicAddress,
      settings.lanNameOrigin,
      ...settings.lanIpOrigins,
    ].includes(origin);
  }
  return allowedStandaloneProofOrigins(bind, port).has(origin);
}
