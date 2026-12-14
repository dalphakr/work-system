import ipaddr from "ipaddr.js";
import { CommandError } from "./registry.ts";

// Cloud instance metadata services. Private and loopback addresses stay
// reachable because Local LLM providers run there.
const metadataAddresses = new Set(
  [
    "169.254.169.254",
    "169.254.170.2",
    "169.254.170.23",
    "100.100.100.200",
    "fd00:ec2::254",
    "fd00:ec2::23",
  ].map((address) => ipaddr.parse(address).toNormalizedString()),
);
export function metadataAddress(address: string) {
  return metadataAddresses.has(ipaddr.process(address).toNormalizedString());
}
export const metadataDenied = () =>
  new CommandError(
    "invalid_input",
    "The server can't connect to this address.",
  );
