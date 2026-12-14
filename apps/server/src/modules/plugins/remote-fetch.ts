import { lookup } from "node:dns";
import { isIP } from "node:net";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { remoteMcpUrl } from "@work-system/protocol/plugins";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { CommandError } from "../../registry.ts";

const denied = () =>
  new CommandError(
    "invalid_plugin",
    "Use a publicly routable HTTPS endpoint.",
    422,
  );
function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return (
    ip.range() === "unicast" &&
    (!(ip instanceof ipaddr.IPv6) || (ip.parts[0] ?? 0) >>> 13 === 1)
  );
}
// Resolve inside the connector so that TLS connects to the address we checked.
const dispatcher = new Agent({
  maxResponseSize: 16 * 1024 * 1024,
  connect: {
    lookup(host, options, done) {
      lookup(host, { ...options, all: true }, (error, answers) => {
        if (
          error ||
          !answers.length ||
          answers.some((row) => !publicAddress(row.address))
        )
          return done(error ?? denied(), "", 0);
        if (options.all) return done(null, answers);
        const first = answers[0];
        if (!first) return done(denied(), "", 0);
        done(null, first.address, first.family);
      });
    },
  },
});
export function checkedRemoteUrl(input: string | URL) {
  const parsed = remoteMcpUrl.safeParse(String(input));
  if (!parsed.success) throw denied();
  const url = new URL(parsed.data),
    host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !publicAddress(host)) throw denied();
  return url;
}
export const remoteFetch: FetchLike = async (input, init) => {
  const url = checkedRemoteUrl(input instanceof Request ? input.url : input);
  const options = {
    ...init,
    dispatcher,
    redirect: "manual" as const,
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(60000)])
      : AbortSignal.timeout(60000),
  };
  return fetch(url, options);
};
