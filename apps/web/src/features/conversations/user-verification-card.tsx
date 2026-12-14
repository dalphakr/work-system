import { Button } from "@work-system/ui/components/ui/button";
import {
  type McpInputResponse,
  RequestFrame,
  type RequestMetadata,
} from "@work-system/ui/patterns/agent/index";
import { useRef, useState } from "react";

// Codex's openai/userVerification asks for a device-authenticated proof. Work
// System does not negotiate it, so the card shows the request and can only
// decline or cancel it without creating a proof (04 5-8).
// Design request: packages/ui has no verification card yet.
export function UserVerificationCard(
  props: RequestMetadata & {
    id: string;
    serverName: string;
    title: string;
    description?: string;
    answeredAction?: McpInputResponse["action"];
    onRespond?: (response: McpInputResponse) => void;
  },
) {
  const {
    id,
    serverName,
    title,
    description,
    answeredAction,
    onRespond,
    ...metadata
  } = props;
  const status = metadata.status ?? "pending";
  // Like the other request cards, one response is sent per request and the
  // buttons stay locked until the request settles (04 5-5).
  const [sentAction, setSentAction] = useState<"decline" | "cancel">();
  const sent = useRef(false);
  const editable = status === "pending" && !sentAction;
  const enabled =
    editable && !!onRespond && !metadata.sending && !metadata.sendError;
  const action = answeredAction ?? sentAction;
  const respond = (picked: "decline" | "cancel") => {
    if (!enabled || !onRespond || sent.current) return;
    sent.current = true;
    setSentAction(picked);
    onRespond({ action: picked, content: null, _meta: null });
  };
  return (
    <RequestFrame
      {...metadata}
      id={id}
      kindLabel="Device verification"
      source={serverName}
      title={title}
      resolution={
        metadata.resolution ??
        (action === "decline"
          ? "Denied"
          : action === "cancel"
            ? "Canceled"
            : "Answered")
      }
      sending={
        status === "pending" &&
        (metadata.sending || (!!sentAction && !metadata.sendError))
      }
      actions={
        editable && (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={!enabled}
              onClick={() => respond("cancel")}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!enabled}
              onClick={() => respond("decline")}
            >
              Deny
            </Button>
          </div>
        )
      }
    >
      {description && (
        <p className="whitespace-pre-wrap wrap-anywhere">{description}</p>
      )}
      {status === "pending" && (
        <p className="text-sm text-muted-foreground">
          Device verification isn't available in Work System. Deny or cancel
          this request.
        </p>
      )}
    </RequestFrame>
  );
}
