import ipaddr from "ipaddr.js";
import {
  integratedPublicAddress,
  requireShareOrigin,
} from "./integrated-network.ts";
import { CommandError } from "./registry.js";

type Header = string | string[] | null | undefined;
type ParsedIp = ipaddr.IPv4 | ipaddr.IPv6;
type TrustedProxyRange = [ipaddr.IPv4, number] | [ipaddr.IPv6, number];

function parseIp(raw: string | undefined): ParsedIp | null {
  const trimmed = raw?.trim();
  if (!trimmed || !ipaddr.isValid(trimmed)) return null;
  try {
    return ipaddr.process(trimmed);
  } catch {
    return null;
  }
}

function isLoopbackIp(ip: ParsedIp): boolean {
  return ip.range() === "loopback";
}

function parseTrustedProxies(raw: string | undefined): TrustedProxyRange[] {
  if (!raw?.trim()) return [];
  const ranges: TrustedProxyRange[] = [];
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) {
      throw new Error(
        "WORK_SYSTEM_TRUSTED_PROXIES must be a comma-separated list of IP addresses or CIDR ranges.",
      );
    }
    if (token.includes("/")) {
      let parsed: [ParsedIp, number];
      try {
        parsed = ipaddr.parseCIDR(token);
      } catch {
        throw new Error(
          `Invalid entry in WORK_SYSTEM_TRUSTED_PROXIES: ${token}`,
        );
      }
      const [addr, prefix] = parsed;
      if (prefix === 0) {
        throw new Error(
          "WORK_SYSTEM_TRUSTED_PROXIES must not include a /0 wildcard range.",
        );
      }
      if (addr instanceof ipaddr.IPv6 && addr.isIPv4MappedAddress()) {
        if (prefix <= 96) {
          throw new Error(
            `Invalid IPv4-mapped CIDR in WORK_SYSTEM_TRUSTED_PROXIES: ${token}`,
          );
        }
        ranges.push([addr.toIPv4Address(), prefix - 96]);
      } else if (addr instanceof ipaddr.IPv4) {
        ranges.push([addr, prefix]);
      } else {
        ranges.push([addr, prefix]);
      }
    } else {
      const ip = parseIp(token);
      if (!ip) {
        throw new Error(
          `Invalid entry in WORK_SYSTEM_TRUSTED_PROXIES: ${token}`,
        );
      }
      ranges.push(ip instanceof ipaddr.IPv4 ? [ip, 32] : [ip, 128]);
    }
  }
  return ranges;
}

function matchesTrustedRange(
  ip: ParsedIp,
  ranges: readonly TrustedProxyRange[],
): boolean {
  return ranges.some(([net, prefix]) =>
    ip instanceof ipaddr.IPv4 && net instanceof ipaddr.IPv4
      ? ip.match(net, prefix)
      : ip instanceof ipaddr.IPv6 && net instanceof ipaddr.IPv6
        ? ip.match(net, prefix)
        : false,
  );
}

export type OriginPolicyOptions = {
  publicUrl?: string;
  trustedProxies?: string;
  // Opt-in for a CloudFront distribution in front of a trusted load balancer.
  // CloudFront sets CloudFront-Viewer-Address to the viewer IP and source
  // port, while X-Forwarded-For ends at a CloudFront edge address that is not
  // a trusted proxy.
  trustCloudFrontViewerAddress?: boolean;
};

// CloudFront sends "<ip>:<port>". An IPv6 address also contains colons, so the
// port is the digits after the last colon. A real viewer is never loopback;
// accepting one would let a request that carries the origin guard pass
// isLocal and skip the setup code, so it falls back to X-Forwarded-For.
function parseViewerAddress(raw: Header): ParsedIp | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const match = /^\[?([^\]]+?)\]?:\d{1,5}$/.exec(value?.trim() ?? "");
  const ip = match ? parseIp(match[1]) : null;
  return ip && !isLoopbackIp(ip) ? ip : null;
}

