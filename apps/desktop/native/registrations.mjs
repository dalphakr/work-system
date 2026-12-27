import { WebSocket } from "ws";
import {
  fetchAndProveServerIdentity,
  validServerIdentity,
} from "./server-identity.mjs";

export const keyOf = ({ origin, workspaceId, memberId }) =>
  JSON.stringify([origin, workspaceId, memberId]);

export function validWorkspaceName(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

export async function remoteCommand(origin, cookie, name, signal) {
  const response = await fetch(origin + "/api/commands/" + name, {
    method: "POST",
    redirect: "error",
    headers: { cookie, "content-type": "application/json", origin },
    body: "{}",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
      : AbortSignal.timeout(6000),
  });
  if (!response.ok) {
    const error = new Error("Workspace request failed.");
    error.status = response.status;
    throw error;
  }
  return response.json();
}

// Each listener owns exactly one server-issued session. Stale responses cannot update its replacement.
export class Registrations {
  constructor(changed, ended, renamed, pinned) {
    this.rows = new Map();
    this.changed = changed;
    this.ended = ended;
    this.renamed = renamed;
    this.pinned = pinned;
  }

  applyWorkspaceName(state, rawName) {
    const workspaceName = validWorkspaceName(rawName);
    if (!workspaceName || state.record.workspaceName === workspaceName) return;
    state.record = { ...state.record, workspaceName };
    this.renamed?.({
      origin: state.record.origin,
      workspaceId: state.record.workspaceId,
      memberId: state.record.memberId,
      workspaceName,
    });
    if (state.count !== undefined) this.changed();
  }

  applyMemberEmail(state, member) {
    if (
      member?.id !== state.record.memberId ||
      typeof member.email !== "string" ||
      !member.email.trim() ||
      member.email === state.record.memberEmail
    )
      return;
    state.record = { ...state.record, memberEmail: member.email };
    this.changed();
  }

  watch(record) {
    const key = keyOf(record);
    const existing = this.rows.get(key);
    if (
      existing?.record.cookie === record.cookie &&
      existing.record.slot === record.slot
    ) {
      const nextName =
        validWorkspaceName(record.workspaceName) ??
        existing.record.workspaceName;
      const nextEmail = record.memberEmail || existing.record.memberEmail;
      if (
        existing.record.workspaceName !== nextName ||
        existing.record.memberEmail !== nextEmail
      ) {
        existing.record = {
          ...existing.record,
          workspaceName: nextName,
          memberEmail: nextEmail,
        };
        if (existing.count !== undefined) this.changed();
      }
      return;
    }
    this.drop(key);
    if (!record.cookie) return;
    const state = {
      record: { ...record },
      abort: new AbortController(),
      count: undefined,
      cursor: 0,
      retry: 1000,
    };
    this.rows.set(key, state);
    void this.update(state);
  }

  snapshot() {
    return [...this.rows.values()]
      .filter((r) => r.count !== undefined)
      .map(({ record, count }) => ({
        origin: record.origin,
        workspaceId: record.workspaceId,
        memberId: record.memberId,
        workspaceName: record.workspaceName,
        memberEmail: record.memberEmail,
        notifications: count,
      }));
  }

  drop(key, notify = true) {
    const state = this.rows.get(key);
    if (!state) return;
    this.rows.delete(key);
    state.abort.abort();
    clearTimeout(state.timer);
    state.ws?.terminate();
    if (notify) this.changed();
  }

  close() {
    // The window may already belong to the next gateway during shutdown.
    for (const key of this.rows.keys()) this.drop(key, false);
  }

  schedule(state, delay) {
    if (state.abort.signal.aborted || state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      void this.update(state);
    }, delay);
    state.timer.unref();
  }

  async update(state) {
    if (state.busy) {
      state.dirty = true;
      return;
    }
    state.busy = true;
    const { origin, cookie, workspaceId, memberId } = state.record;
    const signal = state.abort.signal;
    try {
      // Confirm the account once per event connection. While the connection stays open,
      // an event only needs a fresh count; a revoked session answers it with 401.
      if (!state.verified) {
        const me = await remoteCommand(origin, cookie, "me.get", signal);
        if (signal.aborted) return;
        if (me.member?.id !== memberId || me.workspace?.id !== workspaceId) {
          this.expire(state);
          return;
        }
        this.applyWorkspaceName(state, me.workspace?.name);
        this.applyMemberEmail(state, me.member);
        state.verified = true;
        if (
          !validServerIdentity(state.record.serverIdentity) &&
          !state.identityChecked
        ) {
          state.identityChecked = true;
          const identity = await fetchAndProveServerIdentity(origin, signal);
          if (signal.aborted) return;
          if (identity) {
            state.record = { ...state.record, serverIdentity: identity };
            this.pinned?.({
              origin: state.record.origin,
              workspaceId: state.record.workspaceId,
              memberId: state.record.memberId,
              serverIdentity: identity,
            });
          }
        }
      }
      const summary = await remoteCommand(
        origin,
        cookie,
        "unread.getSummary",
        signal,
      );
      if (signal.aborted) return;
      if (
        !Number.isSafeInteger(summary.notifications) ||
        summary.notifications < 0
      )
        throw Error("Invalid unread count.");
      if (state.count !== summary.notifications) {
        state.count = summary.notifications;
        this.changed();
      }
      if (!state.ws) this.connect(state);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401 || error.status === 403) {
        this.expire(state);
        return;
      }
      this.schedule(state, state.retry);
      state.retry = Math.min(60000, state.retry * 2);
    } finally {
      state.busy = false;
      if (state.dirty) {
        state.dirty = false;
        this.schedule(state, 150);
      }
    }
  }

  expire(state) {
    const { origin, workspaceId, memberId, slot, cookie } = state.record;
    this.drop(keyOf(state.record));
    this.ended({ origin, workspaceId, memberId, slot, cookie });
  }

  connect(state) {
    const { origin, cookie } = state.record;
    const url = new URL("/ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("after", String(state.cursor));
    if (state.cursor === 0) url.searchParams.set("from", "latest");
    const ws = new WebSocket(url, {
      headers: { cookie, origin },
      handshakeTimeout: 6000,
      followRedirects: false,
    });
    state.ws = ws;
    ws.on("open", () => {
      state.retry = 1000;
      this.schedule(state, 100);
    });
    ws.on("message", (data) => {
      if (state.abort.signal.aborted || state.ws !== ws) return;
      try {
        const message = JSON.parse(data.toString());
        if (Number.isSafeInteger(message.sequence))
          state.cursor = Math.max(state.cursor, message.sequence);
        if (
          message.type === "workspace.updated" &&
          message.payload?.id === state.record.workspaceId
        ) {
          this.applyWorkspaceName(state, message.payload?.name);
        }
        if (message.type === "member.updated")
          this.applyMemberEmail(state, message.payload);
        this.schedule(state, 150);
      } catch {
        /* A reconnect refreshes the authoritative count. */
      }
    });
    ws.on("error", () => {});
    ws.once("close", () => {
      if (state.ws !== ws) return;
      state.ws = undefined;
      state.verified = false;
      this.schedule(state, state.retry);
      state.retry = Math.min(60000, state.retry * 2);
    });
  }
}
