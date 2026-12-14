import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import type { ReactNode } from "react";

export function ModelScopeDialog({
  alias,
  provider,
  modelIds,
  workspace,
  action,
  onClose,
  onConfirm,
  pending,
  error,
}: {
  alias: string;
  provider: string;
  modelIds: readonly string[];
  workspace?: string;
  action: "remove" | "demote";
  onClose: () => void;
  onConfirm: () => void;
  pending?: boolean;
  error?: ReactNode;
}) {
  const remove = action === "remove";
  return (
    <AlertDialog
      open
      onOpenChange={(value) => {
        if (!value && !pending) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            {remove ? `Remove ${alias}?` : `Make ${alias} personal?`}
          </AlertDialogTitle>
        </AlertDialogHeader>
        <dl className="grid min-w-0 grid-cols-label-value gap-y-2 text-sm">
          <dt className="w-32 text-muted-foreground">Provider</dt>
          <dd className="wrap-anywhere">{provider}</dd>
          <dt className="w-32 text-muted-foreground">Model ID</dt>
          <dd className="max-h-48 overflow-y-auto font-mono text-xs break-all">
            {modelIds.map((id) => (
              <div key={id}>{id}</div>
            ))}
          </dd>
          <dt className="w-32 text-muted-foreground">Shared with</dt>
          <dd className="wrap-anywhere">
            {workspace !== undefined ? `Everyone in ${workspace}` : "Only you"}
          </dd>
        </dl>
        {error}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={onConfirm}
          >
            {remove ? "Remove" : "Make personal"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
