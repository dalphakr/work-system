import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  type cloudAgent,
  cloudAgentCommands,
  type cloudAgentConnection,
} from "@work-system/protocol/cloud-agents";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { relativeTime } from "@work-system/ui/lib/date-time";
import {
  AddCloudAgentDialogContent,
  type CloudAgentConnectionCode,
  type CloudAgentReach,
  ConnectChatGPTAppDialogContent,
  ConnectCloudAgentDialogContent,
  DisconnectCloudAgentDialogContent,
  RenameCloudAgentDialogContent,
} from "@work-system/ui/screens/ai-models/cloud-agent-dialogs";
import {
  type CloudAgent,
  type CloudAgentRole,
  CloudAgentsSection,
} from "@work-system/ui/screens/ai-models/cloud-agents";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { canManageIntegratedServer } from "../../registered-workspaces";
import {
  openServerSettings,
  usePublicAddressViewer,
} from "../account/public-address-viewer";
import { msg } from "./client";

type Agent = z.output<typeof cloudAgent>;
type Connection = z.output<typeof cloudAgentConnection>;

const services = [{ id: "chatgpt_dot", name: "ChatGPT Dot" }] as const;
const serviceNames: Record<Agent["service"], string> = {
  chatgpt_dot: "ChatGPT Dot",
};
// The open Dialog. Connect keeps the agent's id so the guide follows its status,
// and the agent's connectedAt when the code was issued: a newer one means the
// agent used this code.
type Open =
  | { kind: "add" }
  | {
      kind: "connect";
      agentId: string;
      connection: Connection | null;
      connectedAt: string | null;
    }
  | { kind: "app"; agentId: string }
  | { kind: "rename"; agentId: string }
  | { kind: "disconnect"; agentId: string };

// The server refuses a name another agent of the workspace uses, in any case.
function aliasError(error: unknown) {
  if (error instanceof CommandError && error.code === "conflict")
    return error.message;
  return undefined;
}

