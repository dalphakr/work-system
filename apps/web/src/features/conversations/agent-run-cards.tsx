import { MarkdownView } from "@work-system/markdown";
import {
  isSubagentItemId,
  type runRequest,
} from "@work-system/protocol/agent-runs";
import { publicRunRowItem } from "@work-system/protocol/run-row-tools";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import {
  type AgentChangedFile,
  type AgentDiffControls,
  type AgentPermission,
  type AgentQuestionAnswers,
  ApprovalCard,
  type ApprovalChoice,
  type ApprovalDecision,
  type ApprovalRequest,
  formatRunDuration,
  type McpInputField,
  type McpInputResponse,
  McpRequestCard,
  PlanRequestCard,
  QuestionRequestCard,
  type RequestMetadata,
  type WorkLogItem,
  workSystemApprovalChoices,
} from "@work-system/ui/patterns/agent/index";
import { DataDiff } from "@work-system/ui/patterns/structured-data/data-diff";
import { formatCount } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import { TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { createUuid } from "../../uuid";
import {
  dataApplyPreview,
  issueApproval,
  workSystemChange,
} from "./agent-issue-approval";
import { pluginToolApproval } from "./agent-plugin-tool-approval";
import { commandAction } from "./agent-run-commands";
import { compactionNotice } from "./agent-run-compaction";
import type {
  LocalCompaction,
  NativeRequest,
  RunFileChange,
  RunRecord,
} from "./agent-run-data";

import type { RunImageView } from "./agent-run-images";
import { todoMethod } from "./agent-run-todos";
import {
  isApprovalBasis,
  issueApprovalMethod,
  twoStepConfirmation,
} from "./agent-two-step-log";
import { UserVerificationCard } from "./user-verification-card";

type Request = z.output<typeof runRequest>;
export type AgentReplyInput =
  | { type: "approval"; decision: ApprovalDecision }
  | {
      type: "question";
      payload: AgentQuestionAnswers;
    }
  | { type: "mcp"; payload: McpInputResponse }
  | { type: "unsupported" };
type Delivery = { feedbackDelivery: "sent" | "failed" };
export type RequestSender = (
  requestId: string,
  responseId: string,
  response: AgentReplyInput,
) => Promise<Delivery | undefined>;
const strings = z.array(z.string());
const label = z.string().optional();
const object = z.record(z.string(), z.unknown());
const permissionScope = z.enum(["turn", "session"]);
const description = z.object({
  header: z.string().default(""),
  question: z.string(),
  id: z.string(),
  description: label,
  options: z
    .array(z.object({ label: z.string(), description: label }))
    .nullish(),
  multiSelect: z.boolean().optional(),
  isOther: z.boolean().optional(),
  isSecret: z.boolean().optional(),
  required: z.boolean().optional(),
});
const answerEntry = z.object({ answers: strings });
export function changedFile(
  file: RunFileChange["detail"]["files"][number],
  /** The change is still in progress, so a missing patch may yet arrive (04 3-7). */
  inProgress: boolean,
  source?: RunFileChange,
): AgentChangedFile {
  const kind = z
    .enum(["added", "modified", "deleted", "renamed"])
    .safeParse(
      file.kind === "add"
        ? "added"
        : file.kind === "update"
          ? "modified"
          : file.kind === "delete"
            ? "deleted"
            : file.kind,
    );
  return {
    path: file.path,
    // An empty native item/started patch is counted as 0/0, even if the run
    // stops before a final revision. Don't infer a running turn from it.
    countsUnavailable:
      file.added === undefined ||
      file.removed === undefined ||
      (!file.patch &&
        file.added === 0 &&
        file.removed === 0 &&
        source?.method === "item/started" &&
        !source.status &&
        !source.finishedAt),
    additions: file.added ?? 0,
    deletions: file.removed ?? 0,
    kind: kind.success ? kind.data : undefined,
    patch: file.patch,
    patchState: inProgress && !file.patch ? "pending" : undefined,
  };
}
export function isInput(kind: Request["kind"]) {
  return kind === "question" || kind === "mcp_input";
}
function record(value: unknown) {
  return object.safeParse(value).data ?? {};
}
function text(value: unknown) {
  return typeof value === "string" ? value : undefined;
}
function permissionOffer(request: Request) {
  const scopes = [...new Set(request.scopes)].flatMap((value) => {
    const scope = permissionScope.safeParse(value).data;
    return scope ? [scope] : [];
  });
  const proposedDefault = permissionScope.safeParse(
    record(request.params).defaultScope,
  ).data;
  return {
    scopes,
    defaultScope:
      proposedDefault && scopes.includes(proposedDefault)
        ? proposedDefault
        : undefined,
  };
}
const nativePermission = z.object({
  network: z.object({ enabled: z.boolean().nullish() }).nullish(),
  fileSystem: z
    .object({
      read: strings.nullish(),
      write: strings.nullish(),
      entries: z
        .array(
          z.object({
            access: z.enum(["read", "write", "deny"]),
            path: z.record(z.string(), z.unknown()),
          }),
        )
        .nullish(),
      globScanMaxDepth: z.int().positive().nullish(),
    })
    .nullish(),
});
function permissionPath(value: Record<string, unknown>) {
  const special = record(value.value);
  return (
    text(value.path) ??
    text(value.pattern) ??
    [text(special.kind), text(special.path), text(special.subpath)]
      .filter(Boolean)
      .join("/")
  );
}
const entryPermissionId = (access: string, path: Record<string, unknown>) =>
  `entry:${access}:${JSON.stringify(path)}`;
// Codex's NetworkApprovalProtocol values as the card shows them (04 5-3).
const networkProtocols: Record<string, string> = {
  http: "http",
  https: "https",
  socks5Tcp: "SOCKS5 TCP",
  socks5Udp: "SOCKS5 UDP",
};
const permissionList = z.array(
  z.discriminatedUnion("kind", [
    z.object({
      id: z.string(),
      kind: z.literal("network"),
      constraints: strings.optional(),
    }),
    z.object({
      id: z.string(),
      kind: z.enum(["read", "write"]),
      path: z.string(),
      constraints: strings.optional(),
    }),
    z.object({
      id: z.string(),
      kind: z.literal("other"),
      label: z.string(),
      constraints: strings.optional(),
    }),
  ]),
);
function permissions(value: unknown): AgentPermission[] {
  const normalized = permissionList.safeParse(value);
  if (normalized.success) return normalized.data;
  const raw = nativePermission.safeParse(value).data;
  if (!raw) return [];
  const constraints = raw.fileSystem?.entries?.flatMap((entry) =>
    entry.access === "deny" ? [`Exclude ${permissionPath(entry.path)}`] : [],
  );
  return [
    ...(raw.network?.enabled
      ? [{ id: "network", kind: "network" as const }]
      : []),
    ...(["read", "write"] as const).flatMap((kind) =>
      (raw.fileSystem?.[kind] ?? []).map((path) => ({
        id: `${kind}:${path}`,
        kind,
        path,
        constraints,
      })),
    ),
    ...(raw.fileSystem?.entries ?? []).flatMap(({ access, path }) =>
      access === "deny"
        ? []
        : [
            {
              id: entryPermissionId(access, path),
              kind: access,
              path: permissionPath(path),
              constraints,
            },
          ],
    ),
  ];
}

export function nativeResult(
  request: Request,
  native: NativeRequest,
  input: AgentReplyInput,
) {
  if (input.type === "question") return { answers: input.payload };
  if (input.type === "mcp") return { ...input.payload, _meta: null };
  if (input.type === "unsupported")
    return native.method === "item/tool/call"
      ? { success: false, contentItems: [] }
      : { unsupported: true };
  const { choiceId, grant, deletionNames } = input.decision;
  if (native.method === "item/permissions/requestApproval") {
    const choice = request.choices.find((item) => item.id === choiceId);
    const intent = choice && choiceIntent(choice);
    if (intent === "deny" && !grant) return { permissions: {}, scope: "turn" };
    if (
      intent !== "allow" ||
      !grant ||
      !permissionOffer(request).scopes.includes(grant.scope) ||
      !native.choices.includes(grant.scope)
    )
      throw Error("Scope unavailable.");
    const requested = nativePermission.parse(native.params.permissions);
    const selected = new Set(grant.permissionIds);
    const fs = requested.fileSystem;
    return {
      permissions: {
        ...(selected.has("network") &&
          requested.network && { network: requested.network }),
        ...(fs && {
          fileSystem: {
            read: fs.read?.filter((path) => selected.has(`read:${path}`)),
            write: fs.write?.filter((path) => selected.has(`write:${path}`)),
            entries: fs.entries?.filter(
              ({ access, path }) =>
                access === "deny" ||
                selected.has(entryPermissionId(access, path)),
            ),
            globScanMaxDepth: fs.globScanMaxDepth,
          },
        }),
      },
      scope: grant.scope,
      ...(grant.strictAutoReview && { strictAutoReview: true }),
    };
  }
  const choice = request.choices.find((item) => item.id === choiceId);
  const value = choice?.value ?? choice?.id;
  const decision = native.choices.find(
    (offered) => JSON.stringify(offered) === JSON.stringify(value),
  );
  if (decision === undefined) throw Error("Choice unavailable.");
  if (native.method === issueApprovalMethod) {
    // The scope choices allow the call and record how far the allow reaches
    // (04 9-5). A plugin tool can be allowed for the rest of the thread (15-2).
    const picked = z
      .enum(["allow", "deny", "call", "run", "always", "thread"])
      .parse(decision);
    return picked === "allow" || picked === "deny"
      ? { decision: picked }
      : {
          decision: "allow",
          scope: picked,
          ...(deletionNames && { deletionNames }),
        };
  }
  return { decision };
}
function approval(
  request: Request,
  method: string,
  files?: RunFileChange["detail"]["files"],
): ApprovalRequest {
  const p = record(request.params);
  const reason = request.reason ?? undefined;
  switch (request.kind) {
    case "command": {
      const network = record(p.networkApprovalContext);
      const protocol = text(network.protocol);
      return {
        type: "command",
        reason,
        // A managed checkpoint (humanCommand) may carry no command (04 5-3).
        command:
          text(p.command) ??
          (p.kind === "humanCommand" ? "Managed checkpoint" : method),
        workingDirectory: text(p.cwd),
        networkTarget: text(network.host),
        networkProtocol: protocol && (networkProtocols[protocol] ?? protocol),
        // Extra access this command asks for along with running it (04 5-3).
        permissions: permissions(p.additionalPermissions),
        inputKind: p.kind === "writeStdin" ? "writeStdin" : undefined,
      };
    }
    case "file_change":
      return {
        type: "file-change",
        reason,
        grantRoot: text(p.grantRoot),
        // The change waits for this approval, so its patch can still arrive.
        files: files?.map((file) => changedFile(file, true)) ?? [],
      };
    case "permissions":
      return {
        type: "permissions",
        reason,
        permissions: permissions(request.permissions),
        offerStrictAutoReview: p.strictAutoReview === true,
        ...permissionOffer(request),
      };
    case "tool":
      if (!request.choices.length)
        return {
          type: "unknown",
          name: text(p.tool) ?? text(p.toolName) ?? method,
          raw: JSON.stringify(request.params, null, 2),
          unsupportedResponse: true,
        };
      if (method === "claude/canUseTool")
        return {
          type: "tool",
          reason,
          harness: text(p.serverName) ?? "Claude Code",
          tool: text(p.tool) ?? method,
          input: text(p.argumentsSummary),
        };
      return {
        type: "plugin-tool",
        reason,
        server: text(p.serverName) ?? text(p.server) ?? "MCP",
        tool: text(p.tool) ?? text(p.toolName) ?? method,
        arguments: text(p.argumentsSummary),
      };
    default:
      return {
        type: "unknown",
        name: method,
        raw: JSON.stringify(request.params, null, 2),
        unsupportedResponse: request.choices.length === 0,
      };
  }
}

const choiceLabels: Record<string, string> = {
  accept: "Allow once",
  acceptForSession: "Allow for this session",
  allow: "Allow",
  approve: "Allow once",
  approved: "Allow once",
  approved_for_session: "Allow for this session",
  decline: "Deny",
  deny: "Deny",
  thread: "Always allow in this thread",
  cancel: "Cancel run",
  abort: "Cancel run",
};

const execPolicyRule = z.object({
  acceptWithExecpolicyAmendment: z.object({
    execpolicy_amendment: z.array(z.string()).min(1),
  }),
});
const networkPolicyRule = z.object({
  applyNetworkPolicyAmendment: z.object({
    network_policy_amendment: z.object({
      host: z.string().min(1),
      action: z.enum(["allow", "deny"]),
    }),
  }),
});

// 04 5-3: render proposed command prefix and host rules as human-readable labels.
function formatChoiceLabel(choice: Request["choices"][number]) {
  const exec = execPolicyRule.safeParse(choice.value);
  if (exec.success) {
    const prefix = exec.data.acceptWithExecpolicyAmendment.execpolicy_amendment
      .join(" ")
      .trim();
    if (prefix) return `Allow commands starting with ${prefix}`;
  }
  const net = networkPolicyRule.safeParse(choice.value);
  if (net.success) {
    const { host, action } =
      net.data.applyNetworkPolicyAmendment.network_policy_amendment;
    return `${action === "deny" ? "Deny" : "Allow"} ${host}`;
  }
  if (choice.label === choice.id && Object.hasOwn(choiceLabels, choice.id))
    return choiceLabels[choice.id] ?? choice.label;
  return choice.label;
}

// Classify the native decision, not its translated label or its position.
// Other approvals can save a rule or grant access for a run, thread or session.
function isOneTimeApproval(method: string, choice: Request["choices"][number]) {
  const value = choice.value ?? choice.id;
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return value === "accept";
    case "execCommandApproval":
    case "applyPatchApproval":
      return value === "approved";
    case "claude/canUseTool":
      return value === "allow";
    case issueApprovalMethod:
      return value === "call" || value === "allow";
    default:
      return false;
  }
}

