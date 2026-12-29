import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@work-system/ui/components/ui/dialog";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { type ReactNode, useId, useState, useSyncExternalStore } from "react";

function subscribeNetwork(update: () => void) {
  window.addEventListener("offline", update);
  window.addEventListener("online", update);
  return () => {
    window.removeEventListener("offline", update);
    window.removeEventListener("online", update);
  };
}
const online = () => navigator.onLine !== false;
const server = () => true;

export function useTabletOnline(enabled: boolean) {
  return useSyncExternalStore(
    enabled ? subscribeNetwork : noSubscription,
    enabled ? online : server,
    server,
  );
}
function noSubscription() {
  return () => {};
}

/** The header and footer stay outside the scrolling keyboard viewport. */
export function TabletForm({
  title,
  subtitle,
  submitLabel,
  pending,
  enabled,
  error,
  onSubmit,
  children,
}: {
  title: string;
  subtitle?: string;
  submitLabel: string;
  pending: boolean;
  enabled: boolean;
  error?: string;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const connected = useTabletOnline(true);
  const disabled = !connected || pending || !enabled;
  return (
    <DialogContent
      data-tablet-form=""
      showCloseButton={!pending}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!disabled && !event.repeat) onSubmit();
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {subtitle && (
          <DialogDescription className="line-clamp-2">
            {subtitle}
          </DialogDescription>
        )}
      </DialogHeader>
      <DialogBody>{children}</DialogBody>
      {(!connected || error) && (
        <DialogBody>
          <p role="alert" className="text-destructive">
            {!connected ? "Offline. Reconnect to continue." : error}
          </p>
        </DialogBody>
      )}
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={pending} />}>
          Cancel
        </DialogClose>
        <Button disabled={disabled} onClick={onSubmit}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

type Verdict = "approve" | "request_changes" | "comment";
export function TabletReview({
  subtitle,
  body,
  onChange,
  verdict,
  onVerdict,
  commentOnlyReason,
  isPrivate,
  count,
  pending,
  canSubmit,
  onSubmit,
  error,
}: {
  subtitle: string;
  body: string;
  onChange: (body: string) => void;
  verdict: Verdict;
  onVerdict: (value: Verdict) => void;
  commentOnlyReason?: string;
  isPrivate: boolean;
  count: number;
  pending: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
  error?: string;
}) {
  const textId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <DialogTrigger
        render={<Button variant="outline" className="ml-auto shrink-0" />}
      >
        Review
      </DialogTrigger>
      <TabletForm
        title="Review pull request"
        subtitle={subtitle}
        submitLabel="Submit review"
        pending={pending}
        enabled={canSubmit && (!commentOnlyReason || verdict === "comment")}
        onSubmit={onSubmit}
        error={error}
      >
        {isPrivate && <p className="font-medium">Private review</p>}
        {count > 0 && (
          <p>
            {count} inline {count === 1 ? "comment" : "comments"}
          </p>
        )}
        {commentOnlyReason && (
          <p className="text-muted-foreground">{commentOnlyReason}</p>
        )}
        <label>
          Review
          <select
            disabled={pending}
            value={verdict}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (
                v === "comment" ||
                (!commentOnlyReason &&
                  (v === "approve" || v === "request_changes"))
              )
                onVerdict(v);
            }}
          >
            <option value="comment">Comment</option>
            {!commentOnlyReason && (
              <>
                <option value="approve">Approve</option>
                <option value="request_changes">Request changes</option>
              </>
            )}
          </select>
        </label>
        <label htmlFor={textId}>
          Comment
          <Textarea
            id={textId}
            rows={3}
            value={body}
            disabled={pending}
            onChange={(e) => onChange(e.currentTarget.value)}
          />
        </label>
      </TabletForm>
    </Dialog>
  );
}