export function createOriginPolicy(options: OriginPolicyOptions = {}) {
  const configured = options.publicUrl ? new URL(options.publicUrl) : undefined;
  if (
    configured &&
    (!["https:", "http:"].includes(configured.protocol) ||
      configured.username ||
      configured.password ||
      configured.search ||
      configured.hash)
  ) {
    throw new Error(
      "WORK_SYSTEM_PUBLIC_URL must be an HTTP or HTTPS address without credentials.",
    );
  }
  const trustedRanges = parseTrustedProxies(options.trustedProxies);

  // Without WORK_SYSTEM_TRUSTED_PROXIES, only loopback is trusted (and only
  // when WORK_SYSTEM_PUBLIC_URL is set for X-Forwarded-For), keeping the
  // existing threat model unchanged.
  const isTrustedForwarder = (ip: ParsedIp) =>
    (Boolean(configured) && isLoopbackIp(ip)) ||
    matchesTrustedRange(ip, trustedRanges);
  const isTrustedOriginProxy = (ip: ParsedIp) =>
    isLoopbackIp(ip) || matchesTrustedRange(ip, trustedRanges);

  return {
    trustedProxy(peer: string | undefined) {
      const ip = parseIp(peer);
      return ip !== null && isTrustedOriginProxy(ip);
    },
    configuredPublicOrigin(): string | undefined {
      return configured?.origin;
    },
    configuredHttpsOrigin(): string | undefined {
      return configured?.protocol === "https:" ? configured.origin : undefined;
    },
    externalLinkOrigin(origin: string): string {
      return configured?.origin ?? origin;
    },
    // Behind a trusted reverse proxy (loopback or WORK_SYSTEM_TRUSTED_PROXIES),
    // walk X-Forwarded-For from right to left past trusted proxy hops and stop
    // at the first untrusted client address. Any malformed hop aborts walking
    // so an attacker cannot spoof earlier entries.
    clientAddress(
      peer: string,
      forwardedFor: Header,
      viewerAddress?: Header,
    ): string {
      const peerIp = parseIp(peer);
      if (!peerIp || !isTrustedForwarder(peerIp)) return peer;
      if (options.trustCloudFrontViewerAddress) {
        const viewer = parseViewerAddress(viewerAddress);
        if (viewer) return viewer.toString();
      }
      const raw = Array.isArray(forwardedFor)
        ? forwardedFor.join(",")
        : forwardedFor;
      if (!raw?.trim()) return peer;
      const parts = raw.split(",");
      let lastValid: string | undefined;
      for (let i = parts.length - 1; i >= 0; i--) {
        const parsed = parseIp(parts[i]);
        if (!parsed) return lastValid ?? peer;
        const normalized = parsed.toString();
        if (i > 0 && isTrustedForwarder(parsed)) {
          lastValid = normalized;
          continue;
        }
        return normalized;
      }
      return lastValid ?? peer;
    },
    requestOrigin(
      url: URL,
      peer: string | undefined,
      forwardedHost: Header,
    ): string {
      const peerIp = parseIp(peer);
      if (
        peerIp &&
        isTrustedOriginProxy(peerIp) &&
        configured?.protocol === "https:"
      ) {
        // Only the explicitly configured host can select the HTTPS origin.
        if (
          url.host === configured.host ||
          (typeof forwardedHost === "string" &&
            forwardedHost.trim().toLowerCase() === configured.host)
        ) {
          return configured.origin;
        }
      }
      return url.origin;
    },
  };
}

const defaultPolicy = createOriginPolicy({
  publicUrl: process.env.WORK_SYSTEM_PUBLIC_URL,
  trustedProxies: process.env.WORK_SYSTEM_TRUSTED_PROXIES,
  trustCloudFrontViewerAddress:
    process.env.WORK_SYSTEM_TRUST_CLOUDFRONT_VIEWER_ADDRESS === "true",
});

let cachedPublic: string | null | undefined;
let integratedPolicy: ReturnType<typeof createOriginPolicy>;
function activePolicy() {
  const address = integratedPublicAddress();
  if (address === undefined) return defaultPolicy;
  if (address !== cachedPublic || !integratedPolicy) {
    integratedPolicy = createOriginPolicy({
      publicUrl: address ?? undefined,
      trustedProxies: process.env.WORK_SYSTEM_TRUSTED_PROXIES,
    });
    cachedPublic = address;
  }
  return integratedPolicy;
}
export function sharedLinkOrigin(origin: string) {
  return requireShareOrigin(defaultPolicy.externalLinkOrigin(origin));
}
export function trustedProxy(peer: string | undefined) {
  return activePolicy().trustedProxy(peer);
}
export function configuredPublicOrigin(): string | undefined {
  return activePolicy().configuredPublicOrigin();
}
export function configuredHttpsOrigin(): string | undefined {
  return activePolicy().configuredHttpsOrigin();
}

export function externalLinkOrigin(requestOrigin: string): string {
  return activePolicy().externalLinkOrigin(requestOrigin);
}

export function clientAddress(
  peer: string,
  forwardedFor: string | null,
  viewerAddress: string | null,
) {
  return activePolicy().clientAddress(peer, forwardedFor, viewerAddress);
}

export function requestOrigin(
  url: URL,
  peer: string | undefined,
  forwardedHost: Header,
): string {
  return activePolicy().requestOrigin(url, peer, forwardedHost);
}

export function checkBrowserOrigin(
  expected: string,
  origin: Header,
  fetchSite: Header,
) {
  if (
    origin != null
      ? origin !== expected
      : fetchSite != null && fetchSite !== "same-origin"
  ) {
    throw new CommandError("forbidden", "Origin mismatch.", 403);
  }
}
