import type { PushDestination } from "@work-system/protocol/push";

export interface PushAlert extends PushDestination {
  binding: string;
  noticeId: string;
  viewDigest?: string;
  // An APNs device token or a registered Firebase installation ID.
  address: string;
  title: string;
  body: string;
  sound: boolean;
  expiresAt: number;
}

export type DeliveryResult =
  | { state: "sent" | "drop" }
  | { state: "invalid"; invalidSince?: number }
  | { state: "retry"; afterMs?: number };

export interface PushTransport {
  status(target: PushDestination): {
    available: boolean;
    projectNumber?: string;
  };
  send(alert: PushAlert, signal: AbortSignal): Promise<DeliveryResult>;
  close(): void;
}

export interface ProviderReply {
  status: number;
  body: unknown;
  retryAfter?: string;
}
export function jsonBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
export function retryAfter(value?: string) {
  if (!value) return;
  if (/^\d{1,10}$/.test(value)) return Number(value) * 1000;
  const until = Date.parse(value);
  return Number.isNaN(until) ? undefined : Math.max(0, until - Date.now());
}
export function routingData(note: PushAlert) {
  return {
    wsBinding: note.binding,
    wsNoticeId: note.noticeId,
    ...(note.viewDigest && { wsView: note.viewDigest }),
  };
}
export function jwtPart(value: object) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
