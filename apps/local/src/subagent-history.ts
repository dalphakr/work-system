import { isDeepStrictEqual } from "node:util";
import { subagentItemId } from "@work-system/protocol/agent-runs";
import { z } from "zod";
import type { Codex, Fields } from "./codex.ts";
import type { PrivateStore, Run } from "./private-store.ts";
import { publicNotification } from "./run-events.ts";

const object = (v: unknown) =>
  z.record(z.string(), z.unknown()).safeParse(v).data;
const string = (v: unknown) => (typeof v === "string" && v ? v : undefined);
type Summary = {
  name?: string;
  status?: string;
  prompt?: string;
  result?: string;
};
type Child = {
  id: string;
  owner: string;
  rootTurn: string;
  linked: boolean;
  summary?: Summary;
  progress?: string;
  turns: Set<string>;
};

// One observer belongs to one run and its original transport. Child events
// never enter the parent's answer, turn completion, usage or request handlers.
export class SubagentHistory {
  private readonly children = new Map<string, Child>();
  private readonly store: PrivateStore;
  private readonly run: Run;
  private readonly rpc: Codex;
  private readonly rememberView?: (sender: string, item: Fields) => void;
  constructor(
    store: PrivateStore,
    run: Run,
    rpc: Codex,
    rememberView?: (sender: string, item: Fields) => void,
  ) {
    this.rememberView = rememberView;
    this.store = store;
    this.run = run;
    this.rpc = rpc;
  }
  private update(child: Child, changes: Summary, progress?: string) {
    const patch = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    );
    const summary = { ...child.summary, ...patch };
    const nextProgress =
      progress && progress !== child.progress ? progress : undefined;
    if (!nextProgress && isDeepStrictEqual(child.summary, summary)) return;
    child.summary = summary;
    if (nextProgress) child.progress = nextProgress;
    this.store.events.append(
      this.run,
      "notification",
      "workSystem/subagent/updated",
      {
        agentThreadId: child.id,
        ...patch,
        ...(nextProgress && { progress: nextProgress }),
      },
      {
        threadId: child.owner,
        turnId: child.rootTurn,
        itemId: subagentItemId(child.id),
        subagentRecord: "summary",
        ...(this.children.has(child.owner) && {
          parentItemId: subagentItemId(child.owner),
        }),
      },
    );
    this.store.onChange?.();
  }
  private async readName(child: Child) {
    const { thread } = await this.rpc.rpc("thread/read", {
      threadId: child.id,
      includeTurns: false,
    });
    const info = object(thread);
    if (
      info?.id !== child.id ||
      info.parentThreadId !== child.owner ||
      this.run.state === "failed" ||
      this.run.state === "interrupted" ||
      child.summary?.name
    )
      return;
    const name = string(info.agentNickname) ?? string(info.agentRole);
    if (name) this.update(child, { name });
  }
  observe(
    method: string,
    params: Fields,
    root: string,
    rootTurn: string,
    closed: boolean,
  ) {
    const sender = string(params.threadId);
    if (!sender) return false;
    const owner = this.children.get(sender);
    if (sender !== root && !owner?.linked) return false;
    const nativeTurn = string(params.turnId) ?? string(object(params.turn)?.id);
    if (sender === root && nativeTurn !== rootTurn) return false;
    if (owner && nativeTurn) {
      if (
        closed &&
        !owner.turns.has(nativeTurn) &&
        (owner.turns.size || method !== "turn/started")
      )
        return true;
      owner.turns.add(nativeTurn);
    }
    const item = object(params.item);
    const control =
      (method === "item/started" || method === "item/completed") &&
      (item?.type === "collabAgentToolCall" ||
        item?.type === "subAgentActivity");
    if (control && item) {
      const activity = item.type === "subAgentActivity";
      if (!activity && item.senderThreadId !== sender) return true;
      const states = object(item.agentsStates) ?? {};
      const receivers = activity
        ? [item.agentThreadId]
        : Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds
          : [];
      const ids = new Set(
        [...receivers, ...Object.keys(states)].filter(
          (id): id is string =>
            typeof id === "string" && !!id && id !== root && id !== sender,
        ),
      );
      if (
        closed &&
        !Array.from(ids).some((id) => this.children.get(id)?.owner === sender)
      )
        return true;
      this.store.transaction(() => {
        // New journals retain the native control event. The following named
        // snapshots each get their own cursor, including multi-receiver waits.
        this.store.events.append(this.run, "notification", method, params, {
          threadId: sender,
          turnId: nativeTurn,
          subagentRecord: "control",
        });
        for (const id of ids) {
          let child = this.children.get(id);
          if (child && child.owner !== sender) continue;
          if (!child) {
            if (closed || !receivers.includes(id)) continue;
            child = {
              id,
              owner: sender,
              rootTurn,
              linked: false,
              turns: new Set(),
            };
            this.children.set(id, child);
          }
          if (
            !closed &&
            !child.linked &&
            (activity || item.tool === "spawnAgent")
          ) {
            child.linked = true;
            if (!activity) void this.readName(child).catch(() => {});
          }
          const state = object(states[id]);
          const path = string(item.agentPath);
          const status = activity ? string(item.kind) : string(state?.status);
          const message = string(state?.message);
          const ongoing = status === "pendingInit" || status === "running";
          this.update(
            child,
            {
              name: path?.split("/").filter(Boolean).at(-1),
              status,
              prompt: string(item.prompt),
              result: ongoing ? undefined : message,
            },
            ongoing ? message : undefined,
          );
        }
      });
      return true;
    }
    if (!owner) return false;
    if (!nativeTurn) return true;
    if (method === "turn/started" || method === "turn/completed") {
      const status = string(object(params.turn)?.status);
      this.store.transaction(() => {
        const publicTurn = publicNotification(method, params);
        if (publicTurn)
          this.store.events.append(
            this.run,
            "notification",
            method,
            publicTurn,
            { threadId: sender, turnId: nativeTurn, subagentRecord: "control" },
          );
        if (status) this.update(owner, { status });
      });
      return true;
    }
    if (
      method.startsWith("item/") ||
      method === "turn/diff/updated" ||
      method === "error" ||
      method === "warning"
    ) {
      if ((method === "item/started" || method === "item/completed") && item)
        this.rememberView?.(sender, item);
      const visible = publicNotification(method, params);
      if (visible) {
        this.store.events.append(this.run, "notification", method, visible, {
          threadId: sender,
          turnId: nativeTurn,
          parentItemId: subagentItemId(sender),
        });
        this.store.onChange?.();
      }
    }
    return true;
  }
}
