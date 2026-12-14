import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type CloudAgentRequest,
  cloudAgentRequestCommands,
} from "@work-system/protocol/cloud-agents";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import {
  CloudAgentApprovalCard,
  CloudPostTarget,
} from "@work-system/ui/patterns/agent/cloud-agent-approval-card";
import type { ReactNode } from "react";
import { failureText, retryableFailure } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { LoadErrorLine, LoggedLoadError } from "../../load-error";

type Props = Pick<ScreenProps, "session" | "command"> & { threadId: string };

type DecisionInput = {
  decision: "allow" | "deny";
  confirmName?: string;
};

/** The query key the session's cloudAgentRequest.changed event refreshes. */
export function cloudAgentRequestKey(
  session: ScreenProps["session"],
  threadId?: string,
) {
  const key = ["cloud-agent-request", session.workspace.id, session.member.id];
  return threadId ? [...key, threadId] : key;
}

/** Reads the request a cloud Agent's reply carries, if any. */
export function cloudAgentRequestQuery({ session, command, threadId }: Props) {
  return {
    queryKey: cloudAgentRequestKey(session, threadId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      command(cloudAgentRequestCommands.get, { threadId }, signal),
    retry: false,
  };
}

function renderTarget(request: CloudAgentRequest): ReactNode {
  const { target, post, invitation, project } = request;
  if (target)
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">
          {target.identifier} {target.title}
        </span>
        {target.head && (
          <span className="font-mono text-xs text-muted-foreground">
            {target.head} → {target.base}
          </span>
        )}
      </div>
    );
  if (post) return <CloudPostTarget {...post} />;
  if (invitation)
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{invitation.email}</span>
        <span className="text-xs text-muted-foreground">
          Role: {invitation.role === "admin" ? "Admin" : "Member"}
        </span>
      </div>
    );
  if (project)
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{project.name}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {project.repository} (kept on GitHub)
        </span>
      </div>
    );
  return undefined;
}

/**
 * The approval card a cloud Agent's post carries when it asks for an action
 * it can't take itself (P-134, 04 9-17). Most Agent posts carry none.
 */
export function CloudAgentRequestCard({ session, command, threadId }: Props) {
  const client = useQueryClient();
  const key = cloudAgentRequestKey(session, threadId);
  // The timeline already read this request to decide whether to mount the
  // card. Reading it again on mount would clear a load error, unmount the
  // card and mount it again when the error returns, without end.
  const query = useQuery({
    ...cloudAgentRequestQuery({ session, command, threadId }),
    refetchOnMount: false,
    retryOnMount: false,
  });
  const answer = useMutation({
    mutationFn: ({ decision, confirmName }: DecisionInput) =>
      command(cloudAgentRequestCommands.respond, {
        id: query.data?.request?.id ?? "",
        decision,
        ...(confirmName !== undefined ? { confirmName } : {}),
      }),
    onSuccess: (request: CloudAgentRequest) => {
      client.setQueryData(key, { request });
    },
  });
  if (query.error) {
    const message = failureText(
      "Couldn't load the agent's request.",
      query.error,
    );
    return retryableFailure(query.error) ? (
      <LoadErrorLine
        message={message}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    ) : (
      <p role="alert" className="text-sm text-muted-foreground">
        <LoggedLoadError message={message} error={query.error} />
        {message}
      </p>
    );
  }
  const request = query.data?.request;
  if (!request) return null;
  const decide = (input: DecisionInput) => answer.mutate(input);
  const target = renderTarget(request);
  const sendError = answer.error
    ? failureText("Couldn't answer the request.", answer.error)
    : undefined;
  const onRetry =
    answer.error && retryableFailure(answer.error) && answer.variables
      ? () => decide(answer.variables)
      : undefined;

  return (
    <CloudAgentApprovalCard
      key={request.id}
      id={request.id}
      title={request.title}
      group={request.group}
      requestedBy={request.requestedBy}
      target={target}
      changes={request.changes?.map((change) => ({
        property: change.property,
        from: change.from ?? undefined,
        to: change.to,
      }))}
      affected={request.affected}
      reason={request.reason}
      confirmName={request.confirmName || undefined}
      status={request.status}
      canDecide={request.canDecide}
      waitingFor={request.waitingFor ?? undefined}
      respondedBy={request.respondedBy ?? undefined}
      respondedAt={
        request.respondedAt ? relativeTime(request.respondedAt) : undefined
      }
      respondedAtTitle={
        request.respondedAt
          ? formatExactDateTime(request.respondedAt)
          : undefined
      }
      failure={request.failure ?? undefined}
      sending={answer.isPending}
      sendError={sendError}
      onRetry={onRetry}
      onAllow={() =>
        decide({
          decision: "allow",
          ...(request.confirmName ? { confirmName: request.confirmName } : {}),
        })
      }
      onDeny={() => decide({ decision: "deny" })}
    />
  );
}
