import { Button } from "@work-system/ui/components/ui/button";
import {
  CodeBlock,
  CodeBlockContent,
} from "@work-system/ui/components/ui/code-block";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import {
  DeletionConfirmFields,
  type DeletionToConfirm,
  deletionsConfirmed,
} from "@work-system/ui/patterns/structured-data/deletion-confirm";
import {
  ArrowRightIcon,
  FolderIcon,
  GlobeIcon,
  RotateCwIcon,
} from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";

import {
  type AgentChangedFile,
  type AgentDiffControls,
  AgentFileDiff,
} from "./agent-file-diff";
import { type ApprovalChoice, ApprovalChoices } from "./approval-choices";
import {
  type AgentPermission,
  type PermissionGrant,
  PermissionGrants,
  type PermissionRequestFields,
  type PermissionScope,
  permissionLabel,
  resolvePermissionGrant,
} from "./permission-grants";
import { RequestFrame, type RequestMetadata } from "./request-frame";

export type {
  AgentPermission,
  ApprovalChoice,
  PermissionGrant,
  PermissionScope,
};

export interface ApprovalPropertyChange {
  property: string;
  from?: string;
  to: string;
}

export type ApprovalRequest =
  | { type: "local"; target: string }
  | {
      type: "command";
      command: string;
      workingDirectory?: string;
      reason?: string;
      /** The host the command asks to reach. */
      networkTarget?: string;
      /** The protocol of that connection, such as https, shown after the host (04 5-3). */
      networkProtocol?: string;
      /** Permissions the request includes, read-only (04 5-3, additionalPermissions). */
      permissions?: readonly AgentPermission[];
      inputKind?: "command" | "writeStdin";
    }
  | {
      type: "file-change";
      files: readonly AgentChangedFile[];
      reason?: string;
      grantRoot?: string;
    }
  | ({
      type: "permissions";
      reason?: string;
    } & PermissionRequestFields)
  | {
      type: "public-change";
      title: string;
      /** Action group from Work System actions, for example `Posts` (04 rule 9-7). */
      group?: string;
      changes?: readonly ApprovalPropertyChange[];
      /** What other members will read, such as the body of a reply. */
      content?: ReactNode;
      /** People and channels the change reaches. */
      affected?: readonly string[];
      /** The Agent's reason, given on the second call of a two-step action (04 rule 9-15). */
      reason?: string;
      /**
       * Each table and schema the change deletes, typed by name before Allow turns on
       * (08 DA-03, DE-08).
       */
      deletions?: readonly DeletionToConfirm[];
    }
  | {
      type: "plugin-tool";
      server: string;
      tool: string;
      arguments?: string;
      reason?: string;
    }
  | {
      /** A tool built into the harness, such as Claude Code's Read. */
      type: "tool";
      harness: string;
      tool: string;
      input?: string;
      reason?: string;
    }
  | {
      type: "unknown";
      name: string;
      raw: string;
      unsupportedResponse?: boolean;
    };

export interface ApprovalDecision {
  deletionNames?: string[];
  choiceId: string;
  feedback?: string;
  /** Present only for an affirmative permission grant. */
  grant?: PermissionGrant;
}

export interface ApprovalRecord extends ApprovalDecision {
  /** Preserve the selected label even when the choices are no longer in the log. */
  label: string;
  description?: string;
  feedbackDelivery?: "next-prompt" | "failed";
}

export interface ApprovalCardProps extends AgentDiffControls, RequestMetadata {
  id?: string;
  request: ApprovalRequest;
  /** Provide the harness choices, including each individual proposed rule. Their IDs are round-tripped verbatim. */
  choices?: readonly ApprovalChoice[];
  record?: ApprovalRecord;
  onDecide?: (response: ApprovalDecision) => void;
  /** Resends only the alternative instructions after a successful decline. */
  onRetryFeedback?: () => void;
  /** Ends an unsupported protocol request without submitting an invented decision. */
  onUnsupportedResponse?: () => void;
  /** Legacy callback form for original Work System cards. */
  onDeny?: () => void;
  onAllow?: () => void;
  onAlwaysAllow?: () => void;
  className?: string;
}

const allow: ApprovalChoice = { id: "accept", label: "Allow", intent: "allow" };
const deny: ApprovalChoice = { id: "decline", label: "Deny", intent: "deny" };
const allowThread: ApprovalChoice = {
  id: "acceptForSession",
  label: "Always allow in this thread",
  intent: "allow",
};

/** The answers to a Work System change. The IDs are the approval scopes recorded by `agentRun.approveAction` (04 rule 9-5). */
export const workSystemApprovalChoices = [
  { id: "call", intent: "allow", label: "Allow", oneTime: true },
  { id: "run", intent: "allow", label: "Allow for this run" },
  { id: "always", intent: "allow", label: "Always allow" },
  { id: "deny", intent: "deny", label: "Deny" },
] as const satisfies readonly ApprovalChoice[];

const workSystemScope: Record<string, string> = {
  call: "This call",
  run: "This run",
  always: "Always",
};

