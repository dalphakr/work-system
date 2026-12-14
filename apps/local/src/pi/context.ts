import type { Fields } from "../codex.ts";

/** The answers a Codex approval card offers (04 5-3). */
export type PiDecision = "accept" | "acceptForSession" | "decline" | "cancel";
export type PiApproval =
  | {
      method: "item/commandExecution/requestApproval";
      itemId: string;
      command: string;
      cwd: string;
      reason?: string;
    }
  | {
      method: "item/fileChange/requestApproval";
      itemId: string;
      reason?: string;
    }
  | {
      /** Codex's MCP tool approval card, answered with an action (04 5-8). */
      method: "mcpServer/elicitation/request";
      serverName: string;
      mode: "form";
      message: string;
      requestedSchema: { type: "object"; properties: Record<string, never> };
      _meta: { codex_approval_kind: "mcp_tool_call" };
    };
export type PiApprovalResult = { decision: PiDecision; feedback?: string };

/** Records Codex-shaped run events so the existing work log shows them (04 3-6). */
export type PiRecorder = {
  notify(method: string, params: Fields, itemId?: string): void;
  started(item: Fields & { id: string }): void;
  completed(item: Fields & { id: string }): void;
  /** One subagent row and its own record under it (04 3-6). */
  subagent(agentThreadId: string, update: Fields): PiRecorder;
};

export type PiToolContext = {
  planMode?: boolean;
  cwd: string;
  signal: AbortSignal;
  permission: "ask" | "full-access";
  approve(request: PiApproval): Promise<PiApprovalResult>;
  record: PiRecorder;
  /** Keeps each file before the run first changes it, so the change can be undone (04 4-14). Undefined content is a deleted file. */
  files?: {
    keep(path: string): Promise<void>;
    wrote(path: string, content: string | undefined): void;
  };
};

export function recorder(
  notify: (
    method: string,
    params: Fields,
    itemId: string | undefined,
    parent: string | undefined,
  ) => void,
  summary: (
    agentThreadId: string,
    update: Fields,
    parent: string | undefined,
  ) => void,
  parent?: string,
): PiRecorder {
  return {
    notify: (method, params, itemId) => notify(method, params, itemId, parent),
    started: (item) => notify("item/started", { item }, item.id, parent),
    completed: (item) => notify("item/completed", { item }, item.id, parent),
    subagent(agentThreadId, update) {
      summary(agentThreadId, { agentThreadId, ...update }, parent);
      return recorder(notify, summary, agentThreadId);
    },
  };
}