// "9 minutes" until the code expires, or null once it has.
function timeLeft(expiresAt: string, now: number) {
  const seconds = Math.ceil((Date.parse(expiresAt) - now) / 1000);
  if (seconds <= 0) return null;
  if (seconds < 60) return seconds === 1 ? "1 second" : `${seconds} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/**
 * The Cloud agents section of the Agents screen (04 9-17, P-249). Every member
 * sees the workspace's cloud agents, and the member who connected one manages it.
 */
export function CloudAgents({
  session,
  command,
}: Pick<ScreenProps, "session" | "command">) {
  const client = useQueryClient();
  const notices = useFrameToastManager();
  // P-257: "Couldn't {verb} {target}." with the reason below it.
  const notify = (title: string, error: unknown) =>
    notices?.add({ title, description: msg(error), type: "error" });
  const key = ["cloud-agents", session.workspace.id, session.member.id];
  const [open, setOpen] = useState<Open | null>(null);
  const agents = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => command(cloudAgentCommands.list, {}, signal),
    // While a connection guide is open, see the agent use its code or its
    // service subscribe to mentions.
    refetchInterval:
      open?.kind === "connect" || open?.kind === "app" ? 3000 : false,
  });
  const members = useQuery({
    queryKey: ["cloud-agent-members", session.workspace.id, session.member.id],
    queryFn: ({ signal }) =>
      command(
        accountCommands.listMembers,
        { includeDeactivated: true },
        signal,
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: key });

  const names = new Map(
    (members.data?.members ?? []).map((member) => [member.id, member.name]),
  );
  const list = agents.data?.agents ?? [];
  const find = (id: string) => list.find((agent) => agent.id === id);
  const viewer = usePublicAddressViewer(
    { session, command },
    agents.isSuccess && !agents.data.publicUrl,
  );
  const reach: CloudAgentReach = agents.data?.publicUrl
    ? { state: "reachable" }
    : {
        state: "no-public-address",
        canSetAddress: canManageIntegratedServer(session),
        viewer,
      };
  const row = (agent: Agent): CloudAgent => ({
    id: agent.id,
    alias: agent.alias,
    service: serviceNames[agent.service],
    role: agent.permission === "admin" ? "admin" : "member",
    connectedBy: names.get(agent.memberId) ?? "",
    mine: agent.memberId === session.member.id,
    status:
      agent.status === "connected"
        ? {
            state: "connected",
            ...(agent.lastActiveAt
              ? { lastActiveAt: relativeTime(agent.lastActiveAt) }
              : {}),
            wakesOnMention: agent.wakesOnMention,
          }
        : { state: "not-connected" },
  });

  const reconnect = useMutation({
    mutationFn: (id: string) => command(cloudAgentCommands.reconnect, { id }),
    onSuccess: ({ agent, connection }) => {
      setOpen({
        kind: "connect",
        agentId: agent.id,
        connection,
        connectedAt: agent.connectedAt,
      });
      void refresh();
    },
    onError: (error) => {
      setOpen(null);
      notify("Couldn't create a connection code.", error);
    },
  });

  return (
    <>
      <CloudAgentsSection
        content={
          agents.isError || members.isError
            ? { state: "error" }
            : agents.data && members.data
              ? { state: "ready", agents: list.map(row) }
              : { state: "loading" }
        }
        onAdd={() => setOpen({ kind: "add" })}
        onRetry={() => {
          void agents.refetch();
          void members.refetch();
        }}
        onConnect={(agentId) => {
          setOpen({
            kind: "connect",
            agentId,
            connection: null,
            connectedAt: find(agentId)?.connectedAt ?? null,
          });
          reconnect.mutate(agentId);
        }}
        onRename={(agentId) => setOpen({ kind: "rename", agentId })}
        onDisconnect={(agentId) => setOpen({ kind: "disconnect", agentId })}
        onConnectApp={(agentId) => setOpen({ kind: "app", agentId })}
      />
      <Dialog
        open={
          open?.kind === "add" ||
          open?.kind === "connect" ||
          open?.kind === "app"
        }
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
      >
        {open?.kind === "add" && (
          <AddAgent
            command={command}
            canChooseAdmin={session.member.role !== "member"}
            reach={reach}
            onAdded={(agent, connection) => {
              setOpen({
                kind: "connect",
                agentId: agent.id,
                connection,
                connectedAt: agent.connectedAt,
              });
              void refresh();
            }}
            onCancel={() => setOpen(null)}
          />
        )}
        {open?.kind === "connect" && (
          <ConnectGuide
            agent={find(open.agentId)}
            connection={open.connection}
            connectedAt={open.connectedAt}
            reach={reach}
            creating={reconnect.isPending}
            onCopyFailed={(error) =>
              notify("Couldn't copy the instructions.", error)
            }
            onCreateCode={() => reconnect.mutate(open.agentId)}
            onClose={() => setOpen(null)}
          />
        )}
        {open?.kind === "app" && (
          <ConnectApp
            agent={find(open.agentId)}
            mcpUrl={agents.data?.mcpUrl ?? ""}
            reach={reach}
            onCopyFailed={(error) =>
              notify("Couldn't copy the address.", error)
            }
            onDone={() => setOpen(null)}
          />
        )}
      </Dialog>
      <Dialog
        open={open?.kind === "rename"}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
      >
        {open?.kind === "rename" && (
          <RenameAgent
            key={open.agentId}
            command={command}
            agent={find(open.agentId)}
            onDone={() => {
              setOpen(null);
              void refresh();
            }}
            onCancel={() => setOpen(null)}
          />
        )}
      </Dialog>
      <AlertDialog
        open={open?.kind === "disconnect"}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
      >
        {open?.kind === "disconnect" && (
          <DisconnectAgent
            key={open.agentId}
            command={command}
            agentId={open.agentId}
            alias={find(open.agentId)?.alias ?? ""}
            onDone={() => {
              setOpen(null);
              void refresh();
            }}
          />
        )}
      </AlertDialog>
    </>
  );
}

function AddAgent({
  command,
  canChooseAdmin,
  reach,
  onAdded,
  onCancel,
}: Pick<ScreenProps, "command"> & {
  canChooseAdmin: boolean;
  reach: CloudAgentReach;
  onAdded: (agent: Agent, connection: Connection) => void;
  onCancel: () => void;
}) {
  const [alias, setAlias] = useState("");
  const [role, setRole] = useState<CloudAgentRole>("member");
  const add = useMutation({
    mutationFn: () =>
      command(cloudAgentCommands.create, {
        service: "chatgpt_dot",
        alias,
        permission: role === "admin" ? "admin" : "user",
      }),
    onSuccess: ({ agent, connection }) => onAdded(agent, connection),
  });
  const takenAlias = add.isError ? aliasError(add.error) : undefined;
  return (
    <AddCloudAgentDialogContent
      services={services}
      serviceId="chatgpt_dot"
      alias={alias}
      onAliasChange={(next) => {
        setAlias(next);
        if (add.isError) add.reset();
      }}
      aliasError={takenAlias}
      role={role}
      onRoleChange={setRole}
      canChooseAdmin={canChooseAdmin}
      reach={reach}
      onSetPublicAddress={openServerSettings}
      adding={add.isPending}
      error={add.isError && !takenAlias ? msg(add.error) : undefined}
      onCancel={onCancel}
      onAdd={() => add.mutate()}
    />
  );
}

function ConnectGuide({
  agent,
  connection,
  connectedAt,
  reach,
  creating,
  onCopyFailed,
  onCreateCode,
  onClose,
}: {
  agent: Agent | undefined;
  connection: Connection | null;
  connectedAt: string | null;
  reach: CloudAgentReach;
  creating: boolean;
  onCopyFailed: (error: unknown) => void;
  onCreateCode: () => void;
  onClose: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const left = connection ? timeLeft(connection.expiresAt, now) : null;
  const code: CloudAgentConnectionCode =
    creating || !connection
      ? { state: "creating" }
      : left
        ? { state: "valid", expiresIn: left }
        : { state: "expired" };
  const instructions = connection?.instructions ?? "";
  const connected =
    agent?.status === "connected" && agent.connectedAt !== connectedAt;
  return (
    <ConnectCloudAgentDialogContent
      alias={agent?.alias ?? ""}
      service={agent ? serviceNames[agent.service] : ""}
      reach={connection?.publicUrl ? { state: "reachable" } : reach}
      onSetPublicAddress={openServerSettings}
      instructions={instructions}
      code={code}
      connected={connected}
      copied={copied}
      onCopy={() => {
        copyText(instructions).then(() => setCopied(true), onCopyFailed);
      }}
      onCreateCode={onCreateCode}
      onClose={onClose}
    />
  );
}

// Connect ChatGPT app… (P-302): the member adds the read-only MCP to ChatGPT
// so a mention wakes the agent. The status follows the list while it's open.
function ConnectApp({
  agent,
  mcpUrl,
  reach,
  onCopyFailed,
  onDone,
}: {
  agent: Agent | undefined;
  mcpUrl: string;
  reach: CloudAgentReach;
  onCopyFailed: (error: unknown) => void;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <ConnectChatGPTAppDialogContent
      alias={agent?.alias ?? ""}
      reach={reach}
      onSetPublicAddress={openServerSettings}
      mcpUrl={mcpUrl}
      copied={copied}
      onCopy={() => {
        copyText(mcpUrl).then(() => setCopied(true), onCopyFailed);
      }}
      subscribed={agent?.wakesOnMention ?? false}
      onDone={onDone}
    />
  );
}

function RenameAgent({
  command,
  agent,
  onDone,
  onCancel,
}: Pick<ScreenProps, "command"> & {
  agent: Agent | undefined;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [alias, setAlias] = useState(agent?.alias ?? "");
  const rename = useMutation({
    mutationFn: () =>
      command(cloudAgentCommands.update, { id: agent?.id ?? "", alias }),
    onSuccess: onDone,
  });
  return (
    <RenameCloudAgentDialogContent
      alias={alias}
      onAliasChange={(next) => {
        setAlias(next);
        if (rename.isError) rename.reset();
      }}
      aliasError={
        rename.isError
          ? (aliasError(rename.error) ?? msg(rename.error))
          : undefined
      }
      saving={rename.isPending}
      onCancel={onCancel}
      onSave={() => rename.mutate()}
    />
  );
}

function DisconnectAgent({
  command,
  agentId,
  alias,
  onDone,
}: Pick<ScreenProps, "command"> & {
  agentId: string;
  alias: string;
  onDone: () => void;
}) {
  const disconnect = useMutation({
    mutationFn: () => command(cloudAgentCommands.disconnect, { id: agentId }),
    onSuccess: onDone,
  });
  return (
    <DisconnectCloudAgentDialogContent
      alias={alias}
      pending={disconnect.isPending}
      error={disconnect.isError ? msg(disconnect.error) : undefined}
      onDisconnect={() => disconnect.mutate()}
    />
  );
}