const approvalKind = {
  local: "Local",
  command: "Command approval",
  "file-change": "File changes",
  permissions: "Permissions request",
  "public-change": "Work System",
  "plugin-tool": "Plugin tool",
  tool: "Tool approval",
  unknown: "Request",
};

function requestSource(request: ApprovalRequest) {
  if (request.type === "public-change") return request.group;
  if (request.type === "tool") return request.harness;
  return undefined;
}

function requestTitle(request: ApprovalRequest) {
  switch (request.type) {
    case "local":
      return "Approval required";
    case "command":
      return request.inputKind === "writeStdin"
        ? "Send input to terminal?"
        : "Run command?";
    case "file-change":
      return "Allow file changes?";
    case "permissions":
      return "Allow additional permissions?";
    case "public-change":
      return request.title;
    case "plugin-tool":
      return `Run ${request.tool}?`;
    case "tool":
      return `Use ${request.tool}?`;
    case "unknown":
      return request.name;
  }
}

/** A new callback starts with its own scope, selected permissions and feedback. */
export function ApprovalCard(props: ApprovalCardProps) {
  const fallbackId = useId();
  const id = props.id ?? fallbackId;
  return <ApprovalCardContent key={id} {...props} id={id} />;
}

function ApprovalCardContent({
  id,
  request,
  choices,
  status = "pending",
  record,
  onDecide,
  onRetryFeedback,
  onUnsupportedResponse,
  onAllow,
  onDeny,
  onAlwaysAllow,
  className,
  view,
  onViewChange,
  onOpenFile,
  ...metadata
}: ApprovalCardProps & { id: string }) {
  const [selection, setSelection] = useState<PermissionGrant>();
  const [confirmValues, setConfirmValues] = useState<string[]>([]);
  const grant =
    request.type === "permissions"
      ? resolvePermissionGrant(request, selection)
      : undefined;
  const deletions =
    (request.type === "public-change" && request.deletions) || [];
  const canGrant =
    (request.type !== "permissions" || Boolean(grant?.permissionIds.length)) &&
    deletionsConfirmed(deletions, confirmValues);
  const [submitted, setSubmitted] = useState(false);
  const sent = useRef(false);
  const legacyChoice: Record<string, (() => void) | undefined> = {
    accept: onAllow,
    acceptForSession: onAlwaysAllow,
    decline: onDeny,
    call: onAllow,
    always: onAlwaysAllow,
    deny: onDeny,
  };
  const fileOrCommand =
    request.type === "command" || request.type === "file-change";
  const legacyAllow = { ...allow, oneTime: fileOrCommand };
  const legacyOptions =
    request.type === "public-change"
      ? workSystemApprovalChoices
      : fileOrCommand && onAlwaysAllow
        ? [legacyAllow, allowThread, deny]
        : [legacyAllow, deny];
  const options = choices ?? legacyOptions;
  const intent =
    record && options.find((option) => option.id === record.choiceId)?.intent;
  const resolution =
    metadata.resolution ??
    (intent === "deny"
      ? "Denied"
      : intent === "stop"
        ? "Canceled"
        : intent
          ? "Allowed"
          : "Answered");
  const recordScope =
    record && request.type === "public-change"
      ? workSystemScope[record.choiceId]
      : undefined;

  function decide(choice: ApprovalChoice, feedback?: string) {
    if (
      status !== "pending" ||
      metadata.sending ||
      metadata.sendError ||
      sent.current ||
      (choice.intent === "allow" && !canGrant)
    )
      return;
    sent.current = true;
    setSubmitted(true);
    if (onDecide) {
      onDecide({
        choiceId: choice.id,
        ...(feedback && { feedback }),
        ...(choice.intent === "allow" && grant && { grant }),
        ...(choice.intent === "allow" &&
          deletions.length > 0 && {
            deletionNames: confirmValues,
          }),
      });
      return;
    }
    legacyChoice[choice.id]?.();
  }

  let target: ReactNode;
  switch (request.type) {
    case "local":
      target = (
        <pre className="whitespace-pre-wrap font-mono text-xs break-all">
          {request.target}
        </pre>
      );
      break;
    case "permissions":
      target = (
        <>
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
          <PermissionGrants
            {...request}
            grant={selection}
            onChange={status === "pending" ? setSelection : undefined}
          />
        </>
      );
      break;
    case "command":
      target = (
        <>
          <CommandText>{request.command}</CommandText>
          {request.workingDirectory && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <FolderIcon
                aria-label="Working directory"
                className="size-3.5 shrink-0"
              />
              <span className="font-mono wrap-anywhere">
                {request.workingDirectory}
              </span>
            </p>
          )}
          {request.networkTarget && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <GlobeIcon
                aria-label="Network target"
                className="size-3.5 shrink-0"
              />
              <span className="wrap-anywhere">
                {request.networkTarget}
                {request.networkProtocol && ` · ${request.networkProtocol}`}
              </span>
            </p>
          )}
          {request.permissions && request.permissions.length > 0 && (
            <PermissionGrants permissions={request.permissions} />
          )}
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
        </>
      );
      break;
    case "file-change":
      target = (
        <>
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
          {request.grantRoot && (
            <Detail label="Requested path">{request.grantRoot}</Detail>
          )}
          <AgentFileDiff
            files={request.files}
            view={view}
            onViewChange={onViewChange}
            onOpenFile={onOpenFile}
          />
        </>
      );
      break;
    case "plugin-tool":
      target = (
        <>
          <p className="font-mono text-xs wrap-anywhere">
            {request.server} / {request.tool}
          </p>
          {request.arguments && <CommandText>{request.arguments}</CommandText>}
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
        </>
      );
      break;
    case "tool":
      target = (
        <>
          {request.input && <CommandText>{request.input}</CommandText>}
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
        </>
      );
      break;
    case "public-change":
      target = (
        <>
          {request.changes && request.changes.length > 0 && (
            <dl className="flex flex-col gap-1 text-sm">
              {request.changes.map((change) => (
                <div
                  key={change.property}
                  className="flex flex-wrap items-center gap-x-2"
                >
                  <dt className="min-w-20 text-muted-foreground">
                    {change.property}
                  </dt>
                  <dd className="flex min-w-0 flex-wrap items-center gap-x-2 wrap-anywhere">
                    <span className="text-muted-foreground">
                      {change.from ?? "None"}
                    </span>
                    <ArrowRightIcon
                      aria-label="to"
                      className="size-3.5 shrink-0"
                    />
                    {change.to}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {request.content && (
            <div className="min-w-0 overflow-x-auto rounded-md border px-3 py-2 text-sm wrap-anywhere">
              {request.content}
            </div>
          )}
          {request.affected && request.affected.length > 0 && (
            <Detail label="Affects">{request.affected.join(", ")}</Detail>
          )}
          {request.reason && <Detail label="Reason">{request.reason}</Detail>}
          {deletions.length > 0 && status === "pending" && (
            <DeletionConfirmFields
              deletions={deletions}
              values={confirmValues}
              onValuesChange={setConfirmValues}
            />
          )}
        </>
      );
      break;
    case "unknown":
      target = (
        <>
          <details>
            <summary className="w-fit cursor-pointer text-sm">
              Request details
            </summary>
            <CommandText>{request.raw}</CommandText>
          </details>
          {request.unsupportedResponse && (
            <p className="text-destructive">Unsupported response format</p>
          )}
        </>
      );
      break;
  }
  return (
    <RequestFrame
      id={id}
      title={requestTitle(request)}
      status={status}
      kindLabel={approvalKind[request.type]}
      {...metadata}
      source={requestSource(request) ?? metadata.source}
      resolution={resolution}
      sending={
        metadata.sending ||
        (submitted && !metadata.sendError && status === "pending")
      }
      className={cn(request.type === "file-change" && "max-w-none", className)}
      record={
        record && (
          <div className="flex flex-col gap-1 whitespace-pre-wrap wrap-anywhere">
            {recordScope ? (
              <Detail label="Scope">{recordScope}</Detail>
            ) : (
              <p className="font-medium">{record.label}</p>
            )}
            {record.description && <p>{record.description}</p>}
            {record.grant && request.type === "permissions" && (
              <p>
                {request.permissions
                  .filter((p) => record.grant?.permissionIds.includes(p.id))
                  .map(permissionLabel)
                  .join(", ")}
                {" · "}
                {record.grant.scope === "session" ? "This session" : "This run"}
              </p>
            )}
            {record.grant?.strictAutoReview && (
              <p>Review subsequent commands in this run</p>
            )}
            {record.feedback && <p>{record.feedback}</p>}
            {record.feedbackDelivery === "next-prompt" && (
              <p className="text-muted-foreground">
                Queued as the next prompt.
              </p>
            )}
            {record.feedbackDelivery === "failed" && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-destructive">
                  Couldn't send your instructions.
                </span>
                {onRetryFeedback && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={metadata.sending}
                    onClick={onRetryFeedback}
                  >
                    {metadata.sending ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <RotateCwIcon data-icon="inline-start" />
                    )}
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      }
      actions={
        request.type === "unknown" && request.unsupportedResponse ? (
          <Button
            size="sm"
            variant="outline"
            onClick={onUnsupportedResponse}
            disabled={!onUnsupportedResponse}
          >
            Cancel run
          </Button>
        ) : (
          <ApprovalChoices
            choices={options}
            canGrant={canGrant}
            layout={
              request.type === "public-change" || request.type === "local"
                ? "row"
                : "list"
            }
            allowFeedback={
              (request.type === "command" ||
                request.type === "file-change" ||
                request.type === "public-change" ||
                request.type === "tool") &&
              Boolean(onDecide)
            }
            onChoose={
              onDecide || onDeny || onAllow || onAlwaysAllow
                ? decide
                : undefined
            }
          />
        )
      }
    >
      {target}
    </RequestFrame>
  );
}

function CommandText({ children }: { children: string }) {
  return (
    <CodeBlock size="sm">
      <CodeBlockContent wrap>{children}</CodeBlockContent>
    </CodeBlock>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <p className="whitespace-pre-wrap wrap-anywhere">{children}</p>
    </div>
  );
}
