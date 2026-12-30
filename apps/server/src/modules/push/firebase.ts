import { type KeyObject, sign } from "node:crypto";
import { z } from "zod";
import {
  type DeliveryResult,
  jsonBody,
  jwtPart,
  type PushAlert,
  retryAfter,
  routingData,
} from "./transport.ts";

const access = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});
const failure = z.object({
  error: z.object({ details: z.array(z.unknown()).optional() }),
});
const fcmError = z.object({
  "@type": z.literal("type.googleapis.com/google.firebase.fcm.v1.FcmError"),
  errorCode: z.string(),
});
const sent = z.object({ name: z.string().min(1) });
const oauth = "https://oauth2.googleapis.com/token";

export function firebaseProvider(
  project: string,
  email: string,
  key: KeyObject,
  post: typeof fetch = fetch,
) {
  const url = `https://fcm.googleapis.com/v1/projects/${project}/messages:send`;
  let cached: { value: string; renew: number } | undefined;
  let pending: Promise<string> | undefined;
  async function authorize() {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: oauth,
      iat: now,
      exp: now + 3600,
    };
    const input = `${jwtPart({ alg: "RS256", typ: "JWT" })}.${jwtPart(claims)}`;
    const assertion =
      input +
      "." +
      sign("sha256", Buffer.from(input), key).toString("base64url");
    // Never follow a redirect with a service account assertion or Bearer token.
    const response = await post(oauth, {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const parsed = access.safeParse(jsonBody(await response.text()));
    if (!response.ok || !parsed.success)
      throw new Error("FCM authorization failed.");
    cached = {
      value: parsed.data.access_token,
      renew: (now + Math.min(3600, parsed.data.expires_in) - 120) * 1000,
    };
    return cached.value;
  }
  function token() {
    if (cached && cached.renew > Date.now()) return cached.value;
    pending ??= authorize().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  return async (
    note: PushAlert,
    signal: AbortSignal,
  ): Promise<DeliveryResult> => {
    const bearer = await token();
    const seconds = Math.floor((note.expiresAt - Date.now()) / 1000);
    if (seconds < 1) return { state: "drop" };
    // Deliver immediately to the messaging service, including with no Activity.
    // Check the current login and preview preference before posting to Android.
    const body = JSON.stringify({
      message: {
        fid: note.address,
        data: {
          ...routingData(note),
          wsTitle: note.title,
          wsBody: note.body,
          wsChannel: note.sound ? "work-system.messages" : "work-system.silent",
        },
        android: { priority: "HIGH", ttl: `${seconds}s` },
      },
    });
    const response = await post(url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        authorization: `Bearer ${bearer}`,
      },
      body,
    });
    const value = jsonBody(await response.text());
    if (response.ok)
      return { state: sent.safeParse(value).success ? "sent" : "retry" };
    if (
      response.status === 404 &&
      failure
        .safeParse(value)
        .data?.error.details?.some(
          (detail) =>
            fcmError.safeParse(detail).data?.errorCode === "UNREGISTERED",
        )
    )
      return { state: "invalid" };
    if (response.status === 401 && cached?.value === bearer) cached = undefined;
    if (
      response.status === 429 ||
      response.status === 401 ||
      response.status === 403 ||
      response.status === 408 ||
      response.status >= 500
    ) {
      const wait = retryAfter(response.headers.get("retry-after") ?? undefined);
      return {
        state: "retry",
        afterMs: response.status === 429 ? Math.max(60000, wait ?? 0) : wait,
      };
    }
    return { state: "drop" };
  };
}
