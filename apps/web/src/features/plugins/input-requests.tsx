import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  pluginCommands,
  type pluginInputAnswer,
} from "@work-system/protocol/plugins";
import {
  type PluginInputField,
  PluginInputRequestDialog,
  type PluginInputValue,
} from "@work-system/ui/patterns/plugin/plugin-input-request";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { useState, useSyncExternalStore } from "react";
import type { z } from "zod";
import { CommandError, callCommand } from "../../api";
import { mcpFields } from "../conversations/agent-run-cards";
import { LocalCommandError, localCommand } from "../local/client.ts";
import { callingTool, subscribeToolCalls } from "./tool-calls.ts";

type Answer = z.input<typeof pluginInputAnswer>;
type Content = NonNullable<Answer["content"]>;

/**
 * The request's form as the Dialog's fields: text, number, true or false, and
 * a choice. The Dialog picks one option, so a choice of several returns the
 * picked option as a list of one.
 */
function formFields(schema: unknown): PluginInputField[] {
  return mcpFields(schema).map((field): PluginInputField => {
    const base = {
      key: field.key,
      label: field.label,
      description: field.description,
      required: field.required,
    };
    if (field.kind === "boolean")
      return { ...base, kind: "boolean", value: field.value ?? false };
    if (field.kind === "number")
      return { ...base, kind: "number", value: String(field.value ?? "") };
    if (field.kind === "choice")
      return {
        ...base,
        kind: "choice",
        options: field.options,
        value: (field.multiSelect ? field.value?.[0] : field.value) ?? null,
      };
    return { ...base, kind: "text", value: field.value ?? "" };
  });
}
function formContent(schema: unknown, fields: readonly PluginInputField[]) {
  const several = new Set(
    mcpFields(schema)
      .filter((field) => field.kind === "choice" && field.multiSelect)
      .map((field) => field.key),
  );
  const content: Content = {};
  for (const field of fields) {
    if (field.kind === "boolean") content[field.key] = field.value;
    else if (field.kind === "number" && field.value.trim())
      content[field.key] = Number(field.value);
    else if (field.kind === "text" && field.value)
      content[field.key] = field.value;
    else if (field.kind === "choice" && field.value)
      content[field.key] = several.has(field.key) ? [field.value] : field.value;
  }
  return content;
}

/**
 * Why a field can't be sent as entered, in the words the Agent's card uses
 * (04 5-8). The plugin's host checks the answer again.
 */
function fieldErrors(schema: unknown, fields: readonly PluginInputField[]) {
  const errors: Record<string, string> = {};
  for (const rule of mcpFields(schema)) {
    const field = fields.find((item) => item.key === rule.key);
    if (!field || field.kind === "boolean") continue;
    const entered =
      field.kind === "choice"
        ? field.value !== null
        : field.value.trim() !== "";
    if (!entered) {
      if (rule.required) errors[rule.key] = "This field is required.";
      continue;
    }
    if (rule.kind !== "number" || field.kind !== "number") continue;
    const value = Number(field.value);
    if (!Number.isFinite(value)) errors[rule.key] = "Enter a valid number.";
    else if (rule.integer && !Number.isInteger(value))
      errors[rule.key] = "Enter a whole number.";
    else if (rule.minimum !== undefined && value < rule.minimum)
      errors[rule.key] = `Enter ${rule.minimum} or more.`;
    else if (rule.maximum !== undefined && value > rule.maximum)
      errors[rule.key] = `Enter ${rule.maximum} or less.`;
  }
  return errors;
}

/**
 * The input a plugin's tool asks for while this view's call runs, as a Dialog
 * over the view (07 PB-09). Continue accepts, Cancel declines, and closing the
 * Dialog or Esc cancels.
 */
export function PluginInputRequests({
  viewId,
  local,
  plugin,
}: {
  viewId: string;
  local: boolean;
  plugin: PluginIdentity;
}) {
  const client = useQueryClient();
  const calling = useSyncExternalStore(subscribeToolCalls, () =>
    callingTool(viewId),
  );
  const key = ["plugin-input-requests", local, viewId];
  const requests = useQuery({
    queryKey: key,
    enabled: calling,
    refetchInterval: 1000,
    retry: false,
    queryFn: async ({ signal }) =>
      pluginCommands.inputRequests.output.parse(
        local
          ? await localCommand("local.plugin.inputRequests", { viewId }, signal)
          : await callCommand(pluginCommands.inputRequests, { viewId }, signal),
      ).requests,
  });
  const [answered, setAnswered] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, PluginInputValue>>({});
  // Each field's error, by request and field, until the member changes it.
  const [errors, setErrors] = useState<Record<string, string>>({});
  const request = calling
    ? requests.data?.find((item) => !answered.includes(item.requestId))
    : undefined;
  if (!request) return null;
  const fields = formFields(request.requestedSchema).map(
    (field): PluginInputField => {
      const key = `${request.requestId}:${field.key}`;
      const shown = { ...field, error: errors[key] };
      if (!Object.hasOwn(edits, key)) return shown;
      const value = edits[key];
      if (shown.kind === "boolean") return { ...shown, value: value === true };
      if (shown.kind === "choice")
        return { ...shown, value: typeof value === "string" ? value : null };
      return { ...shown, value: typeof value === "string" ? value : "" };
    },
  );
  async function answer(action: Answer["action"]) {
    if (!request) return;
    const id = request.requestId;
    if (action === "accept") {
      const refused = fieldErrors(request.requestedSchema, fields);
      if (Object.keys(refused).length) {
        setErrors((prior) => ({
          ...prior,
          ...Object.fromEntries(
            Object.entries(refused).map(([field, message]) => [
              `${id}:${field}`,
              message,
            ]),
          ),
        }));
        return;
      }
    }
    const input: Answer = {
      requestId: id,
      action,
      ...(action === "accept" && {
        content: formContent(request.requestedSchema, fields),
      }),
    };
    setAnswered((ids) => [...ids, id]);
    try {
      if (local) await localCommand("local.plugin.answerInput", input);
      else await callCommand(pluginCommands.answerInput, input);
    } catch (error) {
      // The form stays open to answer again, unless the request ended. A
      // field the plugin's host refused shows why under it.
      setAnswered((ids) => ids.filter((item) => item !== id));
      const issues =
        error instanceof CommandError || error instanceof LocalCommandError
          ? (error.inputIssues ?? [])
          : [];
      setErrors((prior) => ({
        ...prior,
        ...Object.fromEntries(
          issues.map((issue) => [
            `${id}:${issue.path.replace(/^content\./, "")}`,
            issue.message,
          ]),
        ),
      }));
    }
    await client.invalidateQueries({ queryKey: key });
  }
  return (
    <PluginInputRequestDialog
      open
      onOpenChange={(open) => {
        if (!open) void answer("cancel");
      }}
      plugin={{ ...plugin, displayName: request.displayName }}
      message={request.message}
      fields={fields}
      onValueChange={(field, value) => {
        const key = `${request.requestId}:${field}`;
        setEdits((prior) => ({ ...prior, [key]: value }));
        setErrors(({ [key]: _, ...rest }) => rest);
      }}
      onContinue={() => void answer("accept")}
      onCancel={() => void answer("decline")}
    />
  );
}
