import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import { Input } from "@work-system/ui/components/ui/input";
import { useId } from "react";

/**
 * A table or schema deletion whose name must be typed before the apply turns on
 * (08 DE-08, DA-03).
 */
export type DeletionToConfirm = {
  kind: "table" | "schema";
  /** The name to type, such as `refunds`. */
  name: string;
  /** Where it is, such as `sales.refunds` for a table. Defaults to name. */
  target?: string;
};

function deletionConfirmPrompt(deletion: DeletionToConfirm) {
  const target = deletion.target ?? deletion.name;
  const schema = deletion.kind === "schema";
  return {
    action: `To delete ${deletion.kind} `,
    target: schema ? target : `${target},`,
    instruction: schema ? " and its tables, type " : " type ",
    name: `${deletion.name}.`,
  };
}

/** The label of a deletion's input, such as `To delete table sales.refunds, type refunds.` */
export function deletionConfirmLabel(deletion: DeletionToConfirm) {
  const { action, target, instruction, name } = deletionConfirmPrompt(deletion);
  return action + target + instruction + name;
}

/** Every deletion has its name typed. */
export function deletionsConfirmed(
  deletions: readonly DeletionToConfirm[],
  values: readonly string[],
) {
  return deletions.every((deletion, index) => values[index] === deletion.name);
}

export type DeletionConfirmFieldsProps = {
  deletions: readonly DeletionToConfirm[];
  /** Typed values in the order of deletions. */
  values: readonly string[];
  onValuesChange: (values: string[]) => void;
  disabled?: boolean;
};

/** One name input for each table or schema deletion (08 DE-08). */
export function DeletionConfirmFields({
  deletions,
  values,
  onValuesChange,
  disabled = false,
}: DeletionConfirmFieldsProps) {
  const id = useId();
  return (
    <FieldGroup data-slot="deletion-confirm" className="gap-3">
      {deletions.map((deletion, index) => {
        const inputId = `${id}-${index}`;
        const target = deletion.target ?? deletion.name;
        const prompt = deletionConfirmPrompt(deletion);
        return (
          <Field key={`${deletion.kind}:${target}`}>
            <FieldLabel htmlFor={inputId}>
              <span className="min-w-0">
                {prompt.action}
                <span className="inline-block max-w-full align-top whitespace-pre-wrap wrap-anywhere">
                  {prompt.target}
                </span>
                {prompt.instruction}
                <span className="inline-block max-w-full align-top whitespace-pre-wrap wrap-anywhere">
                  {prompt.name}
                </span>
              </span>
            </FieldLabel>
            <Input
              id={inputId}
              value={values[index] ?? ""}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              onChange={(event) => {
                const next = deletions.map((_, i) => values[i] ?? "");
                next[index] = event.target.value;
                onValuesChange(next);
              }}
            />
          </Field>
        );
      })}
    </FieldGroup>
  );
}
