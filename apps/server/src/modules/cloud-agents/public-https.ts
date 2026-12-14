import { lookup } from "node:dns";
import { request } from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

// Requests the server makes to addresses an outside party chose: a client's
// OAuth metadata document and an MCP Events callback (P-271). Only HTTPS on
// port 443 to public unicast addresses, checked on the address the socket
// actually connects to, without following redirects.
export class PublicHttpsError extends Error {
  constructor(
    readonly reason:
      | "invalid_url"
      | "non_public_address"
      | "unreachable"
      | "timeout"
      | "too_large",
  ) {
    super(reason);
  }
}

const isPublic = (address: string) =>
  ipaddr.isValid(address) && ipaddr.process(address).range() === "unicast";

// DNS resolution and the HTTPS client. Tests swap them to reach a local server
// under a public name; the URL and address checks here still run.
let transport = { resolve: lookup, request };
export function setPublicHttpsTransportForTests(next: typeof transport) {
  const previous = transport;
  transport = next;
  return () => {
    transport = previous;
  };
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  transport.resolve(
    hostname,
    { all: true, family: options.family ?? 0 },
    (error, all) => {
      if (error) return callback(error, "", 0);
      if (!all.length || all.some((entry) => !isPublic(entry.address)))
        return callback(new PublicHttpsError("non_public_address"), "", 0);
      if (options.all) return callback(null, all);
      const [first] = all;
      callback(null, first?.address ?? "", first?.family ?? 4);
    },
  );
};

export function publicHttpsUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PublicHttpsError("invalid_url");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username ||
    url.password ||
    url.hash ||
    !host ||
    (ipaddr.isValid(host) && !isPublic(host))
  )
    throw new PublicHttpsError("invalid_url");
  return url;
}

export function publicHttpsRequest(
  target: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxBytes: number;
  },
) {
  const url = publicHttpsUrl(target);
  return new Promise<{ status: number; body: string; ms: number }>(
    (resolve, reject) => {
      const started = Date.now();
      const outgoing = transport.request(
        url,
        {
          method: init.method,
          headers: init.headers,
          lookup: publicLookup,
          agent: false,
          timeout: init.timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > init.maxBytes) {
              response.destroy();
              reject(new PublicHttpsError("too_large"));
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
              ms: Date.now() - started,
            }),
          );
          response.on("error", () =>
            reject(new PublicHttpsError("unreachable")),
          );
        },
      );
      outgoing.on("timeout", () => {
        outgoing.destroy();
        reject(new PublicHttpsError("timeout"));
      });
      outgoing.on("error", (error) =>
        reject(
          error instanceof PublicHttpsError
            ? error
            : new PublicHttpsError("unreachable"),
        ),
      );
      outgoing.end(init.body);
    },
  );
}
