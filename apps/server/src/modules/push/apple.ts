import { type KeyObject, sign } from "node:crypto";
import { type ClientHttp2Session, connect } from "node:http2";
import { z } from "zod";
import {
  type DeliveryResult,
  jsonBody,
  jwtPart,
  type ProviderReply,
  type PushAlert,
  retryAfter,
  routingData,
} from "./transport.ts";

export type AppleAuth =
  | { teamId: string; keyId: string; key: KeyObject }
  | { cert: string; key: string };
type Post = (
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
) => Promise<ProviderReply>;

const failure = z.object({
  reason: z.string(),
  timestamp: z.number().optional(),
});
function response(reply: ProviderReply): DeliveryResult {
  if (reply.status === 200) return { state: "sent" };
  const error = failure.safeParse(reply.body);
  if (
    reply.status === 410 &&
    error.success &&
    error.data.reason === "Unregistered"
  )
    return { state: "invalid", invalidSince: error.data.timestamp };
  if (
    reply.status === 429 ||
    reply.status >= 500 ||
    reply.status === 403 ||
    reply.status === 408
  )
    return { state: "retry", afterMs: retryAfter(reply.retryAfter) };
  // BadDeviceToken can also mean a wrong topic or environment. Only a
  // definitive unregistration may remove a device.
  return { state: "drop" };
}

function applePost(
  session: ClientHttp2Session,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
) {
  return new Promise<ProviderReply>((resolve, reject) => {
    const stream = session.request(headers, { signal });
    let status = 0,
      retryAfter: string | undefined;
    let data = "";
    stream.once("response", (h) => {
      status = h[":status"] ?? 0;
      retryAfter = h["retry-after"];
    });
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      if (data.length + chunk.length > 16384)
        stream.destroy(new Error("Unexpected response size."));
      else data += chunk;
    });
    stream.once("error", reject);
    const interrupted = () => reject(new Error("Push response interrupted."));
    stream.once("aborted", interrupted);
    stream.once("close", interrupted);
    stream.once("end", () => {
      if (!status || stream.rstCode) interrupted();
      else resolve({ status, body: jsonBody(data), retryAfter });
    });
    stream.end(body);
  });
}

export function appleProvider(
  environment: "production" | "sandbox",
  topic: string,
  auth: AppleAuth,
  override?: Post,
) {
  const origin =
    environment === "production"
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com";
  const sessions = new Set<ClientHttp2Session>();
  let active: ClientHttp2Session | undefined;
  let jwt: { at: number; value: string } | undefined;
  function connection() {
    if (active && !active.closed && !active.destroyed) return active;
    const session = connect(
      origin,
      "cert" in auth ? { cert: auth.cert, key: auth.key } : {},
    );
    active = session;
    sessions.add(session);
    session.on("goaway", () => {
      if (active === session) active = undefined;
      session.close();
    });
    session.on("error", () => session.destroy());
    session.once("close", () => sessions.delete(session));
    session.setTimeout(90_000, () => session.close());
    return session;
  }
  return {
    async send(note: PushAlert, signal: AbortSignal): Promise<DeliveryResult> {
      const headers: Record<string, string> = {
        ":method": "POST",
        ":path": `/3/device/${note.address}`,
        "apns-topic": topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(note.expiresAt / 1000)),
        "apns-collapse-id": note.noticeId,
        "content-type": "application/json",
      };
      if ("teamId" in auth) {
        const at = Math.floor(Date.now() / 1000);
        if (!jwt || jwt.at > at || at - jwt.at >= 45 * 60) {
          const input =
            jwtPart({ alg: "ES256", kid: auth.keyId }) +
            "." +
            jwtPart({ iss: auth.teamId, iat: at });
          const signature = sign("sha256", Buffer.from(input), {
            key: auth.key,
            dsaEncoding: "ieee-p1363",
          });
          jwt = { at, value: `${input}.${signature.toString("base64url")}` };
        }
        headers.authorization = `bearer ${jwt.value}`;
      }
      const body = JSON.stringify({
        aps: {
          alert: { title: note.title, body: note.body },
          ...(note.sound ? { sound: "default" } : {}),
        },
        ...routingData(note),
      });
      if (Buffer.byteLength(body) > 4096) return { state: "drop" };
      const reply = await (override
        ? override(headers, body, signal)
        : applePost(connection(), headers, body, signal));
      if (
        reply.status === 403 &&
        failure.safeParse(reply.body).data?.reason === "ExpiredProviderToken" &&
        headers.authorization === `bearer ${jwt?.value}`
      )
        jwt = undefined;
      return response(reply);
    },
    close() {
      for (const session of sessions) session.destroy();
      active = undefined;
    },
  };
}
