export type WorkspaceLink = {
  origin: string;
  insecure: boolean;
  account?: { action: "invite" | "reset"; token: string };
  destination?: { kind: "thread" | "channel"; id: string };
};

export function localHost(host: string) {
  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".local") || name === "[::1]")
    return true;
  if (/^\[(?:f[cd][a-f0-9]{2}|fe[89ab][a-f0-9]):[a-f0-9:]+\]$/.test(name))
    return true;
  const parts = name.split(".");
  if (
    parts.length !== 4 ||
    parts.some((v) => !/^(0|[1-9]\d?\d?)$/.test(v) || Number(v) > 255)
  )
    return false;
  const first = Number(parts[0]),
    second = Number(parts[1]);
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

/** Accept workspace roots or links created by this product. Never forward one workspace's token to another. */
export function parseWorkspaceLink(input: string): WorkspaceLink {
  const address = input.trim();
  if (!address || /[\s\\]/.test(address) || address.length > 8192)
    throw new Error("Enter the workspace address.");
  let url: URL;
  try {
    url = new URL(address.includes("://") ? address : `https://${address}`);
  } catch {
    throw new Error("Check the workspace address.");
  }
  const insecure = url.protocol === "http:";
  if (
    url.username ||
    url.password ||
    url.search ||
    !url.hostname ||
    url.port === "0" ||
    (insecure ? !localHost(url.hostname) : url.protocol !== "https:")
  )
    throw new Error(
      "Use an HTTPS address, or a local address on a trusted network.",
    );
  const result: WorkspaceLink = { origin: url.origin, insecure };
  if (url.pathname !== "/") {
    const match = /^\/(invite|reset)\/([^/]+)\/?$/.exec(url.pathname);
    if (!match?.[2] || url.hash)
      throw new Error(
        "Enter the workspace address or a valid invite or reset link.",
      );
    result.account = {
      action: match[1] === "invite" ? "invite" : "reset",
      token: decodeURIComponent(match[2]),
    };
  }
  if (url.hash) {
    const match = /^#\/(thread|channel)\/([\w-]+)$/.exec(url.hash);
    if (!match?.[2])
      throw new Error("Use the address from your workspace administrator.");
    result.destination = {
      kind: match[1] === "thread" ? "thread" : "channel",
      id: match[2],
    };
  }
  return result;
}
