import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@work-system/ui/components/ui/alert-dialog";
import { FieldError } from "@work-system/ui/components/ui/field";
import { Spinner } from "@work-system/ui/components/ui/spinner";

export type RemoveAgentDialogContentProps = {
  alias: string;
  projectName: string;
  removing?: boolean;
  error?: string;
  onConfirm?: () => void;
};

export function RemoveAgentDialogContent({
  alias,
  projectName,
  removing,
  error,
  onConfirm,
}: RemoveAgentDialogContentProps) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle className="wrap-anywhere">
          Remove @{alias} from {projectName}?
        </AlertDialogTitle>
        {error && <FieldError className="wrap-anywhere">{error}</FieldError>}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={removing}>Cancel</AlertDialogCancel>
        <AlertDialogAction
          variant="destructive"
          disabled={removing}
          onClick={onConfirm}
        >
          {removing && <Spinner aria-hidden />}
          {removing ? "Removing…" : "Remove"}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