function choiceIntent(
  choice: Request["choices"][number],
): ApprovalChoice["intent"] {
  const value = record(choice.value);
  const intent = z
    .enum(["allow", "deny", "stop", "rule"])
    .safeParse(value.intent);
  if (intent.success) return intent.data;
  const native = text(choice.value) ?? Object.keys(value)[0] ?? choice.id;
  if (/^(deny|denied|decline|reject)$/i.test(native)) return "deny";
  if (/^(abort|cancel|stop)$/i.test(native)) return "stop";
  if (/amendment|rule/i.test(native)) return "rule";
  return "allow";
}

// Codex's openai/form extension offers pictured choices as an image picker's
// items or as the options of an x-openai-input file field (04 5-8).
const pickerItem = z.object({
  id: z.string(),
  title: label,
  description: label,
  image: label,
});
const fileInput = z.object({
  options: z
    .array(
      z.object({
        uri: z.string(),
        name: label,
        title: label,
        description: label,
        icons: z.array(z.object({ src: z.string() })).optional(),
      }),
    )
    .optional(),
});
// Only inline images and https images are shown on a card.
function choiceImage(src?: string) {
  return src && /^(data:image\/|https:\/\/)/.test(src) ? src : undefined;
}
const property = z.object({
  type: label,
  title: label,
  description: label,
  format: label,
  enum: strings.optional(),
  enumNames: strings.optional(),
  oneOf: z
    .array(z.object({ const: z.string(), title: label, description: label }))
    .optional(),
  items: z
    .union([
      z.object({
        enum: strings.optional(),
        anyOf: z
          .array(
            z.object({ const: z.string(), title: label, description: label }),
          )
          .optional(),
      }),
      z.array(pickerItem),
    ])
    .optional(),
  "x-openai-input": fileInput.optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: z.int().optional(),
  maxLength: z.int().optional(),
  minItems: z.int().optional(),
  maxItems: z.int().optional(),
  isSecret: z.boolean().optional(),
  default: z.unknown().optional(),
});
export function mcpFields(value: unknown): McpInputField[] {
  const schema = z
    .object({
      properties: z.record(z.string(), property),
      required: strings.optional(),
    })
    .safeParse(value);
  if (!schema.success) return [];
  return Object.entries(schema.data.properties).flatMap(
    ([key, field]): McpInputField[] => {
      const base = {
        key,
        label: field.title ?? key,
        description: field.description,
        required: schema.data.required?.includes(key),
      };
      const picker = Array.isArray(field.items) ? field.items : undefined;
      const items = Array.isArray(field.items) ? undefined : field.items;
      const pictured =
        picker?.map((item) => ({
          value: item.id,
          label: item.title ?? item.id,
          description: item.description,
          imageSrc: choiceImage(item.image),
        })) ??
        field["x-openai-input"]?.options?.map((option) => ({
          value: option.uri,
          label: option.title ?? option.name ?? option.uri,
          description: option.description,
          imageSrc: choiceImage(option.icons?.[0]?.src),
        }));
      const rich = field.oneOf ?? items?.anyOf;
      const choices = field.enum ?? items?.enum;
      const options =
        pictured ??
        rich?.map((item) => ({
          value: item.const,
          label: item.title ?? item.const,
          description: item.description,
        })) ??
        choices?.map((value, i) => ({
          value,
          label: field.enumNames?.[i] ?? value,
        }));
      if (options)
        return field.type === "array"
          ? [
              {
                ...base,
                kind: "choice",
                options,
                multiSelect: true,
                value: strings.safeParse(field.default).data,
                minItems: field.minItems,
                maxItems: field.maxItems,
              },
            ]
          : [{ ...base, kind: "choice", options, value: text(field.default) }];
      if (field.type === "boolean")
        return [
          {
            ...base,
            kind: "boolean",
            value: z.boolean().safeParse(field.default).data,
          },
        ];
      if (field.type === "number" || field.type === "integer")
        return [
          {
            ...base,
            kind: "number",
            value: z.number().safeParse(field.default).data,
            integer: field.type === "integer",
            minimum: field.minimum,
            maximum: field.maximum,
          },
        ];
      const format = z
        .enum(["email", "uri", "date", "date-time"])
        .safeParse(field.format);
      return field.type === "string" || !field.type
        ? [
            {
              ...base,
              kind: "text",
              isSecret: field.isSecret || field.format === "password",
              value:
                field.isSecret || field.format === "password"
                  ? undefined
                  : text(field.default),
              format: format.data,
              minLength: field.minLength,
              maxLength: field.maxLength,
            },
          ]
        : [];
    },
  );
}

