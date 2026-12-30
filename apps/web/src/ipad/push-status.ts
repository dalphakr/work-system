import type { TabletPush } from "@work-system/ui/screens/notifications/device-settings";
import { useSyncExternalStore } from "react";
import { padAction } from "./native.ts";
import { isIPad } from "./platform.ts";

type State = TabletPush["state"] | "active";
const changed = "work-system:ipad-push-changed";
const listeners = new Set<() => void>();
let revision = 0;
let account: string | undefined;
let snapshot: TabletPush | undefined;

function publish(state?: State) {
  snapshot =
    state && state !== "active" ? { state, onRetry: retry } : undefined;
  for (const notify of listeners) notify();
}

function update(value: unknown) {
  const risk = snapshot?.state === "sync" || snapshot?.state === "saving";
  switch (value) {
    case "active":
    case "sync":
    case "saving":
    case "failed":
    case "unavailable":
      publish(value);
      break;
    case "pending":
      publish(risk ? "saving" : "pending");
      break;
    default:
      // A failed read is not confirmation that an opt-out reached the server.
      publish(risk ? "sync" : "unavailable");
  }
}

async function refresh() {
  const request = ++revision;
  const value = await padAction<unknown>("notices.pushStatus").catch(
    () => null,
  );
  if (request === revision) update(value);
}

async function retry() {
  const prior = snapshot?.state;
  if (prior !== "failed" && prior !== "sync") return;
  const request = ++revision;
  publish(prior === "sync" ? "saving" : "pending");
  // Acknowledgement only schedules the native read. Wait for push-changed.
  const scheduled = await padAction<boolean>("notices.pushRetry").catch(
    () => false,
  );
  if (request === revision && scheduled !== true) publish(prior);
}

function reset() {
  revision++;
  account = undefined;
  window.removeEventListener("focus", refresh);
  window.removeEventListener(changed, refresh);
  publish();
}

export async function startTabletNotices(accountId: string) {
  reset();
  const request = revision;
  const permission = await padAction<string>("notices.start", { accountId });
  if (request === revision) {
    account = accountId;
    window.addEventListener("focus", refresh);
    window.addEventListener(changed, refresh);
    void refresh();
  }
  return permission;
}

export function stopTabletNotices() {
  reset();
  return padAction<void>("notices.stop");
}

function subscribe(listener: () => void) {
  if (!isIPad()) return () => {};
  listeners.add(listener);
  if (account) void refresh();
  return () => listeners.delete(listener);
}

export function useTabletPush(accountId: string) {
  return useSyncExternalStore(
    subscribe,
    () => (account === accountId ? snapshot : undefined),
    () => undefined,
  );
}
