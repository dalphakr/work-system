/** One saved registration as the desktop registration list reports it. */
export interface SavedRegistration {
  origin: string;
  workspaceId: string;
  memberId: string;
  /** Verified alternate origins belonging to the same server (02 A-63 1). */
  verifiedOrigins?: readonly string[];
  /** The registration the workspace window shows now. */
  current?: boolean;
  /** Milliseconds since the epoch when this registration was last opened. */
  lastUsedAt?: number;
}

export type AddressPlan<Registration extends SavedRegistration> =
  /** Open the server, keeping only an invite, reset, or location path. */
  | { kind: "connect"; address: string }
  /** Switch to a saved registration and open the path there. */
  | { kind: "select"; registration: Registration; path: string }
  /** No registration for this server: fill Add a workspace with the server. */
  | { kind: "add"; server: string; path: string };

const accountLink = /^\/(invite|reset)\/[^/]+\/?$/;
const scheme = /^[a-z][a-z\d+.-]*:\/\//i;

/** Reads `worksystem://open?url=…` (A-56). Other input is returned as typed. */
function unwrapAppLink(input: string) {
  const text = input.trim();
  if (!/^worksystem:/i.test(text)) return text;
  try {
    const link = new URL(text);
    return link.hostname === "open"
      ? (link.searchParams.get("url")?.trim() ?? "")
      : "";
  } catch {
    return "";
  }
}

/**
 * Decides how the app opens a Work System address (A-10, A-58).
 * `typed` is the Add a workspace field. `link` is an address the app received.
 */
export function planAddress<Registration extends SavedRegistration>(
  input: string,
  source: "typed" | "link",
  registrations: readonly Registration[],
): AddressPlan<Registration> {
  const text = unwrapAppLink(input);
  const hasScheme = scheme.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return { kind: "connect", address: text };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { kind: "connect", address: text };
  // Without a scheme the desktop tries https first, then http (A-10).
  const server = hasScheme ? url.origin : url.host;
  if (accountLink.test(url.pathname))
    return { kind: "connect", address: server + url.pathname };
  if (source === "typed") return { kind: "connect", address: server };
  const path = url.pathname + url.search + url.hash;
  const matchesServer = (candidateOrigin: string) => {
    if (hasScheme) return candidateOrigin === server;
    try {
      return new URL(candidateOrigin).host === server;
    } catch {
      return false;
    }
  };
  const sameServer = registrations.filter(
    (registration) =>
      matchesServer(registration.origin) ||
      (registration.verifiedOrigins?.some(matchesServer) ?? false),
  );
  const registration =
    sameServer.find((candidate) => candidate.current) ??
    sameServer.reduce<Registration | undefined>(
      (latest, candidate) =>
        (candidate.lastUsedAt ?? 0) > (latest?.lastUsedAt ?? 0)
          ? candidate
          : latest,
      sameServer[0],
    );
  return registration
    ? { kind: "select", registration, path }
    : { kind: "add", server, path };
}
