import { type aiModel, aiModelCommands } from "@work-system/protocol/ai-model";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  FieldDescription,
  FieldLabel,
  Field as ModelField,
} from "@work-system/ui/components/ui/field";
import { providerLabels } from "@work-system/ui/patterns/ai-model/add-model-form";
import { useRef, useState } from "react";
import type { ScreenProps } from "../../feature";
import { Field, value } from "./fields";
import { SettingsForm } from "./settings-form";

export type WorkspaceModel = ReturnType<typeof aiModel.parse>;
export const chooseDefaultFirst = "Choose another workspace default first.";
export function providerName(provider: WorkspaceModel["provider"]) {
  return providerLabels[provider];
}
export function EditEndpointModel({
  model,
  command,
  onSaved,
  workspaceDefaultId,
  canEditLimit,
  promote = false,
  onMakePersonal,
}: Pick<ScreenProps, "command"> & {
  model: WorkspaceModel;
  onSaved: () => void;
  workspaceDefaultId?: string;
  canEditLimit: boolean;
  promote?: boolean;
  onMakePersonal?: () => void;
}) {
  const { provider, method } = model;
  const [baseUrl, setUrl] = useState(model.baseUrl ?? "");
  const [rows, setRows] = useState(() =>
    model.models.map((option, index) => ({ ...option, key: index })),
  );
  const next = useRef(rows.length);
  const custom = provider === "compatible" || method === "local_llm";
  const updateRow = (
    key: number,
    fields: Partial<WorkspaceModel["models"][number]>,
  ) =>
    setRows((rows) =>
      rows.map((row) => (row.key === key ? { ...row, ...fields } : row)),
    );
  return (
    <SettingsForm
      action="Save model"
      afterSave={onSaved}
      save={(data) => {
        const monthly = value(data, "limit").trim();
        const options = rows.map(({ modelId, alias, enabled }) => {
          const saved = model.models.find(
            (item) => item.modelId === modelId.trim(),
          );
          return {
            modelId: modelId.trim(),
            alias: alias.trim() || modelId.trim().slice(0, 40),
            enabled,
            displayName: saved?.displayName,
            efforts: saved?.efforts,
          };
        });
        if (
          workspaceDefaultId &&
          !options.some(
            (item) => item.modelId === workspaceDefaultId && item.enabled,
          )
        )
          throw new Error(chooseDefaultFirst);
        const settings = {
          models: options,
          monthlyLimit: canEditLimit
            ? monthly
              ? Number(monthly)
              : null
            : undefined,
          baseUrl: custom ? baseUrl.trim() : undefined,
          apiKey: value(data, "apiKey") || undefined,
        };
        return command(aiModelCommands.update, {
          aiModelId: model.id,
          ...settings,
          scope: promote ? "workspace" : undefined,
        });
      }}
    >
      <Field label="Provider" value={providerName(provider)} readOnly />
      <Field
        label="Base URL"
        name="baseUrl"
        type="url"
        value={baseUrl}
        readOnly={!custom}
        onChange={(e) => setUrl(e.target.value)}
      />
      <Field
        label="API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        required={
          method === "api_key" &&
          (promote || !model.keyLast4 || baseUrl !== model.baseUrl)
        }
        placeholder={
          model.keyLast4 ? `Saved key ending in ${model.keyLast4}` : undefined
        }
      />
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-2 text-sm font-medium">Models</legend>
        {rows.map((row) => (
          <div key={row.key} className="grid gap-2 rounded-lg border p-3">
            <Field
              name="modelId"
              label="Model ID"
              maxLength={256}
              readOnly={row.modelId === workspaceDefaultId}
              value={row.modelId}
              onChange={(e) => updateRow(row.key, { modelId: e.target.value })}
            />
            <Field
              name="alias"
              label="Alias"
              required={false}
              maxLength={40}
              value={row.alias}
              placeholder={row.modelId.slice(0, 40)}
              onChange={(e) => updateRow(row.key, { alias: e.target.value })}
            />
            <div className="flex items-center justify-between gap-2">
              <ModelField>
                <FieldLabel>
                  <Checkbox
                    disabled={row.modelId === workspaceDefaultId}
                    checked={row.enabled}
                    onCheckedChange={(enabled) =>
                      updateRow(row.key, { enabled })
                    }
                  />
                  Enabled
                </FieldLabel>
                {row.modelId === workspaceDefaultId && (
                  <FieldDescription>{chooseDefaultFirst}</FieldDescription>
                )}
              </ModelField>
              {rows.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={row.modelId === workspaceDefaultId}
                  onClick={() =>
                    setRows((rows) =>
                      rows.filter((item) => item.key !== row.key),
                    )
                  }
                >
                  Remove model ID
                </Button>
              )}
            </div>
          </div>
        ))}
        <Button
          type="button"
          className="justify-self-start"
          variant="outline"
          size="sm"
          disabled={rows.length >= 500}
          onClick={() => {
            const key = next.current++;
            setRows((rows) => [
              ...rows,
              { key, modelId: "", alias: "", enabled: true },
            ]);
          }}
        >
          Add model ID
        </Button>
      </fieldset>
      <Field
        label="Monthly token limit"
        readOnly={!canEditLimit}
        required={false}
        type="number"
        name="limit"
        min={1}
        step={1}
        defaultValue={model.monthlyLimit ?? ""}
      />
      {!canEditLimit && (
        <FieldDescription>
          Only the member who registered this model can edit the limit.
        </FieldDescription>
      )}
      <ModelField>
        <FieldLabel>Workspace model</FieldLabel>
        <FieldDescription>
          {promote
            ? "Everyone in this workspace can use this model."
            : "Shared with everyone in this workspace."}
        </FieldDescription>
        {onMakePersonal && (
          <Button
            type="button"
            variant="link"
            className="self-start"
            onClick={onMakePersonal}
          >
            Make personal
          </Button>
        )}
      </ModelField>
    </SettingsForm>
  );
}
