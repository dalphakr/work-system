import { Button } from "@work-system/ui/components/ui/button";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  AddModelForm,
  type AddModelFormProps,
} from "@work-system/ui/patterns/ai-model/add-model-form";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import type { ReactNode } from "react";
import { AuthCard, AuthScreen } from "./auth-layout";

export type WorkspaceModelScreenProps = {
  onSignOut: () => void;
} & (
  | { state: "loading" }
  | { state: "error"; onRetry: () => void }
  | ({ state?: "ready" } & Omit<
      AddModelFormProps,
      "layout" | "workspaceLocked"
    >)
);

/** Add a workspace model: the first workspace model after the owner is created (A-07, 12-6). */
export function WorkspaceModelScreen({
  onSignOut,
  ...props
}: WorkspaceModelScreenProps) {
  let content: ReactNode;
  if (props.state === "loading") {
    content = (
      <div
        role="status"
        aria-label="Loading models"
        aria-busy="true"
        className="flex min-h-48 flex-col gap-4"
      >
        <Skeleton className="h-8" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-8" />
        </div>
        <Skeleton className="h-4 w-40 max-w-full" />
        <Skeleton className="mt-auto h-8" />
      </div>
    );
  } else if (props.state === "error") {
    content = (
      <LoadErrorEmpty
        message="Couldn't load models."
        onRetry={props.onRetry}
        className="min-h-48"
      />
    );
  } else {
    content = (
      <AddModelForm
        {...props}
        values={{ ...props.values, workspace: true }}
        workspaceLocked
        layout="card"
      />
    );
  }
  return (
    <AuthScreen
      end={
        <Button variant="ghost" onClick={onSignOut}>
          Sign out
        </Button>
      }
    >
      <AuthCard
        title="Add a workspace model"
        description="Add a shared model to open your workspace and invite people."
      >
        {content}
      </AuthCard>
    </AuthScreen>
  );
}