type CardProps = {
  id: string;
  row: RunRecord;
  method: string;
  request: Request;
  files?: RunFileChange["detail"]["files"];
  deviceName?: string;
  people?: readonly { id: string; name: string }[];
  channels?: readonly { id: string; name: string }[];
  send?: RequestSender;
  retryFeedback?: (responseId: string) => Promise<Delivery | undefined>;
  /** The icon of the plugin whose tool asks for input (07 PB-09). */
  pluginIcon?: (pluginId: string) => ReactNode;
} & AgentDiffControls;

function dataApplyApproval(params: unknown): ApprovalRequest | undefined {
  const preview = dataApplyPreview(params);
  if (!preview) return undefined;
  return {
    type: "public-change",
    title: preview.title,
    group: "Structured Data",
    reason: preview.reason,
    affected: preview.affected,
    deletions: preview.deletions,
    content:
      preview.tables.length > 0 ||
      preview.structureChanges?.length ||
      preview.irreversible.length ? (
        <div className="flex min-w-0 flex-col gap-2">
          {preview.tables.map(({ target, columns, rows, caption }) => {
            const { added, modified, deleted } = target.counts;
            const total = added + modified + deleted;
            return (
              <div key={target.id} className="flex min-w-0 flex-col gap-1">
                {caption && (
                  <p className="break-words text-xs text-muted-foreground">
                    {caption}
                  </p>
                )}
                <DataDiff
                  target={target}
                  columns={columns}
                  rows={rows}
                  className="[&_[data-slot=tabs]]:hidden"
                />
                {rows.length < total && (
                  <p className="text-xs text-muted-foreground">
                    {formatCount(rows.length)} of {formatCount(total)} changed
                    rows
                  </p>
                )}
              </div>
            );
          })}
          {!!preview.structureChanges?.length && (
            <ul className="list-disc space-y-1 pl-5">
              {preview.structureChanges.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          )}
          {preview.irreversible.length > 0 && (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle>These changes can't be undone:</AlertTitle>
              <AlertDescription>
                <ul className="list-disc space-y-1 pl-5">
                  {preview.irreversible.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </div>
      ) : undefined,
  };
}

export function RunRequestCard(p: CardProps) {
  const pending = useRef<{ responseId: string; input: AgentReplyInput } | null>(
    null,
  );
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [delivered, setDelivered] = useState<{
    responseId: string;
    decision: ApprovalDecision;
    feedbackDelivery: "sent" | "failed";
  }>();
  const resolution =
    p.row.resolution?.status === "resolved" ? p.row.resolution : undefined;
  const expired = p.row.resolution?.status === "expired";
  const done = Boolean(resolution || delivered);
  const status = done
    ? "answered"
    : expired
      ? "expired"
      : p.send
        ? "pending"
        : "other-device";
  useEffect(() => {
    if (done || expired) pending.current = null;
  }, [done, expired]);

  async function submit(input?: AgentReplyInput) {
    if (inFlight.current || !p.send || status !== "pending") return;
    if (input) pending.current = { responseId: createUuid(), input };
    const response = pending.current;
    if (!response) return;
    inFlight.current = true;
    setSending(true);
    setFailed(false);
    try {
      const result = await p.send(
        p.request.id,
        response.responseId,
        response.input,
      );
      if (response.input.type === "approval" && result?.feedbackDelivery) {
        setDelivered({
          responseId: response.responseId,
          decision: response.input.decision,
          feedbackDelivery: result.feedbackDelivery,
        });
      }
      pending.current = null;
    } catch {
      // A bridge failure may still have delivered the request. Retry the same ID.
      setFailed(true);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  async function feedback() {
    if (!delivered || !p.retryFeedback || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const result = await p.retryFeedback(delivered.responseId);
      if (result) setDelivered({ ...delivered, ...result });
    } catch {
      setDelivered({ ...delivered, feedbackDelivery: "failed" });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const outcome = resolution?.outcome;
  const metadata: RequestMetadata = {
    status,
    deviceName: p.deviceName,
    respondedAt: resolution?.at ? relativeTime(resolution.at) : undefined,
    respondedAtTitle: resolution?.at
      ? formatExactDateTime(resolution.at)
      : undefined,
    resolution:
      outcome === "allowed"
        ? "Allowed"
        : outcome === "denied"
          ? "Denied"
          : outcome === "canceled"
            ? "Canceled"
            : undefined,
    sending,
    sendError: failed ? "Couldn't send your response." : undefined,
    onRetry: failed && p.send ? () => void submit() : undefined,
  };
  const params = record(p.request.params);
  const send = p.send && status === "pending" ? submit : undefined;
  // Claude Code's ExitPlanMode is a plan review: Start implementation allows it,
  // Continue planning denies it with the feedback Claude revises from (04 5-10, 5-11).
  const plan =
    p.method === "claude/canUseTool" && params.tool === "ExitPlanMode"
      ? text(params.plan)
      : undefined;
  if (plan !== undefined) {
    const planChoice = resolution?.choiceId ?? delivered?.decision.choiceId;
    const planFeedback = resolution?.feedback ?? delivered?.decision.feedback;
    return (
      <PlanRequestCard
        {...metadata}
        resolution="Answered"
        id={p.id}
        version={
          z.number().int().positive().safeParse(params.version).data ?? 1
        }
        record={
          planChoice && (
            <div className="text-sm">
              <p className="font-medium">
                {planChoice === "allow"
                  ? "Started implementation"
                  : "Continued planning"}
              </p>
              {planChoice !== "allow" && planFeedback && (
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {planFeedback}
                </p>
              )}
            </div>
          )
        }
        onDecide={
          send &&
          ((decision) =>
            void send({
              type: "approval",
              decision:
                decision.action === "start"
                  ? { choiceId: "allow" }
                  : { choiceId: "deny", feedback: decision.feedback },
            }))
        }
      >
        <MarkdownView source={plan} />
      </PlanRequestCard>
    );
  }
  if (p.request.kind === "question") {
    const questions = z.array(description).safeParse(params.questions);
    if (questions.success && questions.data.length) {
      const receipt = record(resolution?.answer);
      const recorded = record(receipt.answers ?? receipt);
      const visibleAnswers = Object.fromEntries(
        questions.data.flatMap((question) => {
          const entry = recorded[question.id];
          const parsed = answerEntry.safeParse(entry).data;
          if (question.isSecret)
            return parsed?.answers.length || record(entry).answered === true
              ? [[question.id, { answers: ["Hidden answer"] }]]
              : [];
          return parsed ? [[question.id, parsed]] : [];
        }),
      );
      return (
        <QuestionRequestCard
          {...metadata}
          id={p.id}
          questions={questions.data}
          answers={visibleAnswers}
          onSubmit={
            send && ((payload) => void send({ type: "question", payload }))
          }
        />
      );
    }
  }
  if (p.request.kind === "mcp_input") {
    const mode = params.mode ?? "form";
    const requestProps = {
      ...metadata,
      id: p.id,
      serverName: text(params.serverName) ?? text(params.server) ?? "MCP",
      serverIcon:
        typeof params.pluginId === "string"
          ? p.pluginIcon?.(params.pluginId)
          : undefined,
      message: text(params.message) ?? "Input requested",
      answeredAction: z
        .enum(["accept", "decline", "cancel"])
        .safeParse(record(resolution?.answer).action).data,
      onRespond:
        send &&
        ((payload: McpInputResponse) => void send({ type: "mcp", payload })),
    };
    if (mode === "url" && typeof params.url === "string")
      return (
        <McpRequestCard
          {...requestProps}
          mode="url"
          url={params.url}
          urlCompletion={
            params.urlCompletion === "completed" ? "completed" : undefined
          }
        />
      );
    if (mode === "form" || mode === "openai/form" || mode === "openaiForm")
      return (
        <McpRequestCard
          {...requestProps}
          mode={mode}
          fields={mcpFields(params.requestedSchema)}
        />
      );
    if (mode === "openai/userVerification")
      return (
        <UserVerificationCard
          {...metadata}
          id={p.id}
          serverName={requestProps.serverName}
          title={text(params.title) || "Verify your identity"}
          description={text(params.description)}
          answeredAction={requestProps.answeredAction}
          onRespond={requestProps.onRespond}
        />
      );
  }
  const delegatedIssue = p.method === issueApprovalMethod;
  const issueChange = delegatedIssue
    ? params.command === "data.apply"
      ? dataApplyApproval(params)
      : (issueApproval(params, p.people ?? []) ??
        pluginToolApproval(params) ??
        workSystemChange(params, { people: p.people, channels: p.channels }))
    : undefined;
  const offeredApproval: ApprovalRequest = delegatedIssue
    ? (issueChange ?? {
        type: "unknown",
        name: "Change details are unavailable",
        raw: "",
      })
    : approval(p.request, p.method, p.files);
  const denialOnly =
    (delegatedIssue && !issueChange) ||
    (p.request.kind === "permissions" &&
      !permissionOffer(p.request).scopes.length);
  const choices = p.request.choices
    .map((choice) => {
      const scoped = delegatedIssue
        ? workSystemApprovalChoices.find((item) => item.id === choice.id)
        : undefined;
      return {
        id: choice.id,
        label: scoped?.label ?? formatChoiceLabel(choice),
        description: choice.description,
        intent: scoped?.intent ?? choiceIntent(choice),
        oneTime: isOneTimeApproval(p.method, choice),
      };
    })
    .filter((choice) => !denialOnly || choice.intent === "deny");
  const choiceId = resolution?.choiceId ?? delivered?.decision.choiceId;
  const actualScope = permissionScope.safeParse(resolution?.scope).data;
  const granted = record(resolution?.granted);
  const grant = actualScope
    ? {
        scope: actualScope,
        permissionIds:
          strings.safeParse(granted.permissionIds).data ??
          permissions(granted.permissions ?? granted).map(({ id }) => id),
        strictAutoReview: granted.strictAutoReview === true,
      }
    : delivered?.decision.grant;
  return (
    <ApprovalCard
      {...metadata}
      id={p.id}
      request={offeredApproval}
      choices={choices}
      view={p.view}
      onViewChange={p.onViewChange}
      onOpenFile={p.onOpenFile}
      {...(choiceId && {
        record: {
          choiceId,
          label:
            choices.find((choice) => choice.id === choiceId)?.label ?? choiceId,
          grant,
          feedback: resolution?.feedback ?? delivered?.decision.feedback,
          feedbackDelivery:
            delivered?.feedbackDelivery === "failed" ? "failed" : undefined,
        },
      })}
      onDecide={
        send && ((decision) => void send({ type: "approval", decision }))
      }
      onRetryFeedback={
        delivered?.feedbackDelivery === "failed" && p.retryFeedback
          ? () => void feedback()
          : undefined
      }
      onUnsupportedResponse={
        send ? () => void send({ type: "unsupported" }) : undefined
      }
    />
  );
}

function runItemStatus(status?: string) {
  if (
    status === "inProgress" ||
    status === "in_progress" ||
    status === "started"
  )
    return "running";
  return status;
}

function noticeText(method: string, message: string) {
  if (method !== "turn/started" && method !== "turn/completed") return message;
  switch (runItemStatus(message)) {
    case "running":
    case "turn/started":
      return "Turn started";
    case "completed":
    case "turn/completed":
      return "Turn completed";
    case "failed":
      return "Turn failed";
    case "interrupted":
      return "Turn stopped";
    default:
      return message;
  }
}

type RenderRequest = (
  row: RunRecord & { entry: Extract<RunRecord["entry"], { kind: "request" }> },
) => ReactNode;

// Keep these Codex notifications in the journal so replay preserves row IDs.
const bookkeepingNotifications = new Set([
  "account/rateLimits/updated",
  "mcpServer/startupStatus/updated",
  "thread/goal/cleared",
  "thread/name/updated",
  "thread/readState/changed",
  "thread/settings/updated",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "turn/moderationMetadata",
]);

export function workLogItems(
  rows: readonly RunRecord[],
  renderRequest: RenderRequest,
  deviceName: string,
  writable: boolean,
  images?: ReadonlyMap<number, RunImageView>,
  renderContext?: (row: RunRecord) => ReactNode,
) {
  const topLevel: WorkLogItem[] = [];
  const children = new Map<string, WorkLogItem[]>();
  const childItems = (id: string) => {
    let items = children.get(id);
    if (!items) {
      items = [];
      children.set(id, items);
    }
    return items;
  };
  for (const [index, row] of rows.entries()) {
    // A recorded approval shows on its tool call.
    if (isApprovalBasis(row)) continue;
    // The todo list is shown above the log instead (04 3-18).
    if (row.entry.method === todoMethod) continue;
    if (
      row.entry.kind === "unknown" &&
      bookkeepingNotifications.has(row.entry.method)
    )
      continue;
    const { parentItemId } = row.entry;
    const list =
      parentItemId && isSubagentItemId(parentItemId)
        ? childItems(parentItemId)
        : topLevel;
    const childrenOfRow =
      row.entry.kind === "subagent" ? childItems(row.entry.itemId) : undefined;
    const item = logItem(
      row,
      renderRequest,
      deviceName,
      writable,
      childrenOfRow,
      images?.get(row.entry.seq),
    );
    if (item.type === "context") item.content = renderContext?.(row);
    if (item.type === "tool-call")
      item.confirmation = twoStepConfirmation(rows, index);
    list.push(item);
  }
  return topLevel;
}

/** Compact context started on this device, shown after the run it followed (04 4-16). */
export function compactionLogItems(
  compactions: readonly LocalCompaction[],
): WorkLogItem[] {
  return compactions.map((c) => {
    const at = c.finishedAt ?? c.startedAt;
    return {
      ...compactionNotice(c),
      id: `compaction:${c.id}`,
      type: "notice",
      time: relativeTime(at),
      timeTitle: formatExactDateTime(at),
    };
  });
}

export function logItem(
  row: RunRecord,
  renderRequest: RenderRequest,
  deviceName: string,
  writable: boolean,
  children?: readonly WorkLogItem[],
  image?: RunImageView,
): WorkLogItem {
  const entry = publicRunRowItem(row.entry);
  const info = entry.truncation?.find((limit) => limit.omitted > 0);
  const base = {
    id: String(entry.seq),
    streaming: [
      "running",
      "inProgress",
      "in_progress",
      "started",
      "pending",
    ].includes(entry.status ?? ""),
    truncated: info && {
      device: deviceName,
      originalLength: info.original,
      omittedLength: info.omitted,
      unit: info.unit === "entries" ? ("items" as const) : info.unit,
    },
  };
  switch (entry.kind) {
    case "context":
      return {
        ...base,
        type: "context",
        characters: entry.detail.characters,
        eventCount: entry.detail.eventCount,
        sourceCount: row.legacySourceCount,
        channelContextUpdatedAt: entry.detail.coveredAt
          ? formatExactDateTime(entry.detail.coveredAt)
          : undefined,
        offline: entry.detail.offline,
      };
    case "message":
      if (entry.method === "plan")
        return {
          ...base,
          type: "plan",
          content: <MarkdownView source={entry.detail.text} />,
        };
      if (entry.method === "workSystem/turn/steered")
        return {
          ...base,
          type: "message",
          content: (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Additional instruction
              </span>
              <MarkdownView source={entry.detail.text} />
            </div>
          ),
        };
      return {
        ...base,
        type: "message",
        content: <MarkdownView source={entry.detail.text} />,
      };
    case "reasoning":
      // Finished thinking without displayable text keeps only the Thinking row (04 3-6).
      // Until it finishes, the row still streams.
      return entry.detail.text.trim() || !entry.finishedAt
        ? { ...base, type: "reasoning", summary: entry.detail.text }
        : { ...base, type: "reasoning", hidden: true };
    case "subagent": {
      const { name, agentThreadId, status, result } = entry.detail;
      const label = runItemStatus(status);
      return {
        ...base,
        type: "subagent",
        name: name ?? agentThreadId,
        status: label
          ? label.charAt(0).toUpperCase() + label.slice(1)
          : "Status unavailable",
        streaming: label === "running",
        result,
        items: children,
      };
    }
    case "image":
      return {
        ...base,
        type: "image",
        kind: entry.detail.kind,
        alt:
          image?.name ??
          (entry.detail.kind === "view" ? "Viewed image" : "Generated image"),
        deviceName:
          !writable && !entry.detail.attachmentId ? deviceName : undefined,
        ...image,
      };
    case "web_search": {
      const cuts = new Set(
        entry.truncation
          ?.filter((cut) => cut.omitted > 0)
          .map((cut) => cut.field),
      );
      const pages = (field: "openedPages" | "sources") =>
        entry.detail[field]?.map((page, index) =>
          cuts.has(`${field}.${index}.url`)
            ? { ...page, urlTruncated: true }
            : page,
        );
      return {
        ...base,
        type: "web-search",
        query: entry.detail.query,
        openedPages: pages("openedPages"),
        sources: pages("sources"),
      };
    }
    case "notice": {
      const category =
        entry.method === "contextCompaction"
          ? ("compaction" as const)
          : /retry/i.test(entry.method)
            ? ("retry" as const)
            : /model/i.test(entry.method)
              ? ("model-switch" as const)
              : /warn/i.test(entry.method)
                ? ("warning" as const)
                : /error|fail/i.test(entry.method)
                  ? ("error" as const)
                  : /wait/i.test(entry.method)
                    ? ("waiting" as const)
                    : /review/i.test(entry.method)
                      ? ("review" as const)
                      : /hook/i.test(entry.method)
                        ? ("hook" as const)
                        : undefined;
      return {
        ...base,
        type: "notice",
        category,
        // The harness is still compacting on its own during the turn.
        streaming:
          entry.method === "contextCompaction" &&
          entry.detail.text === "Compacting context…",
        message: noticeText(entry.method, entry.detail.text),
        time: relativeTime(entry.at),
        timeTitle: formatExactDateTime(entry.at),
      };
    }
    case "command": {
      const state = z
        .enum(["running", "completed", "failed", "declined", "interrupted"])
        .safeParse(runItemStatus(entry.detail.status ?? entry.status)).data;
      return {
        ...base,
        type: "command",
        command: entry.detail.command,
        action: commandAction(entry.detail.command),
        cwd: entry.detail.cwd,
        output: entry.detail.output,
        exitCode: entry.detail.exitCode ?? undefined,
        status: state,
        duration:
          entry.detail.durationMs === undefined
            ? undefined
            : formatRunDuration(entry.detail.durationMs / 1000),
      };
    }
    case "file_change":
      return {
        ...base,
        type: "file-change",
        files: entry.detail.files.map((file) =>
          changedFile(file, runItemStatus(entry.status) === "running", entry),
        ),
      };
    case "tool_call":
      return {
        ...base,
        type: "tool-call",
        tool: entry.detail.name,
        arguments: entry.detail.argumentsSummary,
        target: entry.detail.target,
        progress: entry.detail.progress,
        result: entry.detail.resultSummary,
        status: z
          .enum(["running", "completed", "failed"])
          .safeParse(runItemStatus(entry.detail.status ?? entry.status)).data,
      };
    case "request":
      return {
        ...base,
        type: "request",
        card: renderRequest({ ...row, entry }),
        status:
          row.resolution?.status === "pending"
            ? writable
              ? "pending"
              : "other-device"
            : row.resolution?.status === "expired"
              ? "expired"
              : "answered",
      };
    default:
      return {
        ...base,
        type: "unknown",
        name: entry.method,
        raw: entry.detail,
      };
  }
}
