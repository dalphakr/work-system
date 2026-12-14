import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldSet,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { BotIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { useId } from "react";
import type { HarnessConnection } from "./agents-screen";

export interface AddAgentHarness {
  id: string;
  name: string;
  connection: HarnessConnection;
}

export interface AddAgentModel {
  id: string;
  alias: string;
  modelId: string;
  checked: boolean;
  /** An Agent already uses this model with the harness. It stays checked and turned off. */
  registered?: boolean;
  /** Why the harness can't run it, for example `Claude Code can't run this model.` (rule 1-11). */
  unavailableReason?: string;
  /** Reasoning efforts the model supports, as in Models. Leave it out for a model without effort levels. */
  efforts?: ReadonlyArray<string>;
  /** Default effort of the new Agent (rule 1-10). Leave it out to use the harness default. */
  effort?: string;
}

/** The models of one AI Model, such as `ChatGPT · jinsu@teamname.com`. */
export interface AddAgentModelGroup {
  id: string;
  label: string;
  models: ReadonlyArray<AddAgentModel>;
}

export interface AddAgentDialogContentProps {
  harnesses: ReadonlyArray<AddAgentHarness>;
  harnessId: string;
  onHarnessChange?: (harnessId: string) => void;
  prefix: string;
  onPrefixChange?: (prefix: string) => void;
  /** Personal models and the workspace models the member added, with use turned on (rule 1-5). */
  modelGroups: ReadonlyArray<AddAgentModelGroup>;
  onModelCheckedChange?: (modelId: string, checked: boolean) => void;
  /** Draws the Effort column. Called with one of the model's `efforts`. */
  onModelEffortChange?: (modelId: string, effort: string) => void;
  /** Starts the harness sign-in when its connection is not ready (rule 1-3). Also `Try again`. */
  onSignIn?: () => void;
  /** Ends the running sign-in command (`harness.cancelSignIn`). */
  onCancelSignIn?: () => void;
  /** Opens Add model when no model can be used: the list is empty or every model has an `unavailableReason` (rule 1-5). */
  onAddModel?: () => void;
  /** `Add` is running. */
  adding?: boolean;
  onCancel?: () => void;
  onAdd?: () => void;
}

// What takes the place of the models while the harness isn't ready, with the same sign-in as the harness card.
function ConnectionNotice({
  name,
  connection,
  onSignIn,
  onCancelSignIn,
}: {
  name: string;
  connection: Exclude<HarnessConnection, { state: "ready" }>;
  onSignIn?: () => void;
  onCancelSignIn?: () => void;
}) {
  let notice: React.ReactNode;
  let action: React.ReactNode;
  switch (connection.state) {
    case "signed_out":
      notice = connection.signInError ? (
        <>
          <span className="text-destructive">Couldn't sign in to {name}.</span>
          <span>{connection.signInError}</span>
        </>
      ) : (
        `Sign in to ${name}`
      );
      action = (
        <Button variant="outline" size="sm" onClick={onSignIn}>
          {connection.signInError ? (
            <>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </>
          ) : (
            (connection.signInLabel ?? "Sign in")
          )}
        </Button>
      );
      break;
    case "signing_in":
      notice = (
        <span className="flex items-center gap-2">
          <Spinner />
          Waiting for sign-in in your browser...
        </span>
      );
      action = (
        <Button variant="outline" size="sm" onClick={onCancelSignIn}>
          Cancel
        </Button>
      );
      break;
    case "not_found":
      notice = `${name} not found`;
      break;
    case "error":
      notice = connection.message;
      break;
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border p-3 text-sm">
      <span className="flex min-w-0 flex-1 flex-col text-muted-foreground">
        {notice}
      </span>
      {action}
    </div>
  );
}

/**
 * Add agent Dialog of the Agents screen (v0.1 04, rule 1-5). Each checked model becomes
 * an Agent named `{Prefix} {model alias}` (rule 1-6). The alias only shows here and is
 * changed in the model list of Models (rule 12-9). Closing the Dialog should call onCancel too.
 */
export function AddAgentDialogContent({
  harnesses,
  harnessId,
  onHarnessChange,
  prefix,
  onPrefixChange,
  modelGroups,
  onModelCheckedChange,
  onModelEffortChange,
  onSignIn,
  onCancelSignIn,
  onAddModel,
  adding = false,
  onCancel,
  onAdd,
}: AddAgentDialogContentProps) {
  const harnessFieldId = useId();
  const prefixFieldId = useId();
  const harness = harnesses.find((item) => item.id === harnessId);
  const ready = harness?.connection.state === "ready";
  const newAgentNames = modelGroups.flatMap((group) =>
    group.models
      .filter((model) => model.checked && !model.registered)
      .map((model) => `${prefix.trim()} ${model.alias}`),
  );
  const hasModels = modelGroups.some((group) => group.models.length > 0);
  // Models the harness can't run stay listed with their reasons, so Add model shows under them (rules 1-5, 1-11).
  const hasUsableModel = modelGroups.some((group) =>
    group.models.some((model) => model.unavailableReason === undefined),
  );
  // The Effort column only has controls when a model can be chosen.
  const showsEffortColumn = ready && hasUsableModel;
  const addModelNotice = (
    <div className="flex items-center gap-2 rounded-lg border p-3 text-sm">
      <span className="min-w-0 flex-1 text-muted-foreground">
        No models to use yet
      </span>
      <Button variant="outline" size="sm" onClick={onAddModel}>
        <PlusIcon data-icon="inline-start" />
        Add model
      </Button>
    </div>
  );

  let models: React.ReactNode;
  if (harness && harness.connection.state !== "ready") {
    models = (
      <ConnectionNotice
        name={harness.name}
        connection={harness.connection}
        onSignIn={onSignIn}
        onCancelSignIn={onCancelSignIn}
      />
    );
  } else if (!hasModels) {
    models = addModelNotice;
  } else {
    models = (
      <>
        <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          {modelGroups.map((group) => (
            <div key={group.id} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {group.label}
              </span>
              <ul className="flex flex-col rounded-lg border">
                {group.models.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    onCheckedChange={(checked) =>
                      onModelCheckedChange?.(model.id, checked)
                    }
                    onEffortChange={
                      onModelEffortChange &&
                      ((effort) => onModelEffortChange(model.id, effort))
                    }
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
        {!hasUsableModel && addModelNotice}
      </>
    );
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Add agent</DialogTitle>
      </DialogHeader>
      <DialogBody className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor={harnessFieldId}>Harness</FieldLabel>
          <Select
            items={harnesses.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            value={harnessId}
            onValueChange={(value) => {
              const next = harnesses.find((item) => item.id === value);
              if (next) onHarnessChange?.(next.id);
            }}
          >
            <SelectTrigger id={harnessFieldId} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {harnesses.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={prefixFieldId}>Prefix</FieldLabel>
          <Input
            id={prefixFieldId}
            maxLength={20}
            value={prefix}
            onChange={(event) => onPrefixChange?.(event.target.value)}
          />
        </Field>
        <FieldSet className="gap-2">
          {/* pr-3 lines the column names up with the row controls inside the list's padding. */}
          <div className="flex items-center gap-3 pr-3 text-sm font-medium">
            <span className="flex-1">Models</span>
            {showsEffortColumn && onModelEffortChange && (
              <span className="w-28 font-normal text-muted-foreground">
                Effort
              </span>
            )}
          </div>
          {models}
          {ready && newAgentNames.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-1">
                {newAgentNames.map((name) => (
                  <Badge key={name} variant="outline">
                    <BotIcon />
                    {name}
                  </Badge>
                ))}
              </div>
              <FieldDescription>
                Agent names use each model's alias. Change aliases in Models.
              </FieldDescription>
            </div>
          )}
        </FieldSet>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={
            !ready || newAgentNames.length === 0 || !prefix.trim() || adding
          }
          onClick={onAdd}
        >
          {adding && <Spinner data-icon="inline-start" />}
          Add
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function ModelRow({
  model,
  onCheckedChange,
  onEffortChange,
}: {
  model: AddAgentModel;
  onCheckedChange: (checked: boolean) => void;
  onEffortChange?: (effort: string) => void;
}) {
  const id = useId();
  const disabled = model.registered || model.unavailableReason !== undefined;
  const efforts = model.efforts ?? [];
  return (
    <li className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0">
      <Checkbox
        id={id}
        checked={model.checked || model.registered}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
      <label htmlFor={id} className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "wrap-anywhere text-sm font-medium",
            disabled && "text-muted-foreground",
          )}
        >
          {model.alias}
        </span>
        <span className="break-all font-mono text-xs text-muted-foreground">
          {model.modelId}
        </span>
        {model.registered && (
          <span className="text-xs text-muted-foreground">
            Already added to this harness.
          </span>
        )}
        {model.unavailableReason && (
          <span className="text-xs text-muted-foreground">
            {model.unavailableReason}
          </span>
        )}
      </label>
      {!disabled && onEffortChange && efforts.length > 0 && (
        <Select
          items={efforts.map((effort) => ({ value: effort, label: effort }))}
          value={model.effort ?? null}
          disabled={!model.checked}
          onValueChange={(value) => {
            const effort = efforts.find((candidate) => candidate === value);
            if (effort) onEffortChange(effort);
          }}
        >
          <SelectTrigger
            aria-label={`Default effort for ${model.alias}`}
            className="w-28"
          >
            <SelectValue placeholder="Default" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {efforts.map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </li>
  );
}
